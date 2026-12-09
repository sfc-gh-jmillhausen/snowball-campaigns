import { route, UserError } from '@/lib/api';
import { json, q, STATE } from '@/lib/db';
import { isCampaignId } from '@/lib/spec';

export const dynamic = 'force-dynamic';

/** Who's in and who's out (with the reason), as your sender last built it. */
export const GET = route<{ id: string }>(async ({ me, params }) => {
  if (!isCampaignId(params.id)) throw new UserError('No such campaign', 404);
  const rows = await q(`SELECT DATA, LOADED_AT FROM ${STATE}.SC_AUDIENCE WHERE OWNER_EMAIL = ? AND CAMPAIGN_ID = ?`,
    [me.email, params.id]);
  if (!rows[0]) return { audience: null };
  return { audience: json(rows[0].DATA, {}), loaded_at: rows[0].LOADED_AT };
});
