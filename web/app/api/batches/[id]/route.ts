import { body, route, UserError } from '@/lib/api';
import { json, newJob, q, STATE } from '@/lib/db';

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

/** Cancel whatever hasn't gone out. Approving happens in Cortex Code (`snowball-campaigns approve`), never here. */
export const POST = route<P>(async ({ me, params, req }) => {
  const { action } = await body<{ action: 'cancel' }>(req);
  const b = await load(me.email, params.id);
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
