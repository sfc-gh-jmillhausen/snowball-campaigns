import { body, route, UserError } from '@/lib/api';
import { getCampaign, saveCampaign } from '@/lib/db';
import { isCampaignId } from '@/lib/spec';

export const dynamic = 'force-dynamic';

type P = { id: string };

/** Stop every follow-up from sending on its own. Scheduling follow-ups is a yes in Cortex Code
 *  (`snowball-campaigns approve-followups`), never here. */
export const POST = route<P>(async ({ me, params, req }) => {
  if (!isCampaignId(params.id)) throw new UserError('No such campaign', 404);
  const spec = await getCampaign(me.email, params.id);
  if (!spec) throw new UserError('No such campaign', 404);
  const { action } = await body<{ action: 'stop' }>(req);
  if (action === 'stop') {
    await saveCampaign(me.email, { ...spec, series: null });
    return { stopped: true };
  }
  throw new UserError('Unknown action');
});
