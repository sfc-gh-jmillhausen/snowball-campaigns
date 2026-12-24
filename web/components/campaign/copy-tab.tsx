'use client';

import { ErrorNote } from '@/components/shell';
import { Batches, stepName } from '@/components/campaign/batches';
import type { Detail } from '@/components/campaign/types';
import { useExamples, WentOut } from '@/components/campaign/went-out';
import { typeDef } from '@/lib/campaign-types';
import { api, changePrompt, when } from '@/lib/client';
import { copyText } from '@/lib/clipboard';
import { DEFAULT_ADDRESS } from '@/lib/limits';
import { render } from '@/lib/render';
import { VARIANT_LABELS, type Spec } from '@/lib/spec';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type React from 'react';
import { useState } from 'react';

/**
 * Who gets what and why. Read-only: campaigns are written and changed in Cortex Code
 * (`snowball-campaigns publish`). The app shows each step, each version, who it's for and the exact
 * email, and lets you cancel groups that haven't gone out. Sending and approving happen in Cortex Code.
 */
export function CopyTab({ d }: { d: Detail }) {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: ['campaign', d.spec.id] });
  const cancel = useMutation({ mutationFn: (id: string) => api(`/api/batches/${id}`, { body: { action: 'cancel' } }), onSuccess: refresh });
  const [copied, setCopied] = useState(false);
  const spec = d.spec;
  const keys = Object.keys(spec.variants ?? {});
  const batches = d.batches.filter((b) => b.kind === 'campaign');
  const ex = useExamples(d);

  return (
    <>
      <div className="panel">
        <div className="row spread panel-head">
          <h3>Change this campaign with Cortex Code</h3>
          <button onClick={async () => setCopied(await copyText(changePrompt(spec.name, spec.id)))}>{copied ? 'Copied' : 'Copy prompt for Cortex Code'}</button>
        </div>
        <p className="muted small" style={{ margin: 0 }}>Cortex Code writes and edits the emails, and shows you every email before anything sends. If you change a follow-up you already approved, it waits for your yes in Cortex Code.</p>
      </div>
      <ErrorNote error={cancel.error} />

      <Brief spec={spec} />

      {!keys.length && <div className="empty">No emails yet. Use the prompt above to write them with Cortex Code.</div>}
      {keys.length > 0 && (
        <Step title="First email" note={sentNote(d, 1)}>
          {1 > d.locked_steps && keys.map((k) => (
            <Version key={k} d={d} step={1} k={k}
              who={versionLabel(d, k)} count={d.audience?.summary.by_variant?.[k]} why={spec.variants[k].why} />
          ))}
          {(d.stats.by_step['1']?.sent ?? 0) > 0 && <WentOut step={1} ex={ex} />}
        </Step>
      )}

      {keys.length > 0 && spec.followups.map((f, i) => {
        const n = i + 2;
        const gap = Math.max(f.after_business_days, d.limits.followup_gap_business_days);
        const own = Object.keys(f.variants ?? {});
        // One follow-up text for everyone is the usual case; per-version copy shows per version.
        const shown = own.length === 1 && own[0] === 'default' ? [keys[0]] : keys;
        const approval = d.followup_approval[String(n)];
        const sent = d.stats.by_step[String(n)]?.sent ?? 0;
        return (
          <Step key={n} title={stepName(n)} note={`${gap} business days after the previous email, in the same thread, only to people who haven't replied, bounced or unsubscribed.`}
            status={sent > 0 ? <span className="pill ok">{sent} sent</span>
              : approval === 'approved' ? <span className="pill ok">Scheduled</span>
              : approval === 'changed' ? <span className="pill warn">Edited, needs your yes in Cortex Code</span>
              : n <= d.locked_steps ? <span className="pill">Sent before import</span> : null}>
            {n > d.locked_steps && shown.map((k) => (
              <Version key={k} d={d} step={n} k={k}
                who={shown.length === 1 ? 'Everyone from the first email who hasn’t replied' : VARIANT_LABELS[k] ?? k} />
            ))}
            {sent > 0 && <WentOut step={n} ex={ex} />}
          </Step>
        );
      })}

      {batches.length > 0 && (
        <>
          <h2>Sent and sending</h2>
          <Batches batches={batches} onCancel={(id) => { if (confirm('Cancel the emails in this group that haven’t gone out yet?')) cancel.mutate(id); }} />
        </>
      )}
    </>
  );
}

function sentNote(d: Detail, step: number): string {
  const st = d.stats.by_step[String(step)];
  if (st?.sent) return `${st.sent} sent${st.last_at ? `, last on ${when(st.last_at)}` : ''}.`;
  return 'Not sent yet. Cortex Code shows you the exact emails before anything goes out.';
}

function versionLabel(d: Detail, key: string): string {
  const accounts = Object.entries(d.spec.account_variants ?? {})
    .filter(([, roles]) => Object.values(roles).includes(key))
    .map(([id]) => d.audience?.summary.by_account?.[id] ?? id);
  return accounts.length ? `${accounts.join(', ')} - technical team` : VARIANT_LABELS[key] ?? key;
}

function Step({ title, note, status, children }: { title: string; note: string; status?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="email-step">
      <div className="row spread"><h2>{title}</h2><div className="row tight">{status}</div></div>
      <p className="muted small">{note}</p>
      {children}
    </section>
  );
}

/** One version: who it's for, how many, why, and the pattern email for a sample person. */
function Version({ d, step, k, who, count, why }: { d: Detail; step: number; k: string; who: string; count?: number; why?: string }) {
  const matched = Object.entries(d.spec.account_variants ?? {}).filter(([, roles]) => Object.values(roles).includes(k));
  const accountId = matched.length === 1 ? matched[0][0] : null;
  const account = accountId ? (d.audience?.summary.by_account?.[accountId] ?? accountId) : 'Example Co';
  let r: { subject: string; html: string } | null = null;
  try { r = render(d.spec, step, k, 'Alex', { first_name: d.signer, footer_address: DEFAULT_ADDRESS }, { account }); } catch { r = null; }
  const issues = (d.lint[`${step}:${k}`] ?? []).filter(([level]) => level === 'error');
  const accountNames = matched.map(([id]) => d.audience?.summary.by_account?.[id] ?? id);
  return (
    <div className="card email-version">
      <div className="email-who">
        <b>{who}</b>
        {count !== undefined && <span className="pill info">{count} {count === 1 ? 'person' : 'people'}</span>}
        {why && <div className="muted small">{why}</div>}
        {accountNames.length > 0 && <div className="muted small">For selected accounts: {accountNames.join(', ')}</div>}
        {issues.length > 0 && <ul className="lint">{issues.map(([, m], i) => <li key={i} className="error">{m}</li>)}</ul>}
      </div>
      {r ? (
        <div className="mail">
          <div className="mail-head"><div className="subject" style={{ margin: 0 }}>{r.subject}</div><div className="muted small">To Alex at {account}</div></div>
          {/* Rendered by lib/render.ts, which escapes every value. */}
          <div className="mail-body" dangerouslySetInnerHTML={{ __html: r.html }} />
        </div>
      ) : <div className="muted small">This version isn&apos;t finished yet.</div>}
    </div>
  );
}

function Brief({ spec }: { spec: Spec }) {
  const t = typeDef(spec.type);
  const ev = spec.event;
  const rows: [string, React.ReactNode][] = [
    ['Type', t ? <>{t.label} <span className="muted small">{t.definition}</span></> : 'Campaign'],
    ['What and why now', spec.theme || <span className="muted">Not set</span>],
    ['The ask', spec.cta || <span className="muted">Not set</span>],
  ];
  if (ev && (ev.name || ev.date)) rows.push(['Event', [ev.name, ev.date, [ev.time, ev.timezone].filter(Boolean).join(' '), ev.where].filter(Boolean).join(', ')]);
  if (ev?.url) rows.push(['Registration', <a key="reg" href={ev.url} target="_blank" rel="noreferrer">{ev.url}</a>]);
  if (spec.send_on) rows.push(['First email', `From ${new Date(`${spec.send_on}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}`]);
  if (spec.audience?.exclude_accounts?.length) rows.push(['Left out', spec.audience.exclude_accounts.join(', ')]);
  if (spec.links?.length) rows.push([
    spec.type === 'update' && spec.email_links === false ? 'Source (not in email)' : 'Links',
    <ul key="links" className="tight-list">{spec.links.map((l) => <li key={l.url}><a href={l.url} target="_blank" rel="noreferrer">{l.label}</a></li>)}</ul>,
  ]);
  return (
    <table className="brief"><tbody>{rows.map(([label, value]) => <tr key={label}><th>{label}</th><td>{value}</td></tr>)}</tbody></table>
  );
}
