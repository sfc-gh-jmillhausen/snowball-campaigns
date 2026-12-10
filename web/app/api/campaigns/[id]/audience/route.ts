import { route, UserError } from '@/lib/api';
import { json, q, STATE } from '@/lib/db';
import { isCampaignId, VARIANT_LABELS } from '@/lib/spec';
import { emailCheck } from '@/lib/verify';

export const dynamic = 'force-dynamic';

type Person = { email: string; variant?: string; zerobounce?: string; [k: string]: unknown };

/** Who's in and who's out (with the reason), as your sender last built it, with each address's check. */
export const GET = route<{ id: string }>(async ({ me, params }) => {
  if (!isCampaignId(params.id)) throw new UserError('No such campaign', 404);
  const rows = await q(`SELECT DATA, LOADED_AT FROM ${STATE}.SC_AUDIENCE WHERE OWNER_EMAIL = ? AND CAMPAIGN_ID = ?`,
    [me.email, params.id]);
  if (!rows[0]) return { audience: null };
  const data = json<{ included?: Person[]; excluded?: Person[] }>(rows[0].DATA, {});
  const checks = await q(
    `SELECT EMAIL, STATUS, DATEDIFF('day', CHECKED_AT, CURRENT_TIMESTAMP()) AS AGE FROM ${STATE}.SC_VERIFY WHERE OWNER_EMAIL = ?`,
    [me.email]);
  const byEmail = new Map(checks.map((c) => [String(c.EMAIL).toLowerCase(), c]));
  const label = (p: Person) => VARIANT_LABELS[p.variant ?? ''] ?? p.variant ?? '';
  const included = (data.included ?? []).map((p) => {
    const c = byEmail.get(p.email.toLowerCase());
    // The audience build stores its own result; fall back to it when the sender hasn't synced one.
    const status = (c?.STATUS as string | undefined) ?? p.zerobounce;
    const age = c ? Number(c.AGE) : p.zerobounce ? 0 : null;
    return { ...p, version_label: label(p), email_check: emailCheck(status, age) };
  });
  return { audience: { ...data, included }, loaded_at: rows[0].LOADED_AT };
});
