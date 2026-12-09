'use client';

import { ErrorNote } from '@/components/shell';
import type { Detail } from '@/components/campaign/types';
import { api } from '@/lib/client';
import { checkMessage } from '@/lib/lint';
import { render } from '@/lib/render';
import { lockedSteps, VARIANT_KEYS, VARIANT_LABELS, type Spec } from '@/lib/spec';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';

const toText = (ps?: string[]) => (ps ?? []).join('\n\n');
const toParas = (t: string) => t.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
const linesToLinks = (t: string) => t.split('\n').map((l) => l.split('|').map((x) => x.trim())).filter((x) => x[0] && x[1]).map(([label, url]) => ({ label, url }));

export function CopyTab({ d }: { d: Detail }) {
  const qc = useQueryClient();
  const [spec, setSpec] = useState<Spec>(d.spec);
  const [dirty, setDirty] = useState(false);
  const [addKey, setAddKey] = useState('');
  useEffect(() => { if (!dirty) setSpec(d.spec); }, [d.spec, dirty]);

  const edit = (fn: (s: Spec) => Spec) => { setSpec((s) => fn(structuredClone(s))); setDirty(true); };
  const save = useMutation({
    mutationFn: () => api<{ spec: Spec }>(`/api/campaigns/${spec.id}`, { method: 'PUT', body: { spec } }),
    onSuccess: () => { setDirty(false); qc.invalidateQueries({ queryKey: ['campaign', spec.id] }); },
  });
  const locked = lockedSteps(spec);
  const keys = Object.keys(spec.variants);
  const signer = d.signer;
  const left = VARIANT_KEYS.filter((k) => !keys.includes(k));

  return (
    <>
      <div className="row spread">
        <div className="row">
          <button className="primary" onClick={() => save.mutate()} disabled={!dirty || save.isPending}>{save.isPending ? 'Working...' : 'Save emails'}</button>
          {left.length > 0 && (
            <>
              <select aria-label="Version to add" value={addKey || left[0]} onChange={(e) => setAddKey(e.target.value)}>
                {left.map((k) => <option key={k} value={k}>{k}</option>)}
              </select>
              <button onClick={() => { const k = addKey || left[0]; edit((s) => { s.variants[k] = { subject: '', paragraphs: [] }; return s; }); setAddKey(''); }}>Add version</button>
            </>
          )}
        </div>
      </div>
      <p className="muted small">The greeting, your sign-off, campaign links and the unsubscribe footer are added for you.</p>
      <ErrorNote error={save.error} />

      <h2>Campaign</h2>
      <Brief spec={spec} edit={edit} />

      {d.problems.length > 0 && !dirty && (
        <div className="panel"><h3>Still to do</h3><ul className="tight-list">{d.problems.map((p) => <li key={p}>{p}</li>)}</ul></div>
      )}

      <h2>First email</h2>
      {!keys.length && <div className="empty">No versions yet. Add one above.</div>}
      {keys.map((k) => {
        const v = spec.variants[k];
        const off = locked >= 1 || !!v.locked;
        return (
          <div key={k} className="card" style={{ marginBottom: 14 }}>
            <div className="row spread">
              <h3>{VARIANT_LABELS[k] ?? k.replace('_', ' ')} {d.audience?.summary.by_variant?.[k] ? <span className="pill info">{d.audience.summary.by_variant[k]} people</span> : null}</h3>
              {off ? <span className="pill ok">Sent before import</span> : (
                <button className="danger" onClick={() => { if (confirm(`Remove version ${k}?`)) edit((s) => { delete s.variants[k]; return s; }); }}>Remove</button>
              )}
            </div>
            <Version spec={spec} k={k} step={1} signer={signer} disabled={off}
              value={{ subject: v.subject ?? '', body: toText(v.paragraphs) }}
              onChange={(nv) => edit((s) => { s.variants[k] = { ...s.variants[k], subject: nv.subject, paragraphs: toParas(nv.body) }; return s; })} />
          </div>
        );
      })}

      <h2>Follow-ups</h2>
      <p className="muted small">Same thread, Re: subject; only to people with no reply. Up to {d.limits.max_followups}, at least {d.limits.followup_gap_business_days} business days apart.</p>
      {spec.followups.map((f, i) => {
        const n = i + 2;
        const fk = Object.keys(f.variants)[0] ?? 'default';
        const off = n <= locked || !!f.locked;
        return (
          <div key={i} className="card" style={{ marginBottom: 14 }}>
            <div className="row spread">
              <h3>Follow-up {i + 1}</h3>
              {off ? <span className="pill ok">Sent before import</span> : (
                <button className="danger" onClick={() => edit((s) => { s.followups.splice(i, 1); return s; })}>Remove</button>
              )}
            </div>
            {!off && (
              <>
                <label>Business days after the previous email</label>
                <input type="number" style={{ width: 80 }} min={d.limits.followup_gap_business_days} max={20} value={f.after_business_days}
                  onChange={(e) => edit((s) => { s.followups[i].after_business_days = Number(e.target.value); return s; })} />
              </>
            )}
            <Version spec={spec} k={keys[0]} step={n} signer={signer} disabled={off} noSubject
              value={{ subject: '', body: toText(f.variants[fk]?.paragraphs) }}
              onChange={(nv) => edit((s) => { s.followups[i].variants = { ...s.followups[i].variants, [fk]: { paragraphs: toParas(nv.body) } }; return s; })} />
          </div>
        );
      })}
      <div className="row">
        <button disabled={spec.followups.length >= d.limits.max_followups}
          onClick={() => edit((s) => { s.followups.push({ after_business_days: Math.max(3, d.limits.followup_gap_business_days), variants: { default: { paragraphs: [] } } }); return s; })}>
          {spec.followups.length >= d.limits.max_followups ? `Max ${d.limits.max_followups} follow-ups` : 'Add follow-up'}
        </button>
      </div>

      <h2>Limits on your account</h2>
      <div className="muted">
        One campaign per person per {d.limits.campaign_gap_days} days. Up to {d.limits.max_followups} follow-ups, {d.limits.followup_gap_business_days}+ business days apart.
        {' '}{d.limits.daily_cap} emails a day, weekdays 9 to 5. Tests: {d.required_tests.join(', ')}.
      </div>

      {dirty && (
        <div className="savebar">
          <span className="muted small">Unsaved changes</span>
          <button onClick={() => { setSpec(d.spec); setDirty(false); }}>Discard</button>
          <button className="primary" onClick={() => save.mutate()} disabled={save.isPending}>{save.isPending ? 'Working...' : 'Save'}</button>
        </div>
      )}
      <div style={{ height: 60 }} />
    </>
  );
}

function Brief({ spec, edit }: { spec: Spec; edit: (fn: (s: Spec) => Spec) => void }) {
  const ev = spec.event ?? { name: '', date: '', url: '' };
  const [links, setLinks] = useState((spec.links ?? []).map((l) => `${l.label} | ${l.url}`).join('\n'));
  return (
    <div className="panel">
      <label>Theme</label>
      <textarea value={spec.theme ?? ''} placeholder="What this is and why now (one or two lines)"
        onChange={(e) => edit((s) => ({ ...s, theme: e.target.value }))} />
      <label>Call to action</label>
      <div className="row"><input className="grow" value={spec.cta ?? ''} placeholder="Register / reply / grab 15 minutes"
        onChange={(e) => edit((s) => ({ ...s, cta: e.target.value }))} /></div>
      <label>Links (max 3 in an email, public https pages)</label>
      <textarea value={links} placeholder="One per line: Label | https://..."
        onChange={(e) => { setLinks(e.target.value); edit((s) => ({ ...s, links: linesToLinks(e.target.value) })); }} />
      {spec.type === 'event' && (
        <>
          <label>Event</label>
          <div className="row">
            <input className="grow" value={ev.name} placeholder="Event name" onChange={(e) => edit((s) => ({ ...s, event: { ...ev, name: e.target.value } }))} />
            <input type="date" value={ev.date} onChange={(e) => edit((s) => ({ ...s, event: { ...ev, date: e.target.value } }))} />
            <input className="grow" value={ev.url} placeholder="https://..." onChange={(e) => edit((s) => ({ ...s, event: { ...ev, url: e.target.value } }))} />
          </div>
        </>
      )}
    </div>
  );
}

function Version({ spec, k, step, signer, value, onChange, disabled, noSubject }: {
  spec: Spec; k: string; step: number; signer: string; value: { subject: string; body: string };
  onChange: (v: { subject: string; body: string }) => void; disabled?: boolean; noSubject?: boolean;
}) {
  const [ask, setAsk] = useState('');
  const draft = useMutation({
    mutationFn: () => api<{ draft: { subject: string; paragraphs: string[] } }>(`/api/campaigns/${spec.id}/draft`, {
      body: { key: k, step, ask, current: value.body.trim() ? { subject: value.subject, paragraphs: toParas(value.body) } : undefined },
    }),
    onSuccess: (r) => onChange({ subject: noSubject ? value.subject : r.draft.subject || value.subject, body: r.draft.paragraphs.join('\n\n') }),
  });
  const preview = useMemo(() => {
    if (!k || !spec.variants[k]) return null;
    try {
      const r = render(spec, step, k, 'Alex', { first_name: signer, footer_address: 'Snowflake Inc., 135 Constitution Drive, Menlo Park, CA 94025' }, { account: 'Example Co' });
      return { ...r, lint: checkMessage(r.subject, r.text, r.html) };
    } catch { return null; }
  }, [spec, k, step, signer]);

  if (disabled) return <p className="muted small">{value.body.replace(/\n+/g, ' ')}</p>;
  return (
    <div className="email">
      <div>
        {!noSubject && (
          <>
            <label>Subject</label>
            <div className="row"><input className="grow" value={value.subject} onChange={(e) => onChange({ ...value, subject: e.target.value })} /></div>
          </>
        )}
        <label>Body (blank line between paragraphs; {'{account}'} = their company)</label>
        <textarea value={value.body} rows={step === 1 ? 9 : 5} onChange={(e) => onChange({ ...value, body: e.target.value })} />
        <label>Draft with Cortex</label>
        <div className="row">
          <input className="grow" value={ask} onChange={(e) => setAsk(e.target.value)}
            placeholder={value.body.trim() ? 'Make it shorter, warmer, mention the demo...' : 'Anything Cortex should know (optional)'} />
          <button onClick={() => draft.mutate()} disabled={draft.isPending}>{draft.isPending ? 'Working...' : value.body.trim() ? 'Improve' : 'Draft'}</button>
        </div>
        <ErrorNote error={draft.error} />
        {preview && (preview.lint.length === 0
          ? <div className="small" style={{ marginTop: 8 }}><span className="pill ok">Lint clean</span></div>
          : <ul className="lint">{preview.lint.map(([level, m], i) => <li key={i} className={level}>{m}</li>)}</ul>)}
      </div>
      <div>
        <label>Exact email for Alex at Example Co</label>
        {preview ? (
          <div className="mail">
            <div className="mail-head"><div className="subject" style={{ margin: 0 }}>{preview.subject || <span className="muted">No subject yet</span>}</div></div>
            {/* Rendered by lib/render.ts, which escapes every value. */}
            <div className="mail-body" dangerouslySetInnerHTML={{ __html: preview.html }} />
          </div>
        ) : <div className="muted small">Nothing to show yet.</div>}
      </div>
    </div>
  );
}
