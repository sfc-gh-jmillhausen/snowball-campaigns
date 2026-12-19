import { needProfile, route } from '@/lib/api';
import { levelOf, LEVELS, personName, RELATIONSHIPS } from '@/lib/contacts';
import { q } from '@/lib/db';
import { userHistory } from '@/lib/history';
import { relationships } from '@/lib/relationships';
import { SF_CONTACTS, withSalesforceContacts } from '@/lib/salesforce-contacts';
import { renewals } from '@/lib/signals';

export const dynamic = 'force-dynamic';

const PEOPLE = 'SALES.RAVEN.DIM_PERSON_LATEST_VIEW';
// Salesforce Contact "Last Contacted Date" (lib/salesforce-contacts). The Account field of the same name is the latest of these.
const DUE_DAYS = 60;
const PER_ACCOUNT = 30;
const REL = Object.fromEntries(RELATIONSHIPS.map((r) => [r.id, r.label]));
// Warmest first within an account.
const RANK: Record<string, number> = { champion: 0, in_person: 5, virtual: 8, friendly: 10, none: 20 };

type Person = { person_id: string; email: string; name: string; title: string; account: string; level: string;
  relationship: string; relationship_id: string; manual: boolean; replied: boolean;
  linkedin: { status: string; url?: string }; last_contacted: number | null; contacted_by_you: number | null; rank: number };

/** Accounts in your book nobody has contacted in 60+ days (Salesforce Last Contacted Date, or a Snowball
 *  send if that's newer). Warm ones first (someone there replied or is your champion), then the most leaders
 *  you've never emailed. Each comes with its people: how well you know them and when they last heard from us. */
export const GET = route(async ({ me, profile }) => {
  const p = needProfile(profile);
  if (!p.book.length) return { accounts: [] };
  const [rows, h, rel] = await Promise.all([
    withSalesforceContacts((sf) => q(`WITH p AS (
         SELECT PERSON_ID, ACCOUNT_ID, ACCOUNT_NAME, ACCOUNT_OWNER, LOWER(EMAIL) AS EMAIL, SENIORITY, FIRST_NAME, LAST_NAME, TITLE
           FROM ${PEOPLE}
          WHERE ACCOUNT_OWNER IN (${p.book.map(() => '?').join(', ')}) AND EMAIL IS NOT NULL
            AND NOT COALESCE(IS_SNOWFLAKE_EMPLOYEE, FALSE)
        QUALIFY ROW_NUMBER() OVER (PARTITION BY LOWER(EMAIL) ORDER BY IFF(TYPE = 'Contact', 0, 1), PERSON_ID) = 1),
       lc AS (${sf ? `
         SELECT ACCOUNT_ID, LOWER(EMAIL) AS EMAIL, DATE_PART(EPOCH_SECOND, MAX(LAST_CONTACTED_DATE_C)) AS LAST_CONTACTED
           FROM ${SF_CONTACTS}
          WHERE ACCOUNT_ID IN (SELECT ACCOUNT_ID FROM p) AND NOT COALESCE(IS_DELETED, FALSE) AND LAST_CONTACTED_DATE_C IS NOT NULL
          GROUP BY 1, 2` : `SELECT NULL::STRING AS ACCOUNT_ID, NULL::STRING AS EMAIL, NULL::NUMBER AS LAST_CONTACTED WHERE FALSE`}),
       lca AS (SELECT ACCOUNT_ID, MAX(LAST_CONTACTED) AS LAST_CONTACTED FROM lc GROUP BY 1)
       SELECT p.*, lca.LAST_CONTACTED AS ACCOUNT_LAST, c.LAST_CONTACTED AS PERSON_LAST
         FROM p
         LEFT JOIN lca ON lca.ACCOUNT_ID = p.ACCOUNT_ID
         LEFT JOIN lc c ON c.ACCOUNT_ID = p.ACCOUNT_ID AND c.EMAIL = p.EMAIL`, p.book)),
    userHistory(me.email),
    relationships(me.email),
  ]);
  const now = Date.now() / 1000;
  const acc = new Map<string, { account_id: string; account: string; owner: string; people: Person[]; leaders: number;
    leaders_not_emailed: number; friendly: number; met: number; champions: number; last_contacted: number | null }>();
  for (const r of rows) {
    const id = String(r.ACCOUNT_ID);
    const email = String(r.EMAIL);
    const a = acc.get(id) ?? { account_id: id, account: String(r.ACCOUNT_NAME ?? ''), owner: String(r.ACCOUNT_OWNER ?? ''),
      people: [], leaders: 0, leaders_not_emailed: 0, friendly: 0, met: 0, champions: 0,
      last_contacted: r.ACCOUNT_LAST == null ? null : Number(r.ACCOUNT_LAST) };
    const sends = (h.byEmail.get(email) ?? []).filter((s) => s.sent);
    const sent = sends.length ? Math.max(...sends.map((s) => s.at)) : null;
    const sf = r.PERSON_LAST == null ? null : Number(r.PERSON_LAST);
    const yours = rel.contacted(email);
    const last = Math.max(sent ?? 0, sf ?? 0, yours ?? 0) || null;
    const level = levelOf(r.SENIORITY as string, r.TITLE as string);
    const replied = h.outcome(email).replied;
    const how = rel.of(email, replied);
    if (level <= 3) { a.leaders++; if (!sends.length) a.leaders_not_emailed++; }
    if (how === 'friendly') a.friendly++;
    if (how === 'virtual' || how === 'in_person') a.met++;
    if (how === 'champion') a.champions++;
    if (last && (!a.last_contacted || last > a.last_contacted)) a.last_contacted = last;
    a.people.push({ person_id: String(r.PERSON_ID), email, name: personName(r.FIRST_NAME, r.LAST_NAME),
      title: String(r.TITLE ?? ''), account: a.account, level: LEVELS[level],
      relationship: REL[how], relationship_id: how, manual: rel.manual(email), replied,
      linkedin: rel.linkedin(String(r.PERSON_ID)), last_contacted: last, contacted_by_you: yours,
      rank: RANK[how] + level });
    acc.set(id, a);
  }
  // Warm first: champions, then people you've met, then people who engaged; then the most leaders never emailed.
  const warmth = (a: { champions: number; met: number; friendly: number }) => a.champions * 100 + a.met * 10 + a.friendly;
  const renew = await renewals([...acc.keys()]).catch(() => new Map<string, string>());
  const due = [...acc.values()]
    .filter((a) => (a.leaders_not_emailed > 0 || warmth(a) > 0)
      && (!a.last_contacted || now - a.last_contacted > DUE_DAYS * 86400))
    .sort((x, y) => warmth(y) - warmth(x) || y.leaders_not_emailed - x.leaders_not_emailed || y.people.length - x.people.length)
    .map(({ people, ...a }) => ({
      ...a, total: people.length, renewal: renew.get(a.account_id) ?? null,
      people: people.sort((x, y) => x.rank - y.rank || x.name.localeCompare(y.name)).slice(0, PER_ACCOUNT)
        .map(({ rank: _rank, ...person }) => person),
    }));
  return { due_days: DUE_DAYS, accounts: due };
});
