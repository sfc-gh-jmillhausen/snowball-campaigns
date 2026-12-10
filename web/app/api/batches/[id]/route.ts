import { body, needProfile, route, UserError } from '@/lib/api';
import { getCampaign, json, newJob, q, saveCampaign, STATE } from '@/lib/db';
import { approveFollowups } from '@/lib/series';

export const dynamic = 'force-dynamic';

type P = { id: string };

async function load(email: string, id: string) {
  if (!/^[A-Za-z0-9-]{8,64}$/.test(id)) throw new UserError('No such batch', 404);
  const rows = await q(
    `SELECT BATCH_ID, CAMPAIGN_ID, STEP, KIND, STATE, DIGEST, DETAIL, MESSAGES, UPDATED_AT,
            DATEDIFF('hour', UPDATED_AT, CURRENT_TIMESTAMP()) AS AGE_H
       FROM ${STATE}.SC_BATCH WHERE OWNER_EMAIL = ? AND BATCH_ID = ?`, [email, id]);
  if (!rows[0]) throw new UserError('No such batch', 404);
  return rows[0];
}

/** Every recipient and the exact email they get, as your sender rendered it. */
export const GET = route<P>(async ({ me, params }) => {
  const b = await load(me.email, params.id);
  return {
    batch_id: b.BATCH_ID, campaign_id: b.CAMPAIGN_ID, step: Number(b.STEP), kind: b.KIND, state: b.STATE,
    digest: b.DIGEST, detail: json(b.DETAIL, {}), messages: json(b.MESSAGES, []), age_hours: Number(b.AGE_H),
  };
});

/** Approve exactly what you previewed (by digest), or cancel. Approving a campaign email also approves
 * the follow-ups after it on their current copy, so they go out on schedule to people who haven't replied. */
export const POST = route<P>(async ({ me, profile, params, req }) => {
  const { action, digest } = await body<{ action: 'approve' | 'cancel'; digest?: string }>(req);
  const b = await load(me.email, params.id);
  if (action === 'approve') {
    if (b.STATE !== 'PREVIEW') throw new UserError('This batch isn’t waiting for approval anymore');
    if (!digest || digest !== b.DIGEST) throw new UserError('The batch changed since you opened it. Reload and review again.');
    if (Number(b.AGE_H) >= 20) throw new UserError('This preview is more than 20 hours old. Build a fresh batch so the checks are current.');
    const done = await q(
      `UPDATE ${STATE}.SC_BATCH SET STATE = 'APPROVED', APPROVED_AT = CURRENT_TIMESTAMP(), APPROVED_BY = ?, UPDATED_AT = CURRENT_TIMESTAMP()
        WHERE OWNER_EMAIL = ? AND BATCH_ID = ? AND STATE = 'PREVIEW' AND DIGEST = ?`,
      [me.login, me.email, params.id, digest]);
    if (!Number(done[0]?.['number of rows updated'] ?? 1)) throw new UserError('This batch isn’t waiting for approval anymore');
    if (b.KIND === 'campaign') {
      const spec = await getCampaign(me.email, String(b.CAMPAIGN_ID));
      if (spec?.followups?.length) {
        await saveCampaign(me.email, { ...spec, series: approveFollowups(spec, needProfile(profile), me.login, { afterStep: Number(b.STEP) }) });
      }
    }
    return { state: 'APPROVED' };
  }
  if (action === 'cancel') {
    if (b.STATE === 'PREVIEW' || b.STATE === 'APPROVED') {
      await q(`UPDATE ${STATE}.SC_BATCH SET STATE = 'CANCELLED', UPDATED_AT = CURRENT_TIMESTAMP()
                WHERE OWNER_EMAIL = ? AND BATCH_ID = ? AND STATE IN ('PREVIEW', 'APPROVED')`, [me.email, params.id]);
      const after = await load(me.email, params.id);
      if (after.STATE === 'CANCELLED') return { state: 'CANCELLED' };
    }
    if (['CLAIMED', 'QUEUED'].includes(String(b.STATE))) {
      await newJob(me.email, 'cancel', String(b.CAMPAIGN_ID), { batch_id: params.id });
      return { state: 'CANCELLING' };
    }
    throw new UserError('This batch can’t be cancelled now');
  }
  throw new UserError('Unknown action');
});
