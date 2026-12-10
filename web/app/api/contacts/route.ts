import { body, needProfile, route, UserError } from '@/lib/api';
import { json, listCampaigns, q, STATE } from '@/lib/db';
import { History, importRules } from '@/lib/history';
import { levelOf, relationship, RELATIONSHIP_IDS, sideOf } from '@/lib/contacts';
import { saveOrg } from '@/lib/org';

export const dynamic = 'force-dynamic';

const PEOPLE = 'SALES.RAVEN.DIM_PERSON_LATEST_VIEW';
const CAP = 5000;

type OrgData = { org?: unknown; linkedin?: unknown; relationship?: Record<string, string> };

/** Everyone in your book with an email, how well you know them, and what you've sent them. */
export const GET = route(async ({ me, profile }) => {
  const p = needProfile(profile);
  if (!p.book.length) return { contacts: [], capped: false };
  const [rows, h, boards, org, campaigns] = await Promise.all([
    // Everyone you've emailed always makes the cut; the rest fill in by seniority.
    q(`SELECT p.PERSON_ID, p.FIRST_NAME, p.LAST_NAME, p.TITLE, p.SENIORITY, p.DEPARTMENT, p.EMAIL, p.TYPE,
              p.ACCOUNT_ID, p.ACCOUNT_NAME, p.ACCOUNT_OWNER
         FROM ${PEOPLE} p
         LEFT JOIN (SELECT DISTINCT LOWER(RECIPIENT) AS R FROM ${STATE}.SC_MESSAGE WHERE OWNER_EMAIL = ?) m ON m.R = LOWER(p.EMAIL)
        WHERE p.ACCOUNT_OWNER IN (${p.book.map(() => '?').join(', ')}) AND p.EMAIL IS NOT NULL
          AND NOT COALESCE(p.IS_SNOWFLAKE_EMPLOYEE, FALSE)
      QUALIFY ROW_NUMBER() OVER (PARTITION BY LOWER(p.EMAIL) ORDER BY IFF(p.TYPE = 'Contact', 0, 1), p.PERSON_ID) = 1
        ORDER BY IFF(m.R IS NULL, 1, 0), CASE p.SENIORITY WHEN 'CxO / Founder' THEN 0 WHEN 'VP' THEN 1 WHEN 'Director / Head of' THEN 2
                 WHEN 'Manager' THEN 3 ELSE 4 END, p.ACCOUNT_NAME, p.LAST_NAME
        LIMIT ${CAP + 1}`, [me.email, ...p.book]),
    importRules(me.email).then((r) => History.load(me.email, r)),
    q(`SELECT DATA:outcomes AS OUTCOMES FROM ${STATE}.SC_BOARD WHERE OWNER_EMAIL = ?`, [me.email]),
    q(`SELECT DATA FROM ${STATE}.SC_ORG WHERE OWNER_EMAIL = ?`, [me.email]),
    listCampaigns(me.email),
  ]);
  const outcomes = new Set(boards.flatMap((b) => json<{ email: string }[]>(b.OUTCOMES, []).map((o) => String(o.email).toLowerCase())));
  const overrides = json<OrgData>(org[0]?.DATA, {}).relationship ?? {};
  const names = new Map(campaigns.map((c) => [c.spec.id, c.spec.name]));
  const contacts = rows.slice(0, CAP).map((r) => {
    const email = String(r.EMAIL).toLowerCase();
    const sends = (h.byEmail.get(email) ?? []).filter((s) => s.sent).sort((a, b) => b.at - a.at);
    const o = h.outcome(email);
    return {
      person_id: String(r.PERSON_ID), email, name: `${r.FIRST_NAME ?? ''} ${r.LAST_NAME ?? ''}`.trim(),
      title: String(r.TITLE ?? ''), level: levelOf(r.SENIORITY as string), side: sideOf(false, r.DEPARTMENT as string),
      account: String(r.ACCOUNT_NAME ?? ''), account_id: String(r.ACCOUNT_ID ?? ''), type: String(r.TYPE ?? ''),
      relationship: relationship({ replied: o.replied, outcome: outcomes.has(email) }, overrides[email]),
      manual: email in overrides,
      replied: o.replied, bounced: o.bounced,
      last_emailed: sends[0] ? { campaign: names.get(sends[0].campaign ?? '') ?? 'Earlier email', at: sends[0].at } : null,
      history: sends.slice(0, 20).map((s) => ({ campaign: names.get(s.campaign ?? '') ?? 'Earlier email', step: s.step, at: s.at })),
    };
  });
  // Back to level order for display.
  contacts.sort((a, b) => a.level - b.level || a.account.localeCompare(b.account) || a.name.localeCompare(b.name));
  return { contacts, capped: rows.length > CAP };
});

/** Put someone in No contact, Friendly or Close / champion yourself, or back to automatic. */
export const POST = route(async ({ me, req }) => {
  const { email, relationship: rel } = await body<{ email: string; relationship: string }>(req);
  const e = String(email ?? '').trim().toLowerCase();
  if (!/^[^\s@"'<>]{1,200}@[^\s@"'<>]{1,200}$/.test(e)) throw new UserError('Pick a person');
  if (rel !== 'auto' && !RELATIONSHIP_IDS.includes(rel)) throw new UserError('Pick No contact, Friendly or Close / champion');
  const rows = await q(`SELECT DATA FROM ${STATE}.SC_ORG WHERE OWNER_EMAIL = ?`, [me.email]);
  const data = json<OrgData>(rows[0]?.DATA, {});
  data.relationship ??= {};
  if (rel === 'auto') delete data.relationship[e];
  else data.relationship[e] = rel;
  await saveOrg(me.email, data);
  return { ok: true };
});
