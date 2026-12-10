import { needProfile, route } from '@/lib/api';
import { q } from '@/lib/db';
import { History, importRules } from '@/lib/history';

export const dynamic = 'force-dynamic';

const PEOPLE = 'SALES.RAVEN.DIM_PERSON_LATEST_VIEW';
// Salesforce Contact "Last Contacted Date". The Account field of the same name is the latest of these.
const CONTACTS = 'FIVETRAN.SALESFORCE.CONTACT';
const DUE_DAYS = 60;
const LEADER = ['Manager', 'Director / Head of', 'VP', 'CxO / Founder'];

/** Accounts in your book nobody has contacted in 60+ days (Salesforce Last Contacted Date, or a Snowball
 *  send if that's newer), with the most leaders you've never emailed first. */
export const GET = route(async ({ me, profile }) => {
  const p = needProfile(profile);
  if (!p.book.length) return { accounts: [] };
  const [rows, h] = await Promise.all([
    q(`WITH p AS (
         SELECT ACCOUNT_ID, ACCOUNT_NAME, ACCOUNT_OWNER, LOWER(EMAIL) AS EMAIL, SENIORITY
           FROM ${PEOPLE}
          WHERE ACCOUNT_OWNER IN (${p.book.map(() => '?').join(', ')}) AND EMAIL IS NOT NULL
            AND NOT COALESCE(IS_SNOWFLAKE_EMPLOYEE, FALSE)),
       lc AS (
         SELECT ACCOUNT_ID, DATE_PART(EPOCH_SECOND, MAX(LAST_CONTACTED_DATE_C)) AS LAST_CONTACTED
           FROM ${CONTACTS}
          WHERE ACCOUNT_ID IN (SELECT ACCOUNT_ID FROM p) AND NOT COALESCE(IS_DELETED, FALSE)
          GROUP BY ACCOUNT_ID)
       SELECT p.*, lc.LAST_CONTACTED FROM p LEFT JOIN lc ON lc.ACCOUNT_ID = p.ACCOUNT_ID`, p.book),
    importRules(me.email).then((r) => History.load(me.email, r)),
  ]);
  const now = Date.now() / 1000;
  const acc = new Map<string, { account_id: string; account: string; owner: string; people: number; leaders: number;
    leaders_not_emailed: number; last_contacted: number | null }>();
  for (const r of rows) {
    const id = String(r.ACCOUNT_ID);
    const a = acc.get(id) ?? { account_id: id, account: String(r.ACCOUNT_NAME ?? ''), owner: String(r.ACCOUNT_OWNER ?? ''),
      people: 0, leaders: 0, leaders_not_emailed: 0,
      last_contacted: r.LAST_CONTACTED == null ? null : Number(r.LAST_CONTACTED) };
    const sends = (h.byEmail.get(String(r.EMAIL)) ?? []).filter((s) => s.sent);
    const last = sends.length ? Math.max(...sends.map((s) => s.at)) : null;
    const leader = LEADER.includes(String(r.SENIORITY ?? ''));
    a.people++;
    if (leader) a.leaders++;
    if (leader && !sends.length) a.leaders_not_emailed++;
    if (last && (!a.last_contacted || last > a.last_contacted)) a.last_contacted = last;
    acc.set(id, a);
  }
  const due = [...acc.values()]
    .filter((a) => a.leaders_not_emailed > 0 && (!a.last_contacted || now - a.last_contacted > DUE_DAYS * 86400))
    .sort((x, y) => y.leaders_not_emailed - x.leaders_not_emailed || y.people - x.people);
  return { due_days: DUE_DAYS, accounts: due };
});
