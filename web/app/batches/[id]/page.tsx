'use client';

import { Loader } from '@/components/loader';
import { ErrorNote, Shell, Stat } from '@/components/shell';
import { api } from '@/lib/client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useMemo } from 'react';

type Msg = { to: string; subject: string; text: string; html: string; source_id: string; name?: string; account?: string; variant?: string };
type Batch = { batch_id: string; campaign_id: string; step: number; kind: string; state: string; digest: string; age_hours: number;
  detail: { held?: number; held_by_reason?: Record<string, number>; left_for_next_wave?: number; checks?: string[]; error?: string };
  messages: Msg[] };

const STATUS: Record<string, [string, string]> = {
  APPROVED: ['Approved, waiting for your sender', 'ok'], CLAIMED: ['With your sender', 'ok'], QUEUED: ['Queued: sends weekdays 9 to 5', 'ok'],
  CANCELLED: ['Cancelled', ''], FAILED: ['Failed', 'bad'], SENT: ['Sent', 'ok'],
};

/** Email HTML only ever renders in a sandboxed iframe, as in the original app. */
function Frame({ html }: { html: string }) {
  const doc = '<!DOCTYPE html><meta charset="utf-8"><style>body{font:14px/1.5 -apple-system,Segoe UI,Arial,sans-serif;margin:14px;color:#1b1b18}</style>' + html;
  return <iframe className="frame" sandbox="" referrerPolicy="no-referrer" srcDoc={doc} title="Email preview" />;
}

export default function BatchPage() {
  return <Shell><Review /></Shell>;
}

function Review() {
  const { id } = useParams<{ id: string }>();
  const qc = useQueryClient();
  const { data, error } = useQuery({ queryKey: ['batch', id], queryFn: () => api<Batch>(`/api/batches/${id}`), refetchInterval: 20_000 });
  const act = useMutation({
    mutationFn: (action: 'approve' | 'cancel') => api(`/api/batches/${id}`, { body: { action, digest: data?.digest } }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['batch', id] }); qc.invalidateQueries({ queryKey: ['home'] }); },
  });
  const samples = useMemo(() => {
    const seen = new Map<string, Msg>();
    for (const m of data?.messages ?? []) if (!seen.has(m.subject + '|' + m.html.length)) seen.set(m.subject + '|' + m.html.length, m);
    return [...seen.values()].slice(0, 6);
  }, [data]);
  if (error) return <ErrorNote error={error} />;
  if (!data) return <Loader messages={['Loading the batch', 'Rendering every email']} />;
  const n = data.messages.length;
  const waiting = data.state === 'PREVIEW';
  const stale = data.age_hours >= 20;
  const [label, kind] = STATUS[data.state] ?? [data.state, ''];
  return (
    <>
      <Link href={`/campaigns/${data.campaign_id}?tab=send`} className="small">Back to the campaign</Link>
      <div className="row spread">
        <h1>{data.kind === 'test' ? 'Review the test send' : 'Review before approving'}</h1>
        {!waiting && <span className={`pill ${kind}`}>{label}</span>}
      </div>
      <div className="muted">{data.step === 1 ? 'First email' : `Follow-up ${data.step - 1}`}</div>
      <div className="stats">
        <Stat value={n} label="emails" />
        <Stat value={new Set(data.messages.map((m) => m.account).filter(Boolean)).size} label="accounts" />
        {!!data.detail.left_for_next_wave && <Stat value={data.detail.left_for_next_wave} label="more next wave (daily cap)" />}
        {!!data.detail.held && <Stat value={data.detail.held} label="held back" />}
      </div>
      {data.detail.error && <div className="panel"><span className="pill bad">Failed</span> {data.detail.error}</div>}
      {!!data.detail.held && (
        <table><tbody><tr><th>Held</th><th>People</th></tr>
          {Object.entries(data.detail.held_by_reason ?? {}).map(([r, c]) => <tr key={r}><td>{r}</td><td>{c}</td></tr>)}</tbody></table>
      )}
      <h3 style={{ marginTop: 16 }}>Recipients</h3>
      <div className="code" style={{ maxHeight: 120 }}>{data.messages.map((m) => m.to).join(', ')}</div>
      <h3 style={{ marginTop: 16 }}>Exact emails ({samples.length} distinct shown)</h3>
      {samples.map((m) => (
        <div key={m.to} className="panel">
          <div className="small muted">To {m.to}</div>
          <div className="subject">{m.subject}</div>
          <Frame html={m.html} />
        </div>
      ))}
      <p className="small muted">Your Gmail signature is added when it sends. Digest {data.digest.slice(0, 16)}...</p>
      <ErrorNote error={act.error} />
      {waiting && (stale ? (
        <div className="panel"><span className="pill warn">Over 20 hours old</span> Build a fresh batch so the checks are current.</div>
      ) : (
        <div className="row">
          <button className="go" disabled={act.isPending}
            onClick={() => { if (confirm(`Approve ${n} email(s) exactly as shown?`)) act.mutate('approve'); }}>Approve {n} email(s)</button>
          <button className="danger" disabled={act.isPending} onClick={() => act.mutate('cancel')}>Cancel batch</button>
        </div>
      ))}
    </>
  );
}
