import { route, UserError } from '@/lib/api';
import { RELATIONSHIPS } from '@/lib/contacts';
import { json, q, STATE } from '@/lib/db';
import { userHistory } from '@/lib/history';
import { relationships } from '@/lib/relationships';
import { isCampaignId, VARIANT_LABELS } from '@/lib/spec';
import { emailCheck } from '@/lib/verify';

export const dynamic = 'force-dynamic';

type Person = { email: string; variant?: string; zerobounce?: string; [k: string]: unknown };
const REL = Object.fromEntries(RELATIONSHIPS.map((r) => [r.id, r.label]));

/** Who's in and who's out (with the reason), as your sender last built it, with each address's check,
 *  how well you know them, and where they are in this campaign. */
export const GET = route<{ id: string }>(async ({ me, params }) => {
  if (!isCampaignId(params.id)) throw new UserError('No such campaign', 404);
  const [rows, checks, h, rel] = await Promise.all([
    q(`SELECT DATA, LOADED_AT FROM ${STATE}.SC_AUDIENCE WHERE OWNER_EMAIL = ? AND CAMPAIGN_ID = ?`, [me.email, params.id]),
    q(`SELECT EMAIL, STATUS, DATEDIFF('day', CHECKED_AT, CURRENT_TIMESTAMP()) AS AGE FROM ${STATE}.SC_VERIFY WHERE OWNER_EMAIL = ?`, [me.email]),
    userHistory(me.email),
    relationships(me.email),
  ]);
  if (!rows[0]) return { audience: null };
  const data = json<{ included?: Person[]; excluded?: Person[] }>(rows[0].DATA, {});
  const byEmail = new Map(checks.map((c) => [String(c.EMAIL).toLowerCase(), c]));
  const steps = h.campaignSteps(params.id);
  const label = (p: Person) => VARIANT_LABELS[p.variant ?? ''] ?? p.variant ?? '';
  const included = (data.included ?? []).map((p) => {
    const email = p.email.toLowerCase();
    const c = byEmail.get(email);
    // The audience build stores its own result; fall back to it when the sender hasn't synced one.
    const status = (c?.STATUS as string | undefined) ?? p.zerobounce;
    const age = c ? Number(c.AGE) : p.zerobounce ? 0 : null;
    // Progress is about this campaign; how well you know them is about every campaign.
    const o = h.outcome(email, params.id);
    const ever = h.outcome(email);
    const mine = [...(steps.get(email)?.values() ?? [])];
    const sentSteps = mine.filter((s) => s.sent).map((s) => s.step);
    const last = (h.byEmail.get(email) ?? []).filter((s) => s.sent).reduce((m, s) => Math.max(m, s.at), 0);
    const progress = o.replied ? 'Replied' : o.bounced ? 'Bounced' : h.dne.has(email) ? 'Unsubscribed'
      : sentSteps.length ? (Math.max(...sentSteps) === 1 ? 'First email sent' : `Follow-up ${Math.max(...sentSteps) - 1} sent`)
      : mine.some((s) => !s.sent) ? 'Queued' : 'Not emailed yet';
    return { ...p, version_label: label(p), email_check: emailCheck(status, age),
      relationship: REL[rel.of(email, ever.replied)], progress, last_emailed: last || null };
  });
  return { audience: { ...data, included }, loaded_at: rows[0].LOADED_AT };
});
