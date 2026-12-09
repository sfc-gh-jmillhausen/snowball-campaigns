'use client';

import { ErrorNote } from '@/components/shell';
import { OPEN, type Batch, type Detail } from '@/components/campaign/types';
import { api } from '@/lib/client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';

const STATE: Record<string, [string, string]> = {
  PREVIEW: ['Waiting for you', 'warn'], APPROVED: ['Approved', 'ok'], CLAIMED: ['Handing to sender', 'ok'],
  QUEUED: ['Sending', 'ok'], SENT: ['Sent', 'info'], FAILED: ['Failed', 'bad'], CANCELLED: ['Cancelled', ''],
};
const TEST_NAME: Record<string, string> = { mail_tester: 'mail-tester', glockapps: 'GlockApps' };

export function SendTab({ d }: { d: Detail }) {
  const qc = useQueryClient();
  const steps = Array.from({ length: 1 + d.spec.followups.length }, (_, i) => i + 1);
  const ask = useMutation({
    mutationFn: (b: { kind: string; step: number; variant?: string; test?: string }) => api(`/api/campaigns/${d.spec.id}/jobs`, { body: b }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['campaign', d.spec.id] }),
  });
  const cancel = useMutation({
    mutationFn: (id: string) => api(`/api/batches/${id}`, { body: { action: 'cancel' } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['campaign', d.spec.id] }),
  });
  const keys = Object.keys(d.spec.variants);
  const optional = d.required_tests.filter((t) => t !== 'lint');
  const batches = d.batches.filter((b) => b.kind === 'campaign');

  return (
    <>
      <ErrorNote error={ask.error ?? cancel.error} />
      {d.problems.length > 0 && (
        <div className="panel"><span className="pill bad">Blocked</span><ul>{d.problems.map((p) => <li key={p}>{p}</li>)}</ul></div>
      )}
      <div className="steps">
        {steps.map((step) => {
          const st = d.stats.by_step[String(step)] ?? { sent: 0, queued: 0 };
          const title = step === 1 ? 'First email' : `Follow-up ${step - 1}`;
          if (step <= d.locked_steps) return (
            <div key={step} className="step">
              <h3>{title} <span className={`pill ${st.sent ? 'ok' : ''}`}>{st.sent} sent</span></h3>
              <div className="small muted">Sent before import</div>
            </div>
          );
          const preview = batches.find((b) => b.step === step && b.state === 'PREVIEW');
          const building = d.jobs.find((j) => j.kind === 'batch' && Number(j.payload.step) === step && OPEN.includes(j.state));
          const last = d.jobs.find((j) => j.kind === 'batch' && Number(j.payload.step) === step);
          const lintOk = keys.every((k) => !(d.lint[`${step}:${k}`] ?? []).some(([l]) => l === 'error'));
          const held = Object.entries((last?.result as { held_by_reason?: Record<string, number> })?.held_by_reason ?? {});
          return (
            <div key={step} className="step">
              <h3>{title} <span className={`pill ${st.sent ? 'ok' : ''}`}>{st.sent} sent</span></h3>
              {st.queued > 0 && <div className="small">{st.queued} queued</div>}
              <div style={{ marginTop: 8 }}>
                {preview ? (
                  <Link className="btn go" href={`/batches/${preview.batch_id}`}>Review and approve {preview.messages}</Link>
                ) : (
                  <button className="primary" onClick={() => ask.mutate({ kind: 'batch', step })}
                    disabled={!!building || !lintOk || d.problems.length > 0 || !d.audience}>
                    {building ? 'Your sender is preparing it...' : `Build ${step === 1 ? 'first email' : 'follow-up ' + (step - 1)} batch`}
                  </button>
                )}
              </div>
              {!d.audience && <div className="small muted" style={{ marginTop: 6 }}>Load the audience first.</div>}
              {!lintOk && <div className="small muted" style={{ marginTop: 6 }}>Fix the lint errors on the Emails tab first.</div>}
              {last?.state === 'DONE' && !preview && (last.result as { ready?: number })?.ready === 0 && (
                <div className="panel">Nobody ready for this step right now.</div>
              )}
              {last?.state === 'FAILED' && <div className="panel"><span className="pill bad">Failed</span> {String((last.result as { error?: string })?.error ?? '')}</div>}
              {held.length > 0 && (
                <table><tbody><tr><th>Held</th><th>People</th></tr>{held.map(([r, n]) => <tr key={r}><td>{r}</td><td>{n}</td></tr>)}</tbody></table>
              )}
            </div>
          );
        })}
      </div>

      <h2>Tests</h2>
      <p className="muted">
        {optional.length
          ? `Every version needs lint + ${optional.map((t) => TEST_NAME[t] ?? t).join(' + ')} before it sends.`
          : 'Lint is required. mail-tester and GlockApps are optional spot checks.'}{' '}
        Results are tied to the exact copy; editing resets them.
      </p>
      <table>
        <tbody>
          <tr><th>Step / version</th><th>Lint</th><th>mail-tester</th><th>GlockApps</th></tr>
          {steps.filter((s) => s > d.locked_steps).flatMap((step) => keys.map((k) => {
            const hash = d.hashes[`${step}:${k}`];
            const results = d.tests.filter((t) => t.step === step && t.copy_hash === hash);
            const mt = results.find((t) => t.test === 'mail_tester')?.result as { score?: number } | undefined;
            const gl = results.find((t) => t.test === 'glockapps')?.result as { inbox_rate?: number } | undefined;
            const errs = (d.lint[`${step}:${k}`] ?? []).filter(([l]) => l === 'error').length;
            return (
              <tr key={`${step}:${k}`}>
                <td>{step === 1 ? 'First email' : `Follow-up ${step - 1}`} / {k}</td>
                <td>{errs ? <span className="pill bad">errors</span> : <span className="pill ok">clean</span>}</td>
                <td><TestCell d={d} step={step} k={k} test="mail_tester" value={mt?.score} ok={(mt?.score ?? 0) >= 8} shown={mt?.score !== undefined ? `${mt.score}/10` : ''} ask={ask.mutate} /></td>
                <td><TestCell d={d} step={step} k={k} test="glockapps" value={gl?.inbox_rate} ok={(gl?.inbox_rate ?? 0) >= 0.7} shown={gl?.inbox_rate !== undefined ? `${Math.round(gl.inbox_rate * 100)}% inbox` : ''} ask={ask.mutate} /></td>
              </tr>
            );
          }))}
        </tbody>
      </table>

      <h2>Recent batches</h2>
      {batches.length ? <Batches batches={batches} onCancel={(id) => cancel.mutate(id)} /> : <p className="muted">None yet.</p>}
    </>
  );
}

function TestCell({ d, step, k, test, value, ok, shown, ask }: { d: Detail; step: number; k: string; test: string; value: number | undefined;
  ok: boolean; shown: string; ask: (b: { kind: string; step: number; variant?: string; test?: string }) => void }) {
  const job = d.jobs.find((j) => (j.kind === 'test' || j.kind === 'test_result') && j.payload.test === test && j.payload.variant === k && Number(j.payload.step) === step);
  const open = !!job && OPEN.includes(job.state);
  const waiting = job?.kind === 'test' && job.state === 'DONE' && !(job.result as { ready?: boolean })?.ready;
  return (
    <div className="row">
      {value === undefined ? <span className="pill">not run</span> : <span className={`pill ${ok ? 'ok' : 'bad'}`}>{shown}</span>}
      {open ? <span className="muted small">running...</span> : (
        <button onClick={() => ask({ kind: 'test', step, variant: k, test })}>{value === undefined ? 'Run' : 'Rerun'}</button>
      )}
      {waiting && <button onClick={() => ask({ kind: 'test_result', step, variant: k, test })}>Check result</button>}
    </div>
  );
}

function Batches({ batches, onCancel }: { batches: Batch[]; onCancel: (id: string) => void }) {
  return (
    <table>
      <tbody>
        <tr><th>Step</th><th>Status</th><th>Messages</th><th>Updated</th><th></th></tr>
        {batches.slice(0, 20).map((b) => {
          const [label, kind] = STATE[b.state] ?? [b.state, ''];
          return (
            <tr key={b.batch_id}>
              <td>{b.step === 1 ? 'First email' : `Follow-up ${b.step - 1}`}</td>
              <td><span className={`pill ${kind}`}>{label}</span>{typeof b.detail?.error === 'string' && <div className="small" style={{ color: 'var(--bad)' }}>{b.detail.error}</div>}</td>
              <td>{b.messages}</td>
              <td>{new Date(b.updated_at).toISOString().replace('T', ' ').slice(0, 16)}</td>
              <td>
                <div className="row tight">
                  <Link href={`/batches/${b.batch_id}`}>Open</Link>
                  {['PREVIEW', 'APPROVED', 'CLAIMED', 'QUEUED'].includes(b.state) && <button className="danger" onClick={() => onCancel(b.batch_id)}>Cancel</button>}
                </div>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
