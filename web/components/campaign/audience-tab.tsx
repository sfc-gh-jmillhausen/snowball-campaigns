'use client';

import { ErrorNote, Stat } from '@/components/shell';
import { stepName } from '@/components/campaign/batches';
import { OPEN, type Detail } from '@/components/campaign/types';
import { FilterTable, type Col } from '@/components/filter-table';
import { api } from '@/lib/client';
import { personName } from '@/lib/contacts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

type Person = { email: string; first: string; last: string | null; title: string | null; account: string; account_id?: string; tier: string; side: string;
  type?: string; variant?: string; version_label?: string; reason?: string; email_check?: string;
  relationship?: string; progress?: string; last_emailed?: number | null };
type Aud = { loaded_at: string; included: Person[]; excluded: Person[]; warnings: string[];
  summary: NonNullable<Detail['audience']>['summary'] };

const name = (p: Person) => personName(p.first, p.last);
const CHECK_TONE: Record<string, string> = { Verified: 'ok', 'Risky (catch-all)': 'warn', 'Checked before sending': 'info' };
const PROGRESS_TONE: Record<string, string> = { Replied: 'ok', Bounced: 'bad', Unsubscribed: 'bad', Queued: 'warn' };
const LEVEL: Record<string, string> = { leader: 'Leader', ic: 'IC' };
const SIDE: Record<string, string> = { technical: 'Technical', business: 'Business' };
const day = (t?: number | null) => (t ? new Date(t * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '');

const INCLUDED: Col<Person>[] = [
  { key: 'name', label: 'Name', filter: 'text', value: name },
  { key: 'title', label: 'Title', filter: 'text', value: (p) => p.title ?? '' },
  { key: 'account', label: 'Account', filter: 'pick', value: (p) => p.account ?? '' },
  { key: 'level', label: 'Level', filter: 'pick', value: (p) => LEVEL[p.tier] ?? p.tier ?? '' },
  { key: 'side', label: 'Side', filter: 'pick', value: (p) => SIDE[p.side] ?? p.side ?? '' },
  { key: 'relationship', label: 'Relationship', filter: 'pick', value: (p) => p.relationship ?? '' },
  { key: 'progress', label: 'This campaign', filter: 'pick', value: (p) => p.progress ?? '',
    cell: (p) => <span className={`pill ${PROGRESS_TONE[p.progress ?? ''] ?? ''}`}>{p.progress}</span> },
  { key: 'last', label: 'Last emailed', filter: 'none', value: (p) => day(p.last_emailed),
    cell: (p) => (p.last_emailed ? day(p.last_emailed) : <span className="muted">Never</span>) },
  // These three often say the same thing for everyone; they only show when they differ.
  { key: 'version', label: 'Gets', filter: 'pick', value: (p) => p.version_label ?? p.variant ?? '' },
  { key: 'type', label: 'Salesforce', filter: 'pick', value: (p) => p.type ?? '' },
  { key: 'check', label: 'Email', filter: 'pick', value: (p) => p.email_check ?? 'Checked before sending',
    cell: (p) => <span className={`pill ${CHECK_TONE[p.email_check ?? ''] ?? 'bad'}`}>{p.email_check ?? 'Checked before sending'}</span> },
];
const SAME: Record<string, (v: string) => string> = {
  version: (v) => (v === 'Everyone else' ? 'Everyone gets the same email' : `Everyone gets the ${v} version`),
  type: (v) => `all are Salesforce ${v.toLowerCase()}s`,
  check: (v) => (v === 'Checked before sending'
    ? 'each address is checked right before its email goes out, and held if it doesn\u2019t pass'
    : `every address is ${v.toLowerCase()}`),
};

/** Columns worth showing for these rows, and a sentence for the ones that are the same for everyone. */
function tidy(rows: Person[]): { cols: Col<Person>[]; same: string } {
  const same: string[] = [];
  const cols = INCLUDED.filter((c) => {
    if (!SAME[c.key]) return true;
    const values = new Set(rows.map(c.value));
    if (values.size > 1) return true;
    if (values.size === 1) same.push(SAME[c.key]([...values][0]));
    return false;
  });
  const text = same.join('; ');
  return { cols, same: text ? text[0].toUpperCase() + text.slice(1) + '.' : '' };
}
const EXCLUDED: Col<Person>[] = [
  { key: 'name', label: 'Name', filter: 'text', value: name },
  { key: 'title', label: 'Title', filter: 'text', value: (p) => p.title ?? '' },
  { key: 'account', label: 'Account', filter: 'pick', value: (p) => p.account ?? '' },
  { key: 'reason', label: 'Why they were left out', filter: 'pick', value: (p) => (p.reason ?? '').split(';')[0].split(' (')[0] },
];

/** Who this campaign goes to, read-only. Cortex Code changes the criteria; the sender refreshes the list. */
export function AudienceTab({ d }: { d: Detail }) {
  const qc = useQueryClient();
  const job = d.jobs.find((j) => j.kind === 'audience');
  const running = !!job && OPEN.includes(job.state);
  const aud = useQuery({ queryKey: ['audience', d.spec.id, job?.updated_at], queryFn: () => api<{ audience: Aud | null }>(`/api/campaigns/${d.spec.id}/audience`) });
  const build = useMutation({
    mutationFn: () => api(`/api/campaigns/${d.spec.id}/jobs`, { body: { kind: 'audience' } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['campaign', d.spec.id] }),
  });
  const data = aud.data?.audience;
  const a = d.spec.audience;
  const both = (xs: string[], one: Record<string, string>) => xs.map((x) => one[x] ?? x).join(' and ') || 'None';

  const criteria = (
    <div className="panel">
      <div className="row spread panel-head">
        <h3>Who it goes to</h3>
        <div className="row tight">
          <button className="primary" onClick={() => build.mutate()} disabled={build.isPending || running}>
            {running ? 'Your sender is finding them...' : data ? 'Refresh recipients' : 'Find recipients'}
          </button>
        </div>
      </div>
      <table className="brief"><tbody>
        <tr><th>Books</th><td>{a.owners.join(', ') || 'None'}</td></tr>
        <tr><th>Accounts</th><td>{both(a.segments, { customer: 'Customers', prospect: 'Prospects' })}{a.accounts?.length ? `, ${a.accounts.length} chosen accounts only` : ''}{a.include_leads ? ', plus Salesforce leads' : ''}</td></tr>
        <tr><th>People</th><td>{both(a.tiers, { leader: 'Leaders (Manager and up)', ic: 'ICs' })}, {both(a.sides, { technical: 'technical', business: 'business' })}; up to {a.max_per_account} per account, leaders first</td></tr>
      </tbody></table>
      <p className="muted small" style={{ margin: '8px 0 0' }}>Your sender finds them with your Snowhouse login, leaves out anyone the sending rules exclude, and checks every address.</p>
      {job?.state === 'PENDING' && <p className="muted small">Waiting for your sender to check in.</p>}
      {job?.state === 'FAILED' && <ErrorNote error={String((job.result as { error?: string })?.error ?? 'The last refresh failed.')} />}
      <ErrorNote error={build.error} />
    </div>
  );
  if (!data) return criteria;
  const s = data.summary;
  return (
    <>
      {criteria}
      <div className="stats">
        <Stat value={s.included} label="included" />
        <Stat value={s.accounts} label="accounts" />
        <Stat value={s.excluded} label="left out" />
      </div>
      <div className="muted small">Found {new Date(data.loaded_at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}. Refresh if it&apos;s more than 3 days old before the first email goes out.</div>
      {data.warnings?.length > 0 && (
        <div className="panel"><h3>Heads-ups</h3><ul>{data.warnings.map((w) => <li key={w}>{w}</li>)}</ul></div>
      )}
      <Held d={d} />
      <h2>Who&apos;s in</h2>
      {(() => {
        const t = tidy(data.included);
        return (
          <>
            <p className="muted small">
              {t.same}{t.same && t.cols.some((c) => c.key === 'check') ? ' ' : ''}
              {t.cols.some((c) => c.key === 'check') && 'Email: Verified and Risky addresses can go out. "Checked before sending" means your sender checks the address right before sending and holds it if it doesn\u2019t pass.'}
            </p>
            <FilterTable rows={data.included} cols={t.cols} rowKey={(p) => p.email} />
          </>
        );
      })()}
      {data.excluded.length > 0 && (
        <>
          <h2>Who was left out and why</h2>
          <FilterTable rows={data.excluded} cols={EXCLUDED} rowKey={(p) => `${p.email}:${p.reason}`} />
        </>
      )}
    </>
  );
}

/** For each step, who the last group held back and why (replied, bounced, too soon...). */
function Held({ d }: { d: Detail }) {
  const latest = new Map<number, Record<string, number>>();
  for (const b of d.batches) {
    const held = b.detail?.held_by_reason as Record<string, number> | undefined;
    if (b.kind === 'campaign' && !latest.has(b.step) && held && Object.keys(held).length) latest.set(b.step, held);
  }
  if (!latest.size) return null;
  return (
    <>
      <h2>Held back at send time</h2>
      <p className="muted small">Checked again right before each email goes out.</p>
      <table>
        <tbody>
          <tr><th>Step</th><th>Reason</th><th>People</th></tr>
          {[...latest.entries()].sort(([x], [y]) => x - y).flatMap(([step, held]) =>
            Object.entries(held).map(([r, n]) => <tr key={`${step}:${r}`}><td>{stepName(step)}</td><td>{r}</td><td>{n}</td></tr>))}
        </tbody>
      </table>
    </>
  );
}
