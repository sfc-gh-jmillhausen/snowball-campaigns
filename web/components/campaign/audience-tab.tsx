'use client';

import { ErrorNote, Stat } from '@/components/shell';
import { OPEN, type Detail } from '@/components/campaign/types';
import { api } from '@/lib/client';
import type { Spec } from '@/lib/spec';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';

type Person = { email: string; first: string; last: string | null; title: string | null; account: string; account_id?: string; tier: string; side: string;
  type?: string; variant?: string; reason?: string; zerobounce?: string };
type Aud = { loaded_at: string; source_rows?: number; included: Person[]; excluded: Person[]; warnings: string[];
  summary: NonNullable<Detail['audience']>['summary'] };

export function AudienceTab({ d }: { d: Detail }) {
  const qc = useQueryClient();
  const [a, setA] = useState<Spec['audience']>(d.spec.audience);
  const [dirty, setDirty] = useState(false);
  useEffect(() => { if (!dirty) setA(d.spec.audience); }, [d.spec.audience, dirty]);
  const job = d.jobs.find((j) => j.kind === 'audience');
  const running = !!job && OPEN.includes(job.state);
  const aud = useQuery({ queryKey: ['audience', d.spec.id, job?.updated_at], queryFn: () => api<{ audience: Aud | null }>(`/api/campaigns/${d.spec.id}/audience`) });

  const build = useMutation({
    mutationFn: async () => {
      if (dirty) await api(`/api/campaigns/${d.spec.id}`, { method: 'PUT', body: { spec: { ...d.spec, audience: a } } });
      return api(`/api/campaigns/${d.spec.id}/jobs`, { body: { kind: 'audience' } });
    },
    onSuccess: () => { setDirty(false); qc.invalidateQueries({ queryKey: ['campaign', d.spec.id] }); },
  });
  const set = (patch: Partial<Spec['audience']>) => { setA({ ...a, ...patch }); setDirty(true); };
  const toggle = (k: 'segments' | 'tiers' | 'sides' | 'owners', v: string) =>
    set({ [k]: a[k].includes(v) ? a[k].filter((x) => x !== v) : [...a[k], v] });
  const box = (label: string, on: boolean, flip: () => void) => (
    <span className="check" key={label}><input type="checkbox" checked={on} onChange={flip} />{label}</span>
  );
  const data = aud.data?.audience;

  const loader = (
    <div className="panel">
      <h3>{data ? 'Reload the audience' : 'Load the audience'}</h3>
      <p className="muted">Your sender finds people using your Snowhouse login, applies the sending rules, and checks their email addresses.</p>
      <label>Books (Salesforce account owners)</label>
      <div>{d.book.map((o) => box(o, a.owners.includes(o), () => toggle('owners', o)))}</div>
      <label>Accounts</label>
      {box('Customers', a.segments.includes('customer'), () => toggle('segments', 'customer'))}
      {box('Prospects (churned, inactive, suspect)', a.segments.includes('prospect'), () => toggle('segments', 'prospect'))}
      {box('Include Salesforce leads', a.include_leads, () => set({ include_leads: !a.include_leads }))}
      <label>Seniority</label>
      {box('ICs', a.tiers.includes('ic'), () => toggle('tiers', 'ic'))}
      {box('Leaders (Manager and up)', a.tiers.includes('leader'), () => toggle('tiers', 'leader'))}
      <label>Side</label>
      {box('Technical', a.sides.includes('technical'), () => toggle('sides', 'technical'))}
      {box('Business', a.sides.includes('business'), () => toggle('sides', 'business'))}
      <label>People per account (leaders first)</label>
      <input type="number" style={{ width: 90 }} min={1} max={d.limits.max_per_account} value={a.max_per_account}
        onChange={(e) => set({ max_per_account: Math.min(d.limits.max_per_account, Math.max(1, Number(e.target.value))) })} />
      <div className="row" style={{ marginTop: 12 }}>
        <button className="primary" onClick={() => build.mutate()} disabled={build.isPending || running || !a.owners.length}>
          {running ? 'Your sender is building it...' : data ? 'Reload audience' : 'Load audience'}
        </button>
        {job?.state === 'PENDING' && <span className="muted small">Waiting for your sender to check in.</span>}
      </div>
      {job?.state === 'FAILED' && <ErrorNote error={String((job.result as { error?: string })?.error ?? 'The last build failed.')} />}
      <ErrorNote error={build.error} />
    </div>
  );
  if (!data) return loader;
  return <><Result data={data} />{loader}</>;
}

function Result({ data }: { data: Aud }) {
  const [term, setTerm] = useState('');
  const s = data.summary;
  const list = useMemo(() => {
    const t = term.toLowerCase();
    return data.included.filter((p) => !t || [p.first, p.last, p.title, p.account, p.variant].join(' ').toLowerCase().includes(t));
  }, [data, term]);
  const unverified = data.included.filter((p) => !p.zerobounce).length;
  return (
    <>
      <div className="stats">
        <Stat value={s.included} label="people in" />
        <Stat value={s.accounts} label="accounts" />
        <Stat value={s.excluded} label="left out" />
        <Stat value={unverified} label="not yet verified" />
        {data.source_rows != null && <Stat value={data.source_rows} label="rows from Snowhouse" />}
      </div>
      <div className="muted small">Loaded {data.loaded_at.replace('T', ' ').slice(0, 16)} UTC. Reload before sending if it&apos;s more than 3 days old.</div>
      {data.warnings?.length > 0 && (
        <div className="panel"><h3>Heads-ups</h3><ul>{data.warnings.map((w) => <li key={w}>{w}</li>)}</ul></div>
      )}
      <h2>Who was left out and why</h2>
      <table>
        <tbody>
          <tr><th>Reason</th><th>People</th></tr>
          {Object.entries(s.excluded_by_reason ?? {}).map(([r, n]) => <tr key={r}><td>{r}</td><td>{n}</td></tr>)}
        </tbody>
      </table>
      <h2>Who&apos;s in</h2>
      <div className="row" style={{ marginBottom: 10 }}><input className="grow" placeholder="Filter people" value={term} onChange={(e) => setTerm(e.target.value)} /></div>
      <table>
        <tbody>
          <tr><th>Name</th><th>Title</th><th>Account</th><th>Version</th><th>Type</th><th>Email check</th></tr>
          {list.slice(0, 300).map((p) => (
            <tr key={p.email}>
              <td>{p.first} {p.last ?? ''}</td><td>{p.title}</td><td>{p.account}</td><td>{p.variant}</td><td>{p.type ?? `${p.tier} ${p.side}`}</td>
              <td>{p.zerobounce ? <span className="pill ok">{p.zerobounce}</span> : <span className="pill warn">not checked</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {list.length > 300 && <p className="muted small">Showing 300 of {list.length}</p>}
    </>
  );
}
