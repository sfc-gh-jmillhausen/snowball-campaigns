import { needProfile, route } from '@/lib/api';
import { q } from '@/lib/db';
import { History, importRules } from '@/lib/history';

export const dynamic = 'force-dynamic';

const PEOPLE = 'SALES.RAVEN.DIM_PERSON_LATEST_VIEW';
const DUE_DAYS = 60;
const LEADER = ['Manager', 'Director / Head of', 'VP', 'CxO / Founder'];

/** Accounts in your book you haven't emailed in 60+ days, with leaders nobody has emailed first. */
export const GET = route(async ({ me, profile }) => {
  const p = needProfile(profile);
  if (!p.book.length) return { accounts: [] };
  const [rows, h] = await Promise.all([
    q(`SELECT ACCOUNT_ID, ACCOUNT_NAME, ACCOUNT_OWNER, LOWER(EMAIL) AS EMAIL, SENIORITY
         FROM ${PEOPLE}
        WHERE ACCOUNT_OWNER IN (${p.book.map(() => '?').join(', ')}) AND EMAIL IS NOT NULL
          AND NOT COALESCE(IS_SNOWFLAKE_EMPLOYEE, FALSE)`, p.book),
    importRules(me.email).then((r) => History.load(me.email, r)),
  ]);
  const now = Date.now() / 1000;
  const acc = new Map<string, { account_id: string; account: string; owner: string; people: number; leaders: number;
    leaders_not_emailed: number; last_emailed: number | null }>();
  for (const r of rows) {
    const id = String(r.ACCOUNT_ID);
    const a = acc.get(id) ?? { account_id: id, account: String(r.ACCOUNT_NAME ?? ''), owner: String(r.ACCOUNT_OWNER ?? ''),
      people: 0, leaders: 0, leaders_not_emailed: 0, last_emailed: null };
    const sends = (h.byEmail.get(String(r.EMAIL)) ?? []).filter((s) => s.sent);
    const last = sends.length ? Math.max(...sends.map((s) => s.at)) : null;
    const leader = LEADER.includes(String(r.SENIORITY ?? ''));
    a.people++;
    if (leader) a.leaders++;
    if (leader && !sends.length) a.leaders_not_emailed++;
    if (last && (!a.last_emailed || last > a.last_emailed)) a.last_emailed = last;
    acc.set(id, a);
  }
  const due = [...acc.values()]
    .filter((a) => a.leaders_not_emailed > 0 && (!a.last_emailed || now - a.last_emailed > DUE_DAYS * 86400))
    .sort((x, y) => y.leaders_not_emailed - x.leaders_not_emailed || y.people - x.people)
    .slice(0, 40);
  return { due_days: DUE_DAYS, accounts: due };
});
