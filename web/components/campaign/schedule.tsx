'use client';

import { ErrorNote } from '@/components/shell';
import { OPEN, type Detail } from '@/components/campaign/types';
import { APPROVED_BATCH } from '@/lib/campaign-status';
import { api, changePrompt, followupsPrompt, sendPrompt, when } from '@/lib/client';
import { copyText } from '@/lib/clipboard';
import { addBusinessDays } from '@/lib/series';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';

const stepName = (n: number) => (n === 1 ? 'First email' : `Follow-up ${n - 1}`);
const day = (d: Date) => d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

/**
 * The campaign's schedule. part="next" (top of every campaign): progress and the one thing to do next.
 * part="steps" (top of Details): each step with when it went or will go out.
 * Sending is approved in Cortex Code (it shows every email first); approving the first email approves
 * the follow-ups too, and they then send on their own. Here you can only stop: Stop follow-ups.
 */
export function Schedule({ d, go, part }: { d: Detail; go: (tab: string) => void; part: 'next' | 'steps' }) {
  const qc = useQueryClient();
  const [copied, setCopied] = useState('');
  const refresh = () => qc.invalidateQueries({ queryKey: ['campaign', d.spec.id] });
  const series = useMutation({
    mutationFn: () => api(`/api/campaigns/${d.spec.id}/series`, { body: { action: 'stop' } }),
    onSuccess: refresh,
  });

  const steps = Array.from({ length: 1 + d.spec.followups.length }, (_, i) => i + 1);
  const campaignBatches = d.batches.filter((b) => b.kind === 'campaign');
  const working = d.jobs.find((j) => j.kind === 'audience' && OPEN.includes(j.state));
  const lastFirst = campaignBatches.find((b) => b.step === 1);
  const moreFirst = Number(lastFirst?.detail?.left_for_next_wave ?? 0);
  const changed = steps.filter((n) => d.followup_approval[String(n)] === 'changed');
  const approved = steps.some((n) => d.followup_approval[String(n)] === 'approved');
  // Follow-ups that haven't gone to anyone yet and aren't approved (e.g. after Stop).
  const unscheduled = steps.some((n) => d.followup_approval[String(n)] === 'none' && !d.stats.by_step[String(n)]?.sent);
  const sentFirst = d.stats.by_step['1']?.sent ?? 0;
  // Approved in Cortex Code and on its way: no longer a draft, even before the first one lands.
  const firstGoing = !sentFirst && (d.stats.queued > 0 || campaignBatches.some((b) => b.step === 1 && APPROVED_BATCH.includes(b.state)));

  const status = (n: number): string => {
    const st = d.stats.by_step[String(n)];
    if (st?.sent) return `${st.sent} sent${st.last_at ? ` · ${when(st.last_at)}` : ''}`;
    if (st?.queued) return `${st.queued} sending`;
    if (n === 1) return 'Not sent yet';
    const a = d.followup_approval[String(n)];
    if (a === 'changed') return 'Edited, needs approval';
    if (a === 'none' && n > d.locked_steps) return sentFirst ? 'Not scheduled' : 'Sends after approval';
    const prev = d.stats.by_step[String(n - 1)];
    const gap = Math.max(d.spec.followups[n - 2]?.after_business_days ?? 0, d.limits.followup_gap_business_days);
    return prev?.first_at ? `From ~${day(addBusinessDays(prev.first_at, gap))}` : `${gap} business days later`;
  };

  // Only something you need to do gets a bar; otherwise the step row says it all. Anything that sends
  // is a request to paste into Cortex Code, never a button here.
  let action: ReactNode = null;
  const ask = (key: string, prompt: string, label = 'Copy request for Cortex Code') => (
    <button onClick={async () => setCopied((await copyText(prompt)) ? key : '')}>{copied === key ? 'Copied, paste into Cortex Code' : label}</button>
  );
  const askCoco = (why: string) => <>{why}{' '}{ask('change', changePrompt(d.spec.name, d.spec.id))}</>;
  if (!Object.keys(d.spec.variants).length) action = askCoco('Write the emails with Cortex Code.');
  else if (d.problems.length) action = askCoco(`Fix with Cortex Code: ${d.problems[0]}.`);
  else if (!d.audience) action = <>Find who it goes to. <button className="primary" onClick={() => go('details')}>Open Details</button></>;
  else if (changed.length) action = (
    <>{stepName(changed[0])} was edited after you approved it, so it won&apos;t send until you say yes in Cortex Code.{' '}
      <button className="go" onClick={() => go('details')}>Review it</button>{' '}
      {ask('followups', followupsPrompt(d.spec.name, d.spec.id))}</>
  );
  else if (firstGoing) action = <>Approved: the first emails go out from your Gmail on weekdays, 9 to 5, up to your daily limit.</>;
  else if (!sentFirst || moreFirst > 0) action = (
    <>{sentFirst ? `${moreFirst} more people are waiting (daily limit).`
      : <><b>Draft:</b> nothing sent or scheduled. When you&apos;re ready to send,</>}{' '}
      {ask('send', sendPrompt(d.spec.name, d.spec.id))}
      <span className="muted small"> Cortex Code shows you every email and sends only when you say yes.</span></>
  );
  else if (unscheduled && !approved) action = (
    <>Follow-ups aren&apos;t scheduled.{' '}
      <button className="go" onClick={() => go('details')}>Review them</button>{' '}
      {ask('followups', followupsPrompt(d.spec.name, d.spec.id))}</>
  );
  const stop = approved && !changed.length && (
    <li className="schedule-aside">
      <button className="link" disabled={series.isPending} onClick={() => { if (confirm('Stop the remaining follow-ups for this campaign?')) series.mutate(); }}>Stop follow-ups</button>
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
  if (!working && !action && !series.error) return null;
  return (
    <div className="schedule">
      {working && <Progress job={working} />}
      {action && <div className="next">{action}</div>}
      <ErrorNote error={series.error} />
    </div>
  );
}

const WORK: Record<string, [string, string, string]> = {
  audience: ['Sent to your Mac', 'Finding people and checking addresses', 'Recipients ready'],
};

/** What your Mac is doing for this campaign right now, so a big audience doesn't look stuck. */
function Progress({ job }: { job: Detail['jobs'][number] }) {
  const labels = WORK[job.kind] ?? WORK.audience;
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
