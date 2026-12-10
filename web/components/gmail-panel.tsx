'use client';

import type { Job } from '@/lib/db';
import { ago, api, type Heartbeat } from '@/lib/client';
import { copyText } from '@/lib/clipboard';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

type Gmail = { address?: string; sending_ok?: boolean; reading_ok?: boolean; login_ok?: boolean; checked_at?: number;
  last_read?: number | null; error?: string | null };
type Signature = { html: string; text: string; imported_at: string } | null;

const since = (epoch?: number | null) => (epoch ? ago(Math.max(0, Date.now() / 1000 - epoch)) : 'not yet');

/** Signature HTML renders only in a sandboxed iframe (no scripts, no network beyond its https images). */
export function SignatureFrame({ html }: { html: string }) {
  const doc = '<!DOCTYPE html><meta charset="utf-8"><style>body{font:14px/1.5 -apple-system,Segoe UI,Arial,sans-serif;margin:10px;color:#1b1b18}</style>' + html;
  return <iframe className="frame sig-frame" sandbox="" referrerPolicy="no-referrer" srcDoc={doc} title="Your email signature" />;
}

/**
 * Gmail, as your sender sees it: whether sending and reading replies work, and the signature on
 * every email. The sender checks both on this person's Mac; nothing here changes Gmail.
 */
export function GmailPanel({ email, signature }: { email: string; signature: Signature }) {
  const qc = useQueryClient();
  const live = useQuery({
    queryKey: ['sender'],
    queryFn: () => api<{ sender: Heartbeat; signature_job: Job | null }>('/api/sender'),
    refetchInterval: (q) => (['PENDING', 'CLAIMED'].includes(q.state.data?.signature_job?.state ?? '') ? 5_000 : 60_000),
  });
  const refresh = useMutation({
    mutationFn: () => api('/api/sender', { body: { action: 'signature' } }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['sender'] }); qc.invalidateQueries({ queryKey: ['me-full'] }); },
  });
  const [copied, setCopied] = useState(false);
  const g = ((live.data?.sender?.status as { gmail?: Gmail } | undefined)?.gmail ?? null) as Gmail | null;
  const job = live.data?.signature_job;
  const busy = refresh.isPending || ['PENDING', 'CLAIMED'].includes(job?.state ?? '');
  const note = job?.state === 'DONE' ? (job.result as { note?: string } | null)?.note : job?.state === 'FAILED' ? (job.result as { error?: string } | null)?.error : null;
  const problem = g && (!g.sending_ok || !g.reading_ok) ? (g.error || 'Reading replies stopped working') : null;
  const fix = `Use the snowball-campaigns-setup skill to fix my Snowball sender's Gmail connection on this Mac. The app says: ${problem ?? ''}`;

  return (
    <div className="panel">
      <h3>Gmail</h3>
      <table className="brief"><tbody>
        <tr><th>Address</th><td>{g?.address ?? email}</td></tr>
        <tr><th>Sending</th><td>{!g ? <span className="muted">Checked when your sender next starts</span>
          : g.sending_ok ? <><span className="pill ok">Works</span> <span className="muted small">checked {since(g.checked_at)}</span></>
          : <span className="pill bad">Not working</span>}</td></tr>
        <tr><th>Reading replies</th><td>{!g ? <span className="muted">Checked when your sender next starts</span>
          : g.reading_ok ? <><span className="pill ok">Works</span> <span className="muted small">last read {since(g.last_read)}</span></>
          : <span className="pill bad">Not working</span>}</td></tr>
      </tbody></table>
      {problem && (
        <div className="row" style={{ marginTop: 10 }}>
          <span>{problem}.</span>
          <button onClick={async () => setCopied(await copyText(fix))}>{copied ? 'Copied' : 'Fix with Cortex Code'}</button>
        </div>
      )}
      <div className="row spread panel-head" style={{ marginTop: 16 }}>
        <h3>Signature</h3>
        <button onClick={() => refresh.mutate()} disabled={busy}>{busy ? 'Reading your Sent mail...' : 'Refresh from Gmail'}</button>
      </div>
      {signature ? (
        <>
          <SignatureFrame html={signature.html} />
          <p className="muted small panel-foot">Copied from your Gmail Sent mail{signature.imported_at ? ` on ${new Date(signature.imported_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}` : ''}. It&apos;s added to every email. To change it, edit it in Gmail, send any email, then refresh here.</p>
        </>
      ) : (
        <p className="muted small" style={{ margin: 0 }}>Your sender copies your signature from your Gmail Sent mail after setup.</p>
      )}
      {note && <p className="muted small">{note}</p>}
    </div>
  );
}
