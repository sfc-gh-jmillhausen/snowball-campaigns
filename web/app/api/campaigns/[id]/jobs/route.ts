import { body, needProfile, route, UserError } from '@/lib/api';
import { getCampaign, jobs, newJob, q, STATE } from '@/lib/db';
import { pickExamples } from '@/lib/examples';
import { userHistory } from '@/lib/history';
import { hasErrors, lintCampaign } from '@/lib/lint';
import { ownersOutsideBook } from '@/lib/book-rules';
import { typeProblems } from '@/lib/campaign-types';
import { isCampaignId, lockedSteps, validate } from '@/lib/spec';

export const dynamic = 'force-dynamic';

type P = { id: string };
type Ask = { kind: 'audience' | 'batch' | 'test' | 'test_result' | 'examples'; step?: number; variant?: string; test?: 'mail_tester' | 'glockapps' };

/**
 * Work for your sender. It runs on your laptop with your own Snowhouse login, Gmail and keys:
 * audience (Snowhouse query + guardrails + ZeroBounce), batch (who's eligible now, rendered for
 * review), and deliverability tests. The app never sends anything itself.
 */
export const POST = route<P>(async ({ me, profile, params, req }) => {
  const p = needProfile(profile);
  if (!isCampaignId(params.id)) throw new UserError('No such campaign', 404);
  const spec = await getCampaign(me.email, params.id);
  if (!spec) throw new UserError('No such campaign', 404);
  const ask = await body<Ask>(req);
  const step = Math.trunc(Number(ask.step ?? 1));

  if (ask.kind === 'examples') {
    // A few emails this campaign really sent, read from your Gmail Sent by your sender. Picked here,
    // from your own send history, so the browser never chooses which messages get read.
    const open = (await jobs(me.email, spec.id, 30)).find((j) => j.kind === 'examples' && ['PENDING', 'CLAIMED'].includes(j.state));
    if (open) return { job_id: open.job_id, existing: true };
    const picks = pickExamples(await userHistory(me.email), spec.id);
    if (!picks.length) throw new UserError('Nothing from this campaign has gone out yet');
    return { job_id: await newJob(me.email, 'examples', spec.id, { picks }) };
  }

  // Books come only from Salesforce, so a campaign file can't reach accounts outside yours.
  const outside = ownersOutsideBook(spec.audience?.owners, p.book);
  if (outside.length && ask.kind !== 'test_result') {
    throw new UserError(`${outside.join(' and ')} ${outside.length === 1 ? "isn't" : "aren't"} in your book. Only accounts Salesforce assigns you can be emailed.`);
  }

  if (ask.kind === 'audience') {
    const problems = validate(spec, p.limits, false);
    if (problems.length) throw new UserError(problems[0]);
  } else if (ask.kind === 'batch' || ask.kind === 'test') {
    if (step < 1 || step > 1 + (spec.followups?.length ?? 0)) throw new UserError('That step doesn’t exist');
    if (step <= lockedSteps(spec)) throw new UserError('That step was sent before the import');
    const problems = [...validate(spec, p.limits), ...(step === 1 ? typeProblems(spec) : [])];
    if (problems.length) throw new UserError(problems[0]);
    if (hasErrors(lintCampaign(spec, p))) throw new UserError('Fix the copy check errors first');
    if (ask.kind === 'batch') {
      const aud = await q(`SELECT 1 FROM ${STATE}.SC_AUDIENCE WHERE OWNER_EMAIL = ? AND CAMPAIGN_ID = ?`, [me.email, spec.id]);
      if (!aud.length) throw new UserError('Find recipients first (Recipients tab)');
    }
    if (ask.kind === 'test') {
      if (!ask.test || !['mail_tester', 'glockapps'].includes(ask.test)) throw new UserError('Pick a test');
      if (!ask.variant || !spec.variants[ask.variant]) throw new UserError('Pick a version to test');
    }
  } else if (ask.kind !== 'test_result') {
    throw new UserError('Unknown request');
  }

  const open = (await jobs(me.email, spec.id, 30)).find(
    (j) => j.kind === ask.kind && ['PENDING', 'CLAIMED', 'WAITING'].includes(j.state)
      && Number(j.payload.step ?? 1) === step && (j.payload.variant ?? null) === (ask.variant ?? null)
      && (j.payload.test ?? null) === (ask.test ?? null),
  );
  if (open) return { job_id: open.job_id, existing: true };

  const profileForSender = {
    name: p.name, first_name: p.first_name, email: p.email, timezone: p.timezone, book: p.book,
    limits: p.limits, required_tests: p.required_tests, footer_address: p.footer_address,
  };
  const id = await newJob(me.email, ask.kind, spec.id, {
    spec, step, variant: ask.variant ?? null, test: ask.test ?? null, profile: profileForSender,
  });
  return { job_id: id };
});
