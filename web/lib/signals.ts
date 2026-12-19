/** Outreach signals from Salesforce for a book: who came to (or missed) a recent event, who changed jobs or
 *  roles at your accounts, and which accounts renew soon. Read-only, cached like the other Salesforce
 *  lookups. Server only. */
import { levelOf, LEVELS, personName } from '@/lib/contacts';
import { q } from '@/lib/db';
import { memo, SALESFORCE_TTL_MS } from '@/lib/memo';

const PEOPLE = 'SALES.RAVEN.DIM_PERSON_LATEST_VIEW';
const MEMBERS = 'SNOW_CERTIFIED.SALESFORCE_CAMPAIGN_MEMBER.DD_SALESFORCE_CAMPAIGN_MEMBER';
const CAMPAIGNS = 'SNOW_CERTIFIED.SALESFORCE_CAMPAIGN.DD_SALESFORCE_CAMPAIGN';
const PERSON_HISTORY = 'SNOW_CERTIFIED.SALESFORCE_LEAD_AND_CONTACT.SNP_SALESFORCE_LEAD_AND_CONTACT';
const ACCOUNTS = 'SNOW_CERTIFIED.SALESFORCE_ACCOUNT.DD_SALESFORCE_ACCOUNT';
const OPPS = 'SALES.RAVEN.SDA_OPPORTUNITY_SNAPSHOT_VIEW';

const list = (xs: unknown[]) => xs.map(() => '?').join(', ');
const key = (xs: string[]) => [...xs].sort().join('|');
/** Salesforce member statuses that mean they were there: live, on demand, a workshop or the booth. */
const CAME = `(m.SALESFORCE_CAMPAIGN_MEMBER_STATUS ILIKE 'attended%' OR m.SALESFORCE_CAMPAIGN_MEMBER_STATUS = 'Visited Booth')`;

export type Attendee = { person_id: string; email: string; name: string; title: string; account: string; level: string; came: boolean; status: string };
export type FollowUp = { campaign_id: string; name: string; date: string; kind: string; url: string | null;
  came: number; missed: number; accounts: number; people: Attendee[] };

/** Past events (the last `days`, through yesterday) that people in your book came to or registered for and
 *  missed. Emailable people only: no opt-outs, Snowflake staff or partners. Newest first. */
export function eventFollowups(book: string[], days = 45): Promise<FollowUp[]> {
  if (!book.length) return Promise.resolve([]);
  return memo(`followups:${days}:${key(book)}`, SALESFORCE_TTL_MS, async () => {
    const rows = await q(
      `SELECT c.SALESFORCE_CAMPAIGN_ID AS CID, c.SALESFORCE_CAMPAIGN_NAME AS NAME, TO_CHAR(c.SALESFORCE_CAMPAIGN_START_DATE_AT::DATE, 'YYYY-MM-DD') AS D,
              c.SALESFORCE_CAMPAIGN_TYPE_CATEGORY AS KIND, c.SALESFORCE_CAMPAIGN_REGISTRATION_PAGE_URL AS URL,
              m.SALESFORCE_CAMPAIGN_MEMBER_STATUS AS ST, ${CAME} AS CAME, p.PERSON_ID, LOWER(p.EMAIL) AS EMAIL,
              p.FIRST_NAME, p.LAST_NAME, p.TITLE, p.SENIORITY, p.ACCOUNT_NAME
         FROM ${MEMBERS} m
         JOIN ${CAMPAIGNS} c ON c.SALESFORCE_CAMPAIGN_ID = m.SALESFORCE_CAMPAIGN_ID
         JOIN ${PEOPLE} p ON p.PERSON_ID = m.SALESFORCE_LEAD_AND_CONTACT_ID
        WHERE p.ACCOUNT_OWNER IN (${list(book)}) AND p.EMAIL IS NOT NULL
          AND NOT COALESCE(p.IS_SNOWFLAKE_EMPLOYEE, FALSE) AND NOT COALESCE(p.HAS_OPTED_OUT_OF_EMAIL, FALSE)
          AND NOT COALESCE(m.IS_SALESFORCE_CAMPAIGN_MEMBER_PARTNER_OR_SNOWFLAKE_EMPLOYEE, FALSE)
          AND c.IS_SALESFORCE_CAMPAIGN_EVENT_OR_WEBINAR AND NOT COALESCE(c.IS_SALESFORCE_CAMPAIGN_OPERATIONAL, FALSE)
          AND c.SALESFORCE_CAMPAIGN_START_DATE_AT BETWEEN DATEADD(day, -?, CURRENT_DATE()) AND DATEADD(day, -1, CURRENT_DATE())
          AND (${CAME} OR m.SALESFORCE_CAMPAIGN_MEMBER_STATUS = 'No Show')
      QUALIFY ROW_NUMBER() OVER (PARTITION BY c.SALESFORCE_CAMPAIGN_ID, LOWER(p.EMAIL) ORDER BY IFF(${CAME}, 0, 1), IFF(p.TYPE = 'Contact', 0, 1)) = 1
        LIMIT 5000`,
      [...book, days]);
    const by = new Map<string, FollowUp>();
    for (const r of rows) {
      const id = String(r.CID);
      const f = by.get(id) ?? { campaign_id: id, name: String(r.NAME ?? ''), date: String(r.D), kind: String(r.KIND ?? ''),
        url: r.URL ? String(r.URL) : null, came: 0, missed: 0, accounts: 0, people: [] };
      const came = r.CAME === true || String(r.CAME).toLowerCase() === 'true';
      f.people.push({ person_id: String(r.PERSON_ID), email: String(r.EMAIL), name: personName(r.FIRST_NAME, r.LAST_NAME) || String(r.EMAIL),
        title: String(r.TITLE ?? ''), account: String(r.ACCOUNT_NAME ?? ''), level: LEVELS[levelOf(r.SENIORITY as string, r.TITLE as string)],
        came, status: String(r.ST ?? '') });
      if (came) f.came++; else f.missed++;
      by.set(id, f);
    }
    for (const f of by.values()) f.accounts = new Set(f.people.map((p) => p.account)).size;
    return [...by.values()].sort((a, b) => b.date.localeCompare(a.date));
  });
}

export type Move = { person_id: string; email: string | null; name: string; title: string; level: string; kind: 'promoted' | 'joined' | 'left';
  at: number; account: string; from_account: string | null; from_title: string | null };

// Company-name words that don't tell companies apart: "The Acme Group Inc" and "Acme" are one company.
const NOISE = new Set(['the', 'inc', 'llc', 'ltd', 'co', 'corp', 'corporation', 'company', 'group', 'hq', 'holdings', 'master',
  'technologies', 'technology', 'com', 'plc', 'gmbh', 'sa', 'ag', 'lp', 'llp', 'us', 'usa']);
const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter((w) => w && !NOISE.has(w));
/** Same company under two Salesforce accounts (a merge or a duplicate), not someone changing jobs. */
export function sameCompany(a: string, b: string): boolean {
  const x = words(a), y = words(b);
  if (!x.length || !y.length) return true;
  const [small, big] = x.length <= y.length ? [x, y] : [y, x];
  return small.every((w) => big.includes(w));
}
// Holding accounts people sit in before they're matched to a company: not a job.
const PLACEHOLDER_ACCOUNT = /snowflake|community use|benchmark|unknown|unassigned|target account/i;

const TITLE_WORDS: Record<string, string> = { sr: 'senior', jr: 'junior', mgr: 'manager', vp: 'vice president', svp: 'senior vice president',
  evp: 'executive vice president', dir: 'director', eng: 'engineer', bi: 'business intelligence', '&': 'and' };
const titleWords = (t: string) => new Set(t.toLowerCase().replace(/[,./()|-]+/g, ' ').split(/\s+/).filter(Boolean)
  .flatMap((w) => (TITLE_WORDS[w] ?? w).split(' ')).filter((w) => !['of', 'and', 'the', 'for', 'a'].includes(w)));
/** A real change of role, not the same title reworded ("Manager, BI" and "BI Manager"). */
export function newRole(from: string, to: string): boolean {
  if (!from.trim() || !to.trim()) return false;
  const a = titleWords(from), b = titleWords(to);
  return a.size !== b.size || [...a].some((w) => !b.has(w));
}

/** How senior a title reads, 0 (C-suite) to 4: Salesforce's seniority isn't kept per version, the title is. */
export function titleRank(title: string): number {
  const w = titleWords(title);
  const has = (...xs: string[]) => xs.some((x) => w.has(x));
  if (w.has('assistant') && !w.has('vice')) return 4;
  if (has('chief', 'ceo', 'cto', 'cfo', 'cio', 'cdo', 'coo', 'cmo', 'founder', 'president') && !w.has('vice')) return 0;
  if (w.has('vice') || has('head', 'gm', 'general')) return 1;
  if (has('director')) return 2;
  if (has('manager', 'lead', 'principal')) return 3;
  return 4;
}
/** A step up: the new title reads more senior than the old one (Senior Manager to Director, Engineer to Lead). */
export const promoted = (from: string, to: string) => newRole(from, to) && titleRank(to) < titleRank(from);

/** People promoted at your accounts, who joined them from another company, or who left them, in the last
 *  `days`. Each person once, with their latest change. Account merges and sideways title changes are left out. */
export function moves(book: string[], days = 120): Promise<Move[]> {
  if (!book.length) return Promise.resolve([]);
  return memo(`moves:${days}:${key(book)}`, SALESFORCE_TTL_MS, async () => {
    const rows = await q(
      `WITH book AS (SELECT DISTINCT ACCOUNT_ID FROM ${PEOPLE} WHERE ACCOUNT_OWNER IN (${list(book)})),
            ids AS (SELECT DISTINCT SALESFORCE_LEAD_AND_CONTACT_ID AS ID FROM ${PERSON_HISTORY} WHERE SALESFORCE_ACCOUNT_ID IN (SELECT ACCOUNT_ID FROM book)),
            v AS (
              SELECT SALESFORCE_LEAD_AND_CONTACT_ID AS ID, SALESFORCE_ACCOUNT_ID AS ACC, VALID_FROM, SALESFORCE_LEAD_AND_CONTACT_TITLE AS TITLE,
                     LAG(SALESFORCE_ACCOUNT_ID) OVER (PARTITION BY SALESFORCE_LEAD_AND_CONTACT_ID ORDER BY VALID_FROM) AS PREV_ACC,
                     LAG(SALESFORCE_LEAD_AND_CONTACT_TITLE) OVER (PARTITION BY SALESFORCE_LEAD_AND_CONTACT_ID ORDER BY VALID_FROM) AS PREV_TITLE
                FROM ${PERSON_HISTORY} WHERE SALESFORCE_LEAD_AND_CONTACT_ID IN (SELECT ID FROM ids))
       SELECT v.ID, DATE_PART(EPOCH_SECOND, v.VALID_FROM) AS AT, v.TITLE, v.PREV_TITLE, v.ACC IN (SELECT ACCOUNT_ID FROM book) AS IN_BOOK,
              v.PREV_ACC IN (SELECT ACCOUNT_ID FROM book) AS WAS_IN_BOOK, v.ACC <> v.PREV_ACC AS MOVED,
              na.SALESFORCE_ACCOUNT_NAME AS ACCOUNT, pa.SALESFORCE_ACCOUNT_NAME AS FROM_ACCOUNT,
              LOWER(p.EMAIL) AS EMAIL, p.FIRST_NAME, p.LAST_NAME, p.SENIORITY
         FROM v
         LEFT JOIN ${ACCOUNTS} na ON na.SALESFORCE_ACCOUNT_ID = v.ACC
         LEFT JOIN ${ACCOUNTS} pa ON pa.SALESFORCE_ACCOUNT_ID = v.PREV_ACC
         LEFT JOIN ${PEOPLE} p ON p.PERSON_ID = v.ID
        WHERE v.PREV_ACC IS NOT NULL AND v.ACC IS NOT NULL AND v.VALID_FROM >= DATEADD(day, -?, CURRENT_DATE())
          AND (v.ACC <> v.PREV_ACC OR LOWER(COALESCE(v.TITLE, '')) <> LOWER(COALESCE(v.PREV_TITLE, '')))
          AND NOT COALESCE(p.IS_SNOWFLAKE_EMPLOYEE, FALSE)
        ORDER BY v.VALID_FROM DESC LIMIT 3000`,
      [...book, days]);
    const yes = (v: unknown) => v === true || String(v).toLowerCase() === 'true';
    const seen = new Set<string>();
    const out: Move[] = [];
    for (const r of rows) {
      const id = String(r.ID);
      if (seen.has(id)) continue;
      const account = String(r.ACCOUNT ?? ''), from = String(r.FROM_ACCOUNT ?? '');
      const title = String(r.TITLE ?? ''), fromTitle = String(r.PREV_TITLE ?? '');
      let kind: Move['kind'] | null = null;
      if (!yes(r.MOVED) || sameCompany(account, from)) kind = yes(r.IN_BOOK) && promoted(fromTitle, title) ? 'promoted' : null;
      else if (PLACEHOLDER_ACCOUNT.test(from) || PLACEHOLDER_ACCOUNT.test(account)) kind = null;
      else kind = yes(r.IN_BOOK) ? 'joined' : yes(r.WAS_IN_BOOK) ? 'left' : null;
      if (!kind) continue;
      seen.add(id);
      out.push({ person_id: id, email: r.EMAIL ? String(r.EMAIL) : null, name: personName(r.FIRST_NAME, r.LAST_NAME) || String(r.EMAIL ?? 'Someone'),
        title, level: LEVELS[levelOf(r.SENIORITY as string, title)], kind, at: Number(r.AT), account,
        from_account: kind === 'promoted' ? null : from || null, from_title: fromTitle || null });
    }
    return out;
  });
}

/** The next open renewal's close date ('YYYY-MM-DD') for each of these accounts that has one. */
export function renewals(accountIds: string[]): Promise<Map<string, string>> {
  const ids = [...new Set(accountIds)].filter(Boolean);
  if (!ids.length) return Promise.resolve(new Map());
  return memo(`renewals:${key(ids)}`, SALESFORCE_TTL_MS, async () => {
    // The view keeps a daily snapshot; reading only the last few days (then the newest of them) avoids
    // scanning its whole history for MAX(DS).
    const rows = await q(
      `WITH o AS (
         SELECT SALESFORCE_ACCOUNT_ID AS A, CLOSE_DATE, DS FROM ${OPPS}
          WHERE DS >= DATEADD(day, -4, CURRENT_DATE()) AND IS_OPEN AND OPPORTUNITY_TYPE = 'Renewal'
            AND SALESFORCE_ACCOUNT_ID IN (${list(ids)})
         QUALIFY DS = MAX(DS) OVER ())
       SELECT A, TO_CHAR(MIN(TRY_TO_DATE(CLOSE_DATE)), 'YYYY-MM-DD') AS D FROM o
        WHERE TRY_TO_DATE(CLOSE_DATE) >= CURRENT_DATE() GROUP BY 1`, ids);
    return new Map(rows.filter((r) => r.D).map((r) => [String(r.A), String(r.D)]));
  });
}

export type PersonSignals = { events: { name: string; date: string; status: string; came: boolean }[];
  roles: { at: number; title: string; account: string }[]; renewal: string | null };

/** One person's events (a year back and coming up), their role history, and their account's next renewal. */
export function personSignals(personId: string, accountId: string | null): Promise<PersonSignals> {
  return memo(`signals:${personId}:${accountId ?? ''}`, SALESFORCE_TTL_MS, async () => {
    const [events, roles, renewal] = await Promise.all([
      q(`SELECT c.SALESFORCE_CAMPAIGN_NAME AS NAME, TO_CHAR(c.SALESFORCE_CAMPAIGN_START_DATE_AT::DATE, 'YYYY-MM-DD') AS D,
                m.SALESFORCE_CAMPAIGN_MEMBER_STATUS AS ST, ${CAME} AS CAME
           FROM ${MEMBERS} m JOIN ${CAMPAIGNS} c ON c.SALESFORCE_CAMPAIGN_ID = m.SALESFORCE_CAMPAIGN_ID
          WHERE m.SALESFORCE_LEAD_AND_CONTACT_ID = ? AND c.IS_SALESFORCE_CAMPAIGN_EVENT_OR_WEBINAR
            AND c.SALESFORCE_CAMPAIGN_START_DATE_AT >= DATEADD(day, -365, CURRENT_DATE())
          ORDER BY c.SALESFORCE_CAMPAIGN_START_DATE_AT DESC LIMIT 20`, [personId]),
      q(`SELECT DATE_PART(EPOCH_SECOND, MIN(v.VALID_FROM)) AS AT, v.SALESFORCE_LEAD_AND_CONTACT_TITLE AS TITLE, a.SALESFORCE_ACCOUNT_NAME AS ACCOUNT
           FROM ${PERSON_HISTORY} v LEFT JOIN ${ACCOUNTS} a ON a.SALESFORCE_ACCOUNT_ID = v.SALESFORCE_ACCOUNT_ID
          WHERE v.SALESFORCE_LEAD_AND_CONTACT_ID = ? AND v.SALESFORCE_LEAD_AND_CONTACT_TITLE IS NOT NULL
          GROUP BY 2, 3 ORDER BY 1 DESC LIMIT 12`, [personId]),
      accountId ? renewals([accountId]) : Promise.resolve(new Map<string, string>()),
    ]);
    // Keep a role only when it differs from the one after it in more than wording or the account's legal name.
    const kept: PersonSignals['roles'] = [];
    for (const r of roles) {
      const role = { at: Number(r.AT), title: String(r.TITLE), account: String(r.ACCOUNT ?? '') };
      const prev = kept[kept.length - 1];
      if (prev && !newRole(role.title, prev.title) && sameCompany(role.account, prev.account)) continue;
      kept.push(role);
    }
    return {
      events: events.map((e) => ({ name: String(e.NAME ?? ''), date: String(e.D), status: String(e.ST ?? ''),
        came: e.CAME === true || String(e.CAME).toLowerCase() === 'true' })),
      roles: kept, renewal: accountId ? renewal.get(accountId) ?? null : null,
    };
  });
}

export type Regular = { person_id: string; email: string; name: string; title: string; account: string; account_id: string; level: string;
  attended: number; last: string; events: { campaign_id: string; name: string; date: string; status: string }[] };

/** The people in your book who came to the most Snowflake events and webinars in the last `days` (two or
 *  more), with what they came to, newest first. */
export function regulars(book: string[], days = 365): Promise<Regular[]> {
  if (!book.length) return Promise.resolve([]);
  return memo(`regulars:${days}:${key(book)}`, SALESFORCE_TTL_MS, async () => {
    const rows = await q(
      `SELECT LOWER(p.EMAIL) AS EMAIL, ANY_VALUE(p.PERSON_ID) AS PERSON_ID, ANY_VALUE(p.FIRST_NAME) AS FIRST_NAME, ANY_VALUE(p.LAST_NAME) AS LAST_NAME,
              ANY_VALUE(p.TITLE) AS TITLE, ANY_VALUE(p.SENIORITY) AS SENIORITY, ANY_VALUE(p.ACCOUNT_NAME) AS ACCOUNT, ANY_VALUE(p.ACCOUNT_ID) AS ACCOUNT_ID,
              COUNT(DISTINCT c.SALESFORCE_CAMPAIGN_ID) AS N, TO_CHAR(MAX(c.SALESFORCE_CAMPAIGN_START_DATE_AT)::DATE, 'YYYY-MM-DD') AS LAST,
              ARRAY_AGG(OBJECT_CONSTRUCT('campaign_id', c.SALESFORCE_CAMPAIGN_ID, 'name', c.SALESFORCE_CAMPAIGN_NAME,
                'date', TO_CHAR(c.SALESFORCE_CAMPAIGN_START_DATE_AT::DATE, 'YYYY-MM-DD'), 'status', m.SALESFORCE_CAMPAIGN_MEMBER_STATUS))
                WITHIN GROUP (ORDER BY c.SALESFORCE_CAMPAIGN_START_DATE_AT DESC)::VARIANT AS EVENTS
         FROM ${MEMBERS} m
         JOIN ${CAMPAIGNS} c ON c.SALESFORCE_CAMPAIGN_ID = m.SALESFORCE_CAMPAIGN_ID
         JOIN ${PEOPLE} p ON p.PERSON_ID = m.SALESFORCE_LEAD_AND_CONTACT_ID
        WHERE p.ACCOUNT_OWNER IN (${list(book)}) AND p.EMAIL IS NOT NULL
          AND NOT COALESCE(p.IS_SNOWFLAKE_EMPLOYEE, FALSE) AND NOT COALESCE(p.HAS_OPTED_OUT_OF_EMAIL, FALSE)
          AND NOT COALESCE(m.IS_SALESFORCE_CAMPAIGN_MEMBER_PARTNER_OR_SNOWFLAKE_EMPLOYEE, FALSE)
          AND c.IS_SALESFORCE_CAMPAIGN_EVENT_OR_WEBINAR AND NOT COALESCE(c.IS_SALESFORCE_CAMPAIGN_OPERATIONAL, FALSE)
          AND c.SALESFORCE_CAMPAIGN_START_DATE_AT BETWEEN DATEADD(day, -?, CURRENT_DATE()) AND CURRENT_DATE()
          AND ${CAME}
        GROUP BY 1 HAVING COUNT(DISTINCT c.SALESFORCE_CAMPAIGN_ID) >= 2
        ORDER BY N DESC, LAST DESC LIMIT 100`,
      [...book, days]);
    return rows.map((r) => {
      // A person can be both a lead and a contact, so the same event can come back twice.
      const seen = new Set<string>();
      const events = (typeof r.EVENTS === 'string' ? JSON.parse(r.EVENTS) : (r.EVENTS ?? [])) as Regular['events'];
      return {
        person_id: String(r.PERSON_ID), email: String(r.EMAIL), name: personName(r.FIRST_NAME, r.LAST_NAME) || String(r.EMAIL),
        title: String(r.TITLE ?? ''), account: String(r.ACCOUNT ?? ''), account_id: String(r.ACCOUNT_ID ?? ''),
        level: LEVELS[levelOf(r.SENIORITY as string, r.TITLE as string)], attended: Number(r.N), last: String(r.LAST),
        events: events.filter((e) => !seen.has(e.campaign_id) && seen.add(e.campaign_id)).slice(0, 25),
      };
    });
  });
}

const CONSUMPTION = 'SNOW_CERTIFIED.SALESFORCE_ACCOUNT.FCT_SALESFORCE_ACCOUNT_PRODUCT_CATEGORY_CONSUMPTION';
const BOOK_ACCOUNTS = 'SALES.RAVEN.D_SALESFORCE_ACCOUNT_CUSTOMERS';

export type Usage = { account_id: string; account: string; feature: string; credits: number };

/** Credits per telemetry feature for each account in the book over the last `days`. For ranking and
 *  matching only: emails never mention usage. */
export function usage(book: string[], days = 30): Promise<Usage[]> {
  if (!book.length) return Promise.resolve([]);
  return memo(`usage:${days}:${key(book)}`, SALESFORCE_TTL_MS, async () => {
    const rows = await q(
      `WITH a AS (
         SELECT SALESFORCE_ACCOUNT_ID AS ID, MAX(SALESFORCE_ACCOUNT_NAME) AS NAME FROM ${BOOK_ACCOUNTS}
          WHERE IS_REVENUE_ACCOUNT AND SALESFORCE_OWNER_NAME IN (${list(book)}) GROUP BY 1)
       SELECT u.SALESFORCE_ACCOUNT_ID AS ID, ANY_VALUE(a.NAME) AS NAME, u.FEATURE, SUM(u.CREDITS_TOTAL) AS CREDITS
         FROM ${CONSUMPTION} u JOIN a ON a.ID = u.SALESFORCE_ACCOUNT_ID
        WHERE u.DATE_AT >= DATEADD(day, -?, CURRENT_DATE()) AND u.CREDITS_TOTAL > 0
        GROUP BY u.SALESFORCE_ACCOUNT_ID, u.FEATURE`,
      [...book, days]);
    return rows.map((r) => ({ account_id: String(r.ID), account: String(r.NAME ?? ''), feature: String(r.FEATURE), credits: Number(r.CREDITS) }));
  });
}
