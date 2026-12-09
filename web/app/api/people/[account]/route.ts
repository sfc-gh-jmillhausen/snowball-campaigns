import { body, needProfile, route, UserError } from '@/lib/api';
import { json, q, STATE } from '@/lib/db';
import { saveOrg } from '@/lib/org';

export const dynamic = 'force-dynamic';

const PEOPLE = 'SALES.RAVEN.DIM_PERSON_LATEST_VIEW';
const LEVEL: Record<string, number> = { 'CxO / Founder': 0, VP: 1, 'Director / Head of': 2, Manager: 3 };

type P = { account: string };

function check(id: string) {
  if (!/^[A-Za-z0-9]{15,18}$/.test(id)) throw new UserError('No such account', 404);
}

/** One account's people, Manager and up first, with your reporting lines and LinkedIn status. */
export const GET = route<P>(async ({ me, profile, params }) => {
  const p = needProfile(profile);
  check(params.account);
  const rows = await q(
    `SELECT PERSON_ID, FIRST_NAME, LAST_NAME, TITLE, SENIORITY, DEPARTMENT, EMAIL, TYPE, ACCOUNT_NAME, ACCOUNT_OWNER
       FROM ${PEOPLE} WHERE ACCOUNT_ID = ? AND ACCOUNT_OWNER IN (${p.book.map(() => '?').join(', ')})
        AND EMAIL IS NOT NULL AND NOT COALESCE(IS_SNOWFLAKE_EMPLOYEE, FALSE)
      QUALIFY ROW_NUMBER() OVER (PARTITION BY LOWER(EMAIL) ORDER BY IFF(TYPE = 'Contact', 0, 1), PERSON_ID) = 1
      ORDER BY 1`,
    [params.account, ...p.book],
  );
  if (!rows.length) throw new UserError('That account isn’t in your book', 404);
  const org = await q(`SELECT DATA FROM ${STATE}.SC_ORG WHERE OWNER_EMAIL = ?`, [me.email]);
  const data = json<{ org?: Record<string, Record<string, string | null>>; linkedin?: Record<string, { status: string; url?: string }> }>(org[0]?.DATA, {});
  const managers = data.org?.[params.account] ?? {};
  const people = rows.map((r) => ({
    person_id: String(r.PERSON_ID), name: `${r.FIRST_NAME ?? ''} ${r.LAST_NAME ?? ''}`.trim(), title: r.TITLE ?? '',
    seniority: r.SENIORITY ?? '', level: LEVEL[String(r.SENIORITY)] ?? 4, department: r.DEPARTMENT ?? '', email: String(r.EMAIL).toLowerCase(),
    manager_id: managers[String(r.PERSON_ID)] ?? null, linkedin: data.linkedin?.[String(r.PERSON_ID)] ?? { status: 'NONE' },
  })).sort((a, b) => a.level - b.level || a.name.localeCompare(b.name));
  return { account_id: params.account, account: rows[0].ACCOUNT_NAME, owner: rows[0].ACCOUNT_OWNER, people };
});

/** Set or clear who someone reports to. */
export const POST = route<P>(async ({ me, params, req }) => {
  check(params.account);
  const { person_id, manager_id } = await body<{ person_id: string; manager_id: string | null }>(req);
  for (const id of [person_id, manager_id].filter(Boolean) as string[]) check(id);
  if (person_id === manager_id) throw new UserError('Someone can’t report to themselves');
  const org = await q(`SELECT DATA FROM ${STATE}.SC_ORG WHERE OWNER_EMAIL = ?`, [me.email]);
  const data = json<{ org?: Record<string, Record<string, string | null>>; linkedin?: Record<string, unknown> }>(org[0]?.DATA, {});
  data.org ??= {};
  const lines = (data.org[params.account] ??= {});
  if (manager_id) {
    let cur: string | null | undefined = manager_id;
    for (let i = 0; cur && i < 50; i++) {
      if (cur === person_id) throw new UserError('That would make a loop');
      cur = lines[cur];
    }
    lines[person_id] = manager_id;
  } else delete lines[person_id];
  await saveOrg(me.email, data);
  return { ok: true };
});
