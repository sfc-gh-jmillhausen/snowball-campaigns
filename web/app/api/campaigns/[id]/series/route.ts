import { body, needProfile, route, UserError } from '@/lib/api';
import { getCampaign, saveCampaign } from '@/lib/db';
import { approveFollowups, followupSteps } from '@/lib/series';
import { isCampaignId } from '@/lib/spec';

export const dynamic = 'force-dynamic';

type P = { id: string };

/** Approve follow-up copy (one step after an edit, or all of them), or stop every follow-up from sending on its own. */
export const POST = route<P>(async ({ me, profile, params, req }) => {
  const p = needProfile(profile);
  if (!isCampaignId(params.id)) throw new UserError('No such campaign', 404);
  const spec = await getCampaign(me.email, params.id);
  if (!spec) throw new UserError('No such campaign', 404);
  const { action, step } = await body<{ action: 'approve' | 'stop'; step?: number }>(req);
  if (action === 'stop') {
    await saveCampaign(me.email, { ...spec, series: null });
    return { stopped: true };
  }
  if (action === 'approve' && step === undefined) {
    if (!followupSteps(spec).length) throw new UserError('This campaign has no follow-ups to schedule');
    await saveCampaign(me.email, { ...spec, series: approveFollowups(spec, p, me.login, { afterStep: 1 }) });
    return { approved: 'all' };
  }
  if (action === 'approve') {
    const n = Math.trunc(Number(step));
    if (!followupSteps(spec).includes(n)) throw new UserError('That follow-up can’t be approved');
    const series = approveFollowups(spec, p, me.login, { only: n });
    if (!series.steps[String(n)]) throw new UserError('Finish this follow-up’s copy first');
    await saveCampaign(me.email, { ...spec, series });
    return { approved: n };
  }
  throw new UserError('Unknown action');
});
