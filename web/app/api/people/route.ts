import { body, needProfile, route, UserError } from '@/lib/api';
import { json, q, STATE } from '@/lib/db';
import { saveOrg } from '@/lib/org';

export const dynamic = 'force-dynamic';

const PEOPLE = 'SALES.RAVEN.DIM_PERSON_LATEST_VIEW';

/** Accounts in your book, with how many people and leaders each has. */
export const GET = route(async ({ profile }) => {
  const p = needProfile(profile);
  if (!p.book.length) return { accounts: [] };
  const rows = await q(
    `SELECT ACCOUNT_ID, ANY_VALUE(ACCOUNT_NAME) AS ACCOUNT, ANY_VALUE(ACCOUNT_OWNER) AS OWNER, ANY_VALUE(ACCOUNT_SEGMENT) AS SEGMENT,
            COUNT(*) AS PEOPLE,
            COUNT_IF(SENIORITY IN ('Manager', 'Director / Head of', 'VP', 'CxO / Founder')) AS LEADERS
       FROM ${PEOPLE}
      WHERE ACCOUNT_OWNER IN (${p.book.map(() => '?').join(', ')}) AND EMAIL IS NOT NULL AND NOT COALESCE(IS_SNOWFLAKE_EMPLOYEE, FALSE)
      GROUP BY 1 ORDER BY LEADERS DESC, PEOPLE DESC`,
    p.book,
  );
  return {
    accounts: rows.map((r) => ({ account_id: r.ACCOUNT_ID, account: r.ACCOUNT, owner: r.OWNER, segment: r.SEGMENT,
      people: Number(r.PEOPLE), leaders: Number(r.LEADERS) })),
  };
});

type Linked = { person_id: string; status: 'NONE' | 'SENT' | 'CONNECTED'; url?: string };

/** LinkedIn status is set by hand; nothing is scraped. */
export const POST = route(async ({ me, req }) => {
  const { person_id, status, url } = await body<Linked>(req);
  if (!/^[A-Za-z0-9]{15,18}$/.test(String(person_id))) throw new UserError('Bad person');
  if (!['NONE', 'SENT', 'CONNECTED'].includes(status)) throw new UserError('Bad status');
  if (url && !/^https:\/\/([a-z]{2,3}\.)?linkedin\.com\/[^\s"'<>]{1,300}$/.test(url)) throw new UserError('That isn’t a LinkedIn profile link');
  const rows = await q(`SELECT DATA FROM ${STATE}.SC_ORG WHERE OWNER_EMAIL = ?`, [me.email]);
  const data = json<{ org?: Record<string, Record<string, string | null>>; linkedin?: Record<string, { status: string; url?: string }> }>(rows[0]?.DATA, {});
  data.linkedin ??= {};
  if (status === 'NONE' && !url) delete data.linkedin[person_id];
  else data.linkedin[person_id] = { status, ...(url ? { url } : {}) };
  await saveOrg(me.email, data);
  return { ok: true };
});
