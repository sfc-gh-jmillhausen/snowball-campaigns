'use client';

import { ErrorNote } from '@/components/shell';
import { OPEN, type Detail } from '@/components/campaign/types';
import { api, when } from '@/lib/client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';

type Example = { step: number; message_id: string; found: boolean; subject?: string; to?: { name: string; email: string }; at?: string | null; text?: string };

/**
 * Real emails this campaign sent, read by your sender from your Gmail Sent folder (read-only, plain text).
 * Asked for once, automatically, the first time Details opens after anything has gone out.
 */
export function useExamples(d: Detail) {
  const qc = useQueryClient();
  const job = d.jobs.find((j) => j.kind === 'examples');
  const ask = useMutation({
    mutationFn: () => api(`/api/campaigns/${d.spec.id}/jobs`, { body: { kind: 'examples' } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['campaign', d.spec.id] }),
  });
  const asked = useRef(false);
  useEffect(() => {
    if (!job && d.stats.emailed > 0 && !asked.current) { asked.current = true; ask.mutate(); }
  }, [job, d.stats.emailed, ask]);
  const examples = ((job?.state === 'DONE' ? (job.result as { examples?: Example[] } | null)?.examples : null) ?? []).filter((e) => e.found);
  return { job, examples, ask };
}

/** The sender's error without its plumbing ("safe-email-send sent-examples failed: ..."). */
const reason = (r: unknown) =>
  String((r as { error?: string } | null)?.error ?? '').replace(/^safe-email-send \S+ failed: /, '').replace(/^unknown error$/, '');

export function WentOut({ step, ex }: { step: number; ex: ReturnType<typeof useExamples> }) {
  const { job, examples, ask } = ex;
  const mine = examples.filter((e) => e.step === step);
  const waiting = ask.isPending || (job && OPEN.includes(job.state));
  return (
    <div className="went-out">
      <div className="row spread">
        <h3 style={{ margin: 0 }}>What went out</h3>
        {job && !waiting && <button className="link small" onClick={() => ask.mutate()}>Read again from Gmail</button>}
      </div>
      <ErrorNote error={ask.error} />
      {waiting && <p className="muted small">Your sender is reading a few of these from your Gmail Sent folder...</p>}
      {job?.state === 'FAILED' && (
        <p className="muted small">Couldn&apos;t read these from your Gmail Sent folder
          {reason(job.result) ? `: ${reason(job.result)}` : ''}. Try Read again from Gmail.</p>
      )}
      {job?.state === 'DONE' && !mine.length && <p className="muted small">None of these turned up in your Gmail Sent folder.</p>}
      {mine.length > 0 && (
        <div className="examples">
          {mine.map((e) => (
            <div key={e.message_id} className="mail">
              <div className="mail-head">
                <div className="subject" style={{ margin: 0 }}>{e.subject}</div>
                <div className="muted small">To {e.to?.name || e.to?.email}{e.at ? `, ${when(Date.parse(String(e.at)) / 1000)}` : ''}</div>
              </div>
              <div className="mail-body" style={{ whiteSpace: 'pre-wrap' }}>{e.text}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
