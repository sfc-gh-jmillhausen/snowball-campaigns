/** Which accounts are yours: AE ownership, SE assignments, and the books of AEs you manage or overlay, from Salesforce data in Snowhouse. */
import { q } from '@/lib/db';
import { memo, SALESFORCE_TTL_MS } from '@/lib/memo';

export type Owner = { name: string; email: string | null; accounts: number; people: number; how: 'yours' | 'assigned' | 'team' | 'approved' | 'added' | 'requested' };
export type AccountPreview = { id: string; name: string; contacts: number };

const TEAM = 'SALES.SALES_ENGINEERING.SS_PROD_CUSTOMER_ACCOUNT_TEAM';
// Account owners and lead SEs: the same source other SE apps in Snowhouse use (revenue accounts only).
const ACCOUNTS = 'SALES.RAVEN.D_SALESFORCE_ACCOUNT_CUSTOMERS';
// Workday hierarchy; maps a work email to the employee name Salesforce shows as lead SE.
const EMPLOYEES = 'SALES.RAVEN.RAVEN_EMPLOYEE_WITH_REPORTING_CHAIN';
const PEOPLE = 'SALES.RAVEN.DIM_PERSON_LATEST_VIEW';
const USE_CASE_TEAM = 'SNOW_CERTIFIED.SALESFORCE_USE_CASE.DD_SALESFORCE_USE_CASE_USER_ASSOCIATION';
const SF_USERS = 'SNOW_CERTIFIED.SALESFORCE_USER.DD_SALESFORCE_USER';

/** Accounts you lead or overlay (bind: your email twice), with the AE who owns each. Managers are
 * the named leadership on the account team (GVP, RVP, DM, SE leadership); overlays are specialists on
 * one of the account's use-case teams. The all-sales-team list is not used: it spans whole regions. */
const TEAM_ACCOUNTS = `
  SELECT SALESFORCE_ACCOUNT_ID AS ID, ACCOUNT_OWNER_NAME AS OWNER, 'manager' AS AS_
    FROM ${TEAM}
   WHERE ? IN (LOWER(GVP_EMAIL), LOWER(RVP_EMAIL), LOWER(DM_EMAIL), LOWER(SE_VP_EMAIL), LOWER(SE_DIRECTOR_EMAIL),
               LOWER(SE_MANAGER_EMAIL), LOWER(SE_SUB_REGION_LEAD_EMAIL))
  UNION
  SELECT t.SALESFORCE_ACCOUNT_ID, t.ACCOUNT_OWNER_NAME, 'overlay'
    FROM ${USE_CASE_TEAM} a
    JOIN ${SF_USERS} u ON u.SALESFORCE_USER_ID = a.SALESFORCE_USER_ID AND LOWER(u.SALESFORCE_USER_EMAIL) = ?
    JOIN ${TEAM} t ON t.SALESFORCE_ACCOUNT_ID = a.SALESFORCE_ACCOUNT_ID`;

/** Owners detected for this person: accounts they own (AE), accounts where they're the lead SE, and
 * the books of the AEs they manage or overlay. */
export function detectOwners(email: string): Promise<{ role: string | null; owners: Owner[] }> {
  return memo(`owners:${email}`, SALESFORCE_TTL_MS, () => loadOwners(email));
}

async function loadOwners(email: string): Promise<{ role: string | null; owners: Owner[] }> {
  const [rows, team] = await Promise.all([
    q<{ NAME: string; EMAIL: string | null; ACCOUNTS: string; HOW: string }>(
      `WITH me AS (SELECT MAX(EMPLOYEE_NAME) AS NAME FROM ${EMPLOYEES} WHERE LOWER(PRIMARY_WORK_EMAIL) = ?),
       acct AS (
         SELECT DISTINCT SALESFORCE_ACCOUNT_ID, SALESFORCE_OWNER_NAME, LOWER(REP_EMAIL) AS REP_EMAIL, LEAD_SALES_ENGINEER_NAME
           FROM ${ACCOUNTS} WHERE IS_REVENUE_ACCOUNT
       )
       SELECT a.SALESFORCE_OWNER_NAME AS NAME, MAX(a.REP_EMAIL) AS EMAIL, COUNT(DISTINCT a.SALESFORCE_ACCOUNT_ID) AS ACCOUNTS,
              MAX(IFF(a.REP_EMAIL = ?, 'yours', 'assigned')) AS HOW
         FROM acct a CROSS JOIN me
        WHERE a.SALESFORCE_OWNER_NAME IS NOT NULL
          AND (a.REP_EMAIL = ? OR (me.NAME IS NOT NULL AND a.LEAD_SALES_ENGINEER_NAME = me.NAME))
        GROUP BY 1 ORDER BY 3 DESC`,
      [email, email, email],
    ),
    q<{ NAME: string; EMAIL: string | null; ACCOUNTS: string; MANAGER: boolean }>(
      `WITH mine AS (${TEAM_ACCOUNTS})
       SELECT m.OWNER AS NAME, MAX(LOWER(t.ACCOUNT_OWNER_EMAIL)) AS EMAIL, COUNT(DISTINCT m.ID) AS ACCOUNTS, BOOLOR_AGG(m.AS_ = 'manager') AS MANAGER
         FROM mine m LEFT JOIN ${TEAM} t ON t.SALESFORCE_ACCOUNT_ID = m.ID
        WHERE m.OWNER IS NOT NULL AND m.OWNER <> 'Not assigned'
        GROUP BY 1 ORDER BY 3 DESC`,
      [email, email],
    ).catch((e) => {
      // Team books are extra: if the app can't read them, you still get the books you own or lead.
      console.warn('[sc] team books unavailable', (e as Error).message);
      return [] as { NAME: string; EMAIL: string | null; ACCOUNTS: string; MANAGER: boolean }[];
    }),
  ]);
  const direct = rows.map((r) => ({
    name: r.NAME, email: r.EMAIL, accounts: Number(r.ACCOUNTS), people: 0, how: r.HOW === 'yours' ? 'yours' : 'assigned',
  } as Owner));
  const seen = new Set(direct.map((o) => o.name));
  const viaTeam = team.filter((r) => !seen.has(r.NAME))
    .map((r) => ({ name: r.NAME, email: r.EMAIL, accounts: Number(r.ACCOUNTS), people: 0, how: 'team' } as Owner));
  const owners = await withPeople([...direct, ...viaTeam]);
  const isAE = owners.some((o) => o.how === 'yours');
  const isSE = owners.some((o) => o.how === 'assigned');
  const role = isAE && isSE ? 'AE + SE' : isAE ? 'AE' : isSE ? 'SE'
    : team.some((r) => r.MANAGER) ? 'Manager' : team.length ? 'Overlay' : null;
  return { role, owners };
}

/** Account and contact counts for owner names (the book), as the audience query will see them. */
export async function bookSummary(names: string[]): Promise<Owner[]> {
  if (!names.length) return [];
  return memo(`book:${JSON.stringify(names)}`, SALESFORCE_TTL_MS, () => loadBook(names));
}

async function loadBook(names: string[]): Promise<Owner[]> {
  const rows = await q<{ NAME: string; ACCOUNTS: string; PEOPLE: string }>(
    `SELECT ACCOUNT_OWNER AS NAME, COUNT(DISTINCT ACCOUNT_ID) AS ACCOUNTS, COUNT(*) AS PEOPLE
       FROM ${PEOPLE} WHERE ACCOUNT_OWNER IN (${names.map(() => '?').join(', ')}) AND EMAIL IS NOT NULL GROUP BY 1`,
    names,
  );
  const by = new Map(rows.map((r) => [r.NAME, r]));
  return names.map((n) => ({ name: n, email: null, accounts: Number(by.get(n)?.ACCOUNTS ?? 0), people: Number(by.get(n)?.PEOPLE ?? 0), how: 'added' }));
}

async function withPeople(owners: Owner[]): Promise<Owner[]> {
  const counts = await bookSummary(owners.map((o) => o.name));
  const by = new Map(counts.map((c) => [c.name, c]));
  return owners.map((o) => ({ ...o, people: by.get(o.name)?.people ?? 0 }));
}

/** Accounts in one of your detected books: ones you own or are lead SE on, or, for a book you get
 * through your team, all of that AE's accounts. With contact counts. */
export async function previewAccounts(email: string, owner: string, how: Owner['how'] = 'yours'): Promise<AccountPreview[]> {
  const whose = how === 'team'
    ? 'TRUE'
    : '(LOWER(REP_EMAIL) = ? OR (me.NAME IS NOT NULL AND LEAD_SALES_ENGINEER_NAME = me.NAME))';
  const rows = await q<{ ID: string; NAME: string; CONTACTS: number }>(
    `WITH me AS (SELECT MAX(EMPLOYEE_NAME) AS NAME FROM ${EMPLOYEES} WHERE LOWER(PRIMARY_WORK_EMAIL) = ?),
     book AS (
       SELECT SALESFORCE_ACCOUNT_ID AS ID, MAX(SALESFORCE_ACCOUNT_NAME) AS NAME
         FROM ${ACCOUNTS} CROSS JOIN me
        WHERE IS_REVENUE_ACCOUNT AND SALESFORCE_OWNER_NAME = ?
          AND ${whose}
        GROUP BY 1
     ), contacts AS (
       SELECT ACCOUNT_ID, COUNT(*) AS CONTACTS
         FROM ${PEOPLE}
        WHERE ACCOUNT_OWNER = ? AND EMAIL IS NOT NULL
        GROUP BY 1
     )
     SELECT book.ID, book.NAME, COALESCE(contacts.CONTACTS, 0) AS CONTACTS
       FROM book LEFT JOIN contacts ON contacts.ACCOUNT_ID = book.ID
      ORDER BY book.NAME, book.ID LIMIT 101`,
    how === 'team' ? [email, owner, owner] : [email, owner, email, owner],
  );
  return rows.map((row) => ({ id: String(row.ID), name: String(row.NAME ?? ''), contacts: Number(row.CONTACTS) }));
}

/** Account owners by name, for "add another AE's book". */
export async function searchOwners(term: string): Promise<{ name: string; accounts: number }[]> {
  const t = term.trim();
  if (t.length < 2) return [];
  const rows = await q<{ NAME: string; ACCOUNTS: string }>(
    `SELECT ACCOUNT_OWNER_NAME AS NAME, COUNT(DISTINCT SALESFORCE_ACCOUNT_ID) AS ACCOUNTS FROM ${TEAM}
      WHERE ACCOUNT_OWNER_NAME ILIKE ? GROUP BY 1 ORDER BY 2 DESC LIMIT 8`,
    [`%${t.replace(/[%_\\]/g, (c) => '\\' + c)}%`],
  );
  return rows.map((r) => ({ name: r.NAME, accounts: Number(r.ACCOUNTS) }));
}
