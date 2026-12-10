import { body, route, UserError } from '@/lib/api';
import { heartbeat, jobs, newJob, STATE } from '@/lib/db';

export const dynamic = 'force-dynamic';

/** Your sender's last check-in (light enough to poll), and the latest signature refresh. */
export const GET = route(async ({ me, profile }) => {
  const [sender, recent] = await Promise.all([heartbeat(me.email), jobs(me.email, undefined, 20)]);
  return { sender, onboarded: !!profile?.onboarded_at, state_schema: STATE,
    signature_job: recent.find((j) => j.kind === 'signature') ?? null };
});

/** Ask your sender to copy your signature from Gmail again. It reads Sent mail and changes nothing. */
export const POST = route(async ({ me, req }) => {
  const { action } = await body<{ action: string }>(req);
  if (action !== 'signature') throw new UserError('Unknown request');
  const open = (await jobs(me.email, undefined, 20)).find((j) => j.kind === 'signature' && ['PENDING', 'CLAIMED'].includes(j.state));
  return { job_id: open?.job_id ?? await newJob(me.email, 'signature', null, {}) };
});
