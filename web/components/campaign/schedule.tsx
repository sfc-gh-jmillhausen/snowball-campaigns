'use client';

import { ErrorNote } from '@/components/shell';
import { OPEN, type Detail } from '@/components/campaign/types';
import { api, changePrompt, when } from '@/lib/client';
import { copyText } from '@/lib/clipboard';
import { addBusinessDays } from '@/lib/series';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useState, type ReactNode } from 'react';

const stepName = (n: number) => (n === 1 ? 'First email' : `Follow-up ${n - 1}`);
const day = (d: Date) => d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

/**
 * The campaign's schedule. part="next" (top of every campaign): progress and the one thing to do next.
 * part="steps" (top of Details): each step with when it went or will go out.
 * Approving the first email approves the follow-ups too; they then send on their own.
 */
export function Schedule({ d, go, part }: { d: Detail; go: (tab: string) => void; part: 'next' | 'steps' }) {
  const qc = useQueryClient();
  const [copied, setCopied] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ['campaign', d.spec.id] });
  const job = useMutation({ mutationFn: (step: number) => api(`/api/campaigns/${d.spec.id}/jobs`, { body: { kind: 'batch', step } }), onSuccess: refresh });
  const series = useMutation({
    mutationFn: (b: { action: 'approve' | 'stop'; step?: number }) => api(`/api/campaigns/${d.spec.id}/series`, { body: b }),
    onSuccess: refresh,
  });

  const steps = Array.from({ length: 1 + d.spec.followups.length }, (_, i) => i + 1);
  const campaignBatches = d.batches.filter((b) => b.kind === 'campaign');
  const preview = campaignBatches.find((b) => b.state === 'PREVIEW');
  const building = d.jobs.find((j) => j.kind === 'batch' && OPEN.includes(j.state));
  const working = d.jobs.find((j) => (j.kind === 'batch' || j.kind === 'audience') && OPEN.includes(j.state));
  const lastFirst = campaignBatches.find((b) => b.step === 1);
  const moreFirst = Number(lastFirst?.detail?.left_for_next_wave ?? 0);
  const changed = steps.filter((n) => d.followup_approval[String(n)] === 'changed');
  const approved = steps.some((n) => d.followup_approval[String(n)] === 'approved');
  // Follow-ups that haven't gone to anyone yet and aren't approved (e.g. after Stop).
  const unscheduled = steps.some((n) => d.followup_approval[String(n)] === 'none' && !d.stats.by_step[String(n)]?.sent);
  const sentFirst = d.stats.by_step['1']?.sent ?? 0;

  const status = (n: number): string => {
    const st = d.stats.by_step[String(n)];
    if (st?.sent) return `${st.sent} sent${st.last_at ? ` · ${when(st.last_at)}` : ''}`;
    if (st?.queued) return `${st.queued} sending`;
    if (n === 1) return preview ? 'Ready to review' : 'Not sent yet';
    const a = d.followup_approval[String(n)];
    if (a === 'changed') return 'Edited, needs approval';
    if (a === 'none' && n > d.locked_steps) return sentFirst ? 'Not scheduled' : 'Sends after approval';
    const prev = d.stats.by_step[String(n - 1)];
    const gap = Math.max(d.spec.followups[n - 2]?.after_business_days ?? 0, d.limits.followup_gap_business_days);
    return prev?.first_at ? `From ~${day(addBusinessDays(prev.first_at, gap))}` : `${gap} business days later`;
  };

  // Only something you need to do gets a bar; otherwise the step row says it all.
  let action: ReactNode = null;
  const askCoco = (why: string) => (
    <>{why}{' '}<button onClick={async () => setCopied(await copyText(changePrompt(d.spec.name, d.spec.id)))}>{copied ? 'Copied' : 'Copy prompt for Cortex Code'}</button></>
  );
  if (!Object.keys(d.spec.variants).length) action = askCoco('Write the emails with Cortex Code.');
  else if (d.problems.length) action = askCoco(`Fix with Cortex Code: ${d.problems[0]}.`);
  else if (!d.audience) action = <>Find who it goes to. <button className="primary" onClick={() => go('details')}>Open Details</button></>;
  else if (preview && Date.now() - new Date(preview.updated_at).getTime() >= 20 * 3600_000) action = (
    <>The emails waiting for review are over 20 hours old.{' '}
      <button className="primary" disabled={job.isPending || !!building} onClick={() => job.mutate(preview.step)}>Prepare a fresh set</button></>
  );
  else if (preview) action = (
    <><b>Ready to review: </b>{preview.messages} {preview.messages === 1 ? 'email' : 'emails'} for {stepName(preview.step).toLowerCase()}.{' '}
      <Link className="btn go" href={`/batches/${preview.batch_id}`}>Review &amp; approve</Link></>
  );
  else if (building) action = null;
  else if (changed.length) action = (
    <>{stepName(changed[0])} was edited after you approved it, so it won&apos;t send until you approve the new copy.{' '}
      <button className="go" disabled={series.isPending} onClick={() => go('details')}>Review it</button>{' '}
      <button disabled={series.isPending} onClick={() => series.mutate({ action: 'approve', step: changed[0] })}>Approve new copy</button></>
  );
  else if (!sentFirst || moreFirst > 0) action = (
    <>{sentFirst ? `${moreFirst} more people are waiting (daily limit).` : 'Everything is ready.'}{' '}
      <button className="primary" disabled={job.isPending} onClick={() => job.mutate(1)}>{sentFirst ? 'Prepare the next group' : 'Prepare the first email'}</button>
      <span className="muted small"> You review every email before anything sends.</span></>
  );
  else if (unscheduled && !approved) action = (
    <>Follow-ups aren&apos;t scheduled.{' '}
      <button className="go" disabled={series.isPending} onClick={() => go('details')}>Review them</button>{' '}
      <button disabled={series.isPending} onClick={() => series.mutate({ action: 'approve' })}>Schedule follow-ups</button></>
  );
  const stop = approved && !changed.length && (
    <li className="schedule-aside">
      <button className="link" disabled={series.isPending} onClick={() => { if (confirm('Stop the remaining follow-ups for this campaign?')) series.mutate({ action: 'stop' }); }}>Stop follow-ups</button>
    </li>
  );

  if (part === 'steps') return (
    <div className="schedule">
      <ol className="schedule-steps">
        {steps.map((n) => (
          <li key={n}><b>{stepName(n)}</b><span className="muted small">{status(n)}</span></li>
        ))}
        {stop}
      </ol>
    </div>
  );
  if (!working && !action && !job.error && !series.error) return null;
  return (
    <div className="schedule">
      {working && <Progress job={working} />}
      {action && <div className="next">{action}</div>}
      <ErrorNote error={job.error ?? series.error} />
    </div>
  );
}

const WORK: Record<string, [string, string, string]> = {
  audience: ['Sent to your Mac', 'Finding people and checking addresses', 'Recipients ready'],
  batch: ['Sent to your Mac', 'Writing each email for review', 'Ready to review'],
};

/** What your Mac is doing for this campaign right now, so a big audience doesn't look stuck. */
function Progress({ job }: { job: Detail['jobs'][number] }) {
  const labels = WORK[job.kind] ?? WORK.batch;
  const at = job.state === 'PENDING' ? 0 : 1;
  const mins = Math.max(0, Math.round((Date.now() - new Date(job.state === 'PENDING' ? job.created_at : job.updated_at).getTime()) / 60_000));
  const note = job.state === 'PENDING'
    ? (mins >= 3 ? 'Your Mac hasn\'t picked this up yet. Make sure it\'s awake; it may be asking you to sign in to Snowhouse.' : 'Your Mac picks this up within a minute.')
    : `${mins ? `${mins} min so far. ` : ''}Big audiences can take a few minutes; you can leave this page.`;
  return (
    <div className="progress" role="status" aria-label={labels[at]}>
      <div className="progress-bar">{labels.map((l, i) => <span key={l} className={i < at ? 'done' : i === at ? 'now' : ''} />)}</div>
      <div className="small"><b>{labels[at]}</b> <span className="muted">{note}</span></div>
    </div>
  );
}
