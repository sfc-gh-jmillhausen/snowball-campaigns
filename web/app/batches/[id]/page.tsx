'use client';

import { Loader } from '@/components/loader';
import { ErrorNote, Shell, Stat } from '@/components/shell';
import type { Detail } from '@/components/campaign/types';
import { api } from '@/lib/client';
import { render } from '@/lib/render';
import { followupSteps } from '@/lib/series';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useMemo } from 'react';

type Msg = { to: string; subject: string; text: string; html: string; source_id: string; name?: string; account?: string; variant?: string };
type Batch = { batch_id: string; campaign_id: string; step: number; kind: string; state: string; digest: string; age_hours: number;
  detail: { held?: number; held_by_reason?: Record<string, number>; left_for_next_wave?: number; checks?: string[]; error?: string; approved_in?: string };
  messages: Msg[] };

const STATUS: Record<string, [string, string]> = {
  PREVIEW: ['Not approved', 'warn'],
  APPROVED: ['Approved, waiting for your sender', 'ok'], CLAIMED: ['With your sender', 'ok'], QUEUED: ['Queued: sends weekdays 9 to 5', 'ok'],
  CANCELLED: ['Cancelled', ''], FAILED: ['Failed', 'bad'], SENT: ['Sent', 'ok'],
};
const CANCELLABLE = ['PREVIEW', 'APPROVED', 'CLAIMED', 'QUEUED'];

/** Email HTML only ever renders in a sandboxed iframe, as in the original app. */
function Frame({ html, signature }: { html: string; signature?: string | null }) {
  if (signature) html += '<div style="margin-top:12px">' + signature + '</div>';
  const doc = '<!DOCTYPE html><meta charset="utf-8"><style>body{font:14px/1.5 -apple-system,Segoe UI,Arial,sans-serif;margin:14px;color:#1b1b18}</style>' + html;
  return <iframe className="frame" sandbox="" referrerPolicy="no-referrer" srcDoc={doc} title="Email preview" />;
}

export default function BatchPage() {
  return <Shell><Sending /></Shell>;
}

/** One group of emails: who, the exact emails and the follow-ups that come after. Read-only: sends are
 *  approved in Cortex Code. The only action here is Cancel batch, for whatever hasn't gone out. */
function Sending() {
  const { id } = useParams<{ id: string }>();
  const qc = useQueryClient();
  const { data, error } = useQuery({ queryKey: ['batch', id], queryFn: () => api<Batch>(`/api/batches/${id}`), refetchInterval: 20_000 });
  const me = useQuery({ queryKey: ['me-full'], queryFn: () => api<{ profile: { signature: { html: string } | null } | null }>('/api/me') });
  const signature = me.data?.profile?.signature?.html ?? null;
  const campaign = useQuery({
    queryKey: ['campaign', data?.campaign_id], enabled: !!data?.campaign_id && data.kind === 'campaign',
    queryFn: () => api<Detail>(`/api/campaigns/${data!.campaign_id}`),
  });
  const act = useMutation({
    mutationFn: () => api(`/api/batches/${id}`, { body: { action: 'cancel' } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['batch', id] }); qc.invalidateQueries({ queryKey: ['home'] });
      qc.invalidateQueries({ queryKey: ['campaign', data?.campaign_id] });
    },
  });
  const samples = useMemo(() => {
    const seen = new Map<string, Msg>();
    for (const m of data?.messages ?? []) if (!seen.has(m.subject + '|' + m.html.length)) seen.set(m.subject + '|' + m.html.length, m);
    return [...seen.values()].slice(0, 6);
  }, [data]);
  // Follow-ups this approval schedules: the same copy the sender will send, shown for one recipient.
  const later = useMemo(() => {
    const c = campaign.data;
    const first = data?.messages[0];
    if (!c || !data || !first) return [];
    const key = first.variant && c.spec.variants[first.variant] ? first.variant : Object.keys(c.spec.variants)[0];
    return followupSteps(c.spec).filter((n) => n > data.step).flatMap((n) => {
      try {
        const r = render(c.spec, n, key, (first.name || 'Alex').split(' ')[0], { first_name: c.signer, footer_address: '' }, { account: first.account || null });
        return [{ step: n, days: Math.max(c.spec.followups[n - 2]?.after_business_days ?? 0, c.limits.followup_gap_business_days), ...r }];
      } catch { return []; }
    });
  }, [campaign.data, data]);
  if (error) return <ErrorNote error={error} />;
  if (!data) return <Loader messages={['Loading the batch', 'Rendering every email']} />;
  const n = data.messages.length;
  const [label, kind] = STATUS[data.state] ?? [data.state, ''];
  return (
    <>
      <Link href={`/campaigns/${data.campaign_id}`} className="small">Back to the campaign</Link>
      <div className="row spread">
        <h1>{data.kind === 'test' ? 'Test send' : `${n} ${n === 1 ? 'email' : 'emails'}`}</h1>
        <span className={`pill ${kind}`}>{label}</span>
      </div>
      <div className="muted">{data.step === 1 ? 'First email' : `Follow-up ${data.step - 1}`}
        {data.detail.approved_in ? `, approved in ${data.detail.approved_in}` : ''}</div>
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
          <Frame html={m.html} signature={signature} />
        </div>
      ))}
      {data.state === 'PREVIEW' && (
        <div className="panel"><span className="pill warn">Not approved</span> Sends are approved in Cortex Code now. To send this campaign, ask Cortex Code to send it; it prepares a fresh preview.</div>
      )}
      {later.length > 0 && (
        <>
          <h3 style={{ marginTop: 16 }}>Follow-ups that send on their own</h3>
          <p className="muted small">In the same thread, each only to people from this group who haven&apos;t replied, bounced or unsubscribed by then. You can stop them any time from the campaign page.</p>
          {later.map((f) => (
            <div key={f.step} className="panel">
              <div className="small muted">Follow-up {f.step - 1}, {f.days} business days after the previous email</div>
              <div className="subject">{f.subject}</div>
              <Frame html={f.html} signature={signature} />
            </div>
          ))}
        </>
      )}
      <p className="small muted">{signature ? 'Shown with your Gmail signature, as it will be sent.' : 'Your Gmail signature is added when it sends.'}</p>
      <ErrorNote error={act.error} />
      {CANCELLABLE.includes(data.state) && (
        <div className="row">
          <button className="danger" disabled={act.isPending}
            onClick={() => { if (confirm('Cancel the emails in this group that haven’t gone out yet?')) act.mutate(); }}>Cancel batch</button>
        </div>
      )}
    </>
  );
}
