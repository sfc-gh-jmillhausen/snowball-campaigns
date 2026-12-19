'use client';

import { FilterTable, type Col } from '@/components/filter-table';
import { usePaged } from '@/components/pager';
import { Loader } from '@/components/loader';
import { ErrorNote, Shell } from '@/components/shell';
import { api, createPrompt, eventName, when } from '@/lib/client';
import { copyText } from '@/lib/clipboard';
import { RELATIONSHIPS } from '@/lib/contacts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Fragment, Suspense, useEffect, useState } from 'react';

type Event = { date: string; kind: string; name: string; city: string; persona: string; url: string; online: boolean; why: string };
type Person = { person_id: string; email: string; name: string; title: string; account: string; level: string;
  relationship: string; relationship_id: string; manual: boolean; replied: boolean;
  linkedin: { status: 'NONE' | 'SENT' | 'CONNECTED'; url?: string }; last_contacted: number | null; contacted_by_you: number | null };
type Due = { account_id: string; account: string; owner: string; total: number; leaders: number; leaders_not_emailed: number;
  friendly: number; met: number; champions: number; last_contacted: number | null; renewal: string | null; people: Person[] };
type Attendee = { person_id: string; email: string; name: string; title: string; account: string; level: string; came: boolean; status: string; emailed_since: boolean };
type FollowUp = { campaign_id: string; name: string; date: string; kind: string; url: string | null; came: number; missed: number; accounts: number; people: Attendee[] };
type Regular = { person_id: string; email: string; name: string; title: string; account: string; account_id: string; level: string;
  attended: number; last: string; events: { campaign_id: string; name: string; date: string; status: string }[];
  relationship: string; relationship_id: string; emailed: boolean };
type Move = { person_id: string; email: string | null; name: string; title: string; level: string; kind: 'promoted' | 'joined' | 'left'; at: number;
  account: string; from_account: string | null; from_title: string | null; relationship: string; relationship_id: string; emailed: boolean; known: boolean };
const REL_TONE: Record<string, string> = { champion: 'ok', in_person: 'ok', virtual: 'info', friendly: 'info' };
const LI = { NONE: 'Not connected', SENT: 'Invite sent', CONNECTED: 'Connected' } as const;
const LI_NEXT = { NONE: 'SENT', SENT: 'CONNECTED', CONNECTED: 'NONE' } as const;
const isoDay = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);

/** The profile when you've saved one, otherwise a LinkedIn people search for them at their company. */
const linkedinHref = (p: Person) => p.linkedin.url
  ?? `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(`${p.name} ${p.account}`)}`;

/** One person, editable in place. Edits save to your Snowball notes (never Salesforce) and show at once;
 *  the account list itself re-sorts the next time you open it. */
function PersonRow({ p: initial }: { p: Person }) {
  const [p, setP] = useState(initial);
  const [editing, setEditing] = useState(false);
  const [day, setDay] = useState(isoDay(Date.now() / 1000));
  const note = useMutation({ mutationFn: (b: { relationship?: string; contacted?: string | null }) => api('/api/contacts', { body: { email: p.email, ...b } }) });
  const li = useMutation({ mutationFn: (b: { status: Person['linkedin']['status']; url?: string }) => api('/api/people', { body: { person_id: p.person_id, status: b.status, url: 'url' in b ? b.url : p.linkedin.url } }) });
  const setRel = (id: string) => {
    note.mutate({ relationship: id });
    const label = id === 'auto' ? (p.replied ? 'Engaged' : 'No contact') : RELATIONSHIPS.find((r) => r.id === id)!.label;
    setP({ ...p, manual: id !== 'auto', relationship_id: id === 'auto' ? (p.replied ? 'friendly' : 'none') : id, relationship: label });
  };
  const saveDay = (value: string | null) => {
    note.mutate({ contacted: value });
    const yours = value ? Date.parse(`${value}T12:00:00Z`) / 1000 : null;
    const others = p.contacted_by_you && p.last_contacted === p.contacted_by_you ? null : p.last_contacted;
    setP({ ...p, contacted_by_you: yours, last_contacted: Math.max(others ?? 0, yours ?? 0) || null });
    setEditing(false);
  };
  return (
    <tr>
      <td>
        <a href={linkedinHref(p)} target="_blank" rel="noreferrer" title={p.linkedin.url ? 'LinkedIn profile' : 'Search LinkedIn'}>{p.name}</a>
        {p.replied && <> <span className="pill ok">Replied</span></>}
        {(note.error || li.error) && <div className="small" role="alert">Couldn&apos;t save that. Try again.</div>}
      </td>
      <td className="small">{p.title}</td>
      <td className="small">{p.level}</td>
      <td>
        <select aria-label={`Relationship with ${p.name}`} className={`pill-select ${REL_TONE[p.relationship_id] ?? ''}`}
          value={p.manual ? p.relationship_id : 'auto'} onChange={(e) => setRel(e.target.value)}>
          <option value="auto">{p.replied ? 'Engaged (replied)' : 'No contact'}</option>
          {RELATIONSHIPS.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
        </select>
      </td>
      <td>
        <button className={`small li-toggle ${p.linkedin.status === 'CONNECTED' ? 'on' : ''}`} title="Set by hand; click to change"
          onClick={() => { const next = LI_NEXT[p.linkedin.status]; li.mutate({ status: next }); setP({ ...p, linkedin: { ...p.linkedin, status: next } }); }}>
          {LI[p.linkedin.status]}
        </button>{' '}
        <button className="link small" title="Paste their LinkedIn profile link" onClick={() => {
          const url = window.prompt(`Paste ${p.name}'s LinkedIn profile link`, p.linkedin.url ?? 'https://www.linkedin.com/in/')?.trim();
          if (url === undefined) return;
          if (url && !/^https:\/\/([a-z]{2,3}\.)?linkedin\.com\/in\/[^\s"'<>]{1,300}$/.test(url)) { window.alert('That isn\u2019t a LinkedIn profile link (https://www.linkedin.com/in/...)'); return; }
          const clean = url && url !== 'https://www.linkedin.com/in/' ? url : undefined;
          li.mutate({ status: p.linkedin.status, url: clean });
          setP({ ...p, linkedin: { status: p.linkedin.status, ...(clean ? { url: clean } : {}) } });
        }}>{p.linkedin.url ? 'Edit link' : 'Add link'}</button>
      </td>
      <td className="small">
        {editing ? (
          <span className="row tight">
            <input type="date" aria-label={`Last contacted ${p.name}`} value={day} max={isoDay(Date.now() / 1000)} onChange={(e) => setDay(e.target.value)} />
            <button className="small" onClick={() => saveDay(day)} disabled={!day}>Save</button>
            {p.contacted_by_you && <button className="link small" onClick={() => saveDay(null)}>Clear mine</button>}
            <button className="link small" onClick={() => setEditing(false)}>Cancel</button>
          </span>
        ) : (
          <button className="link small" title="Set when you were last in touch" onClick={() => setEditing(true)}>
            {p.last_contacted ? when(p.last_contacted) : 'Never'}
          </button>
        )}
      </td>
    </tr>
  );
}

const GEOS = ['NoAM', 'EMEA', 'APAC', 'LATAM'];
const TABS = [
  { id: 'features', label: 'New features' },
  { id: 'events', label: 'Upcoming events' },
  { id: 'followups', label: 'Event follow-ups' },
  { id: 'moves', label: 'People on the move' },
  { id: 'accounts', label: 'Accounts to re-engage' },
] as const;
type Tab = (typeof TABS)[number]['id'];

const cleanName = eventName;
const where = (e: Event) => (e.online ? 'Online' : e.city);

export default function IdeasPage() {
  return <Shell><Suspense><Ideas /></Suspense></Shell>;
}

/** Things worth sending, by the reason to send. Each idea becomes a campaign through Cortex Code. */
function Ideas() {
  const search = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const tab = (TABS.find((t) => t.id === search.get('tab'))?.id ?? 'features') as Tab;
  return (
    <>
      <h1>Ideas</h1>
      <div className="muted">Things worth sending to your book. Pick one and Cortex Code builds the campaign with you.</div>
      <div className="tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'active' : ''}
            onClick={() => router.replace(`${path}?tab=${t.id}`, { scroll: false })}>{t.label}</button>
        ))}
      </div>
      {tab === 'events' && <Events />}
      {tab === 'followups' && <FollowUps />}
      {tab === 'moves' && <Moves />}
      {tab === 'accounts' && <Accounts />}
      {tab === 'features' && <Features />}
    </>
  );
}

function CopyButton({ text, label, primary }: { text: string; label: string; primary?: boolean }) {
  const [copied, setCopied] = useState(false);
  return <button className={primary ? 'primary' : ''} onClick={async () => setCopied(await copyText(text))}>{copied ? 'Copied' : label}</button>;
}

function Events() {
  const [geo, setGeo] = useState('NoAM');
  useEffect(() => { const g = localStorage.getItem('sc-geo'); if (g && GEOS.includes(g)) setGeo(g); }, []);
  const events = useQuery({ queryKey: ['ideas-events', geo], queryFn: () => api<{ events: Event[] }>(`/api/ideas/events?geo=${geo}`) });
  const cols: Col<Event>[] = [
    { key: 'date', label: 'Date', filter: 'pick', value: (e) => new Date(e.date + 'T12:00:00').toLocaleDateString(undefined, { month: 'short', year: 'numeric' }),
      cell: (e) => <span style={{ whiteSpace: 'nowrap' }}>{new Date(e.date + 'T12:00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span> },
    { key: 'name', label: 'Event', filter: 'text', value: (e) => cleanName(e.name),
      cell: (e) => <><a href={e.url} target="_blank" rel="noreferrer">{cleanName(e.name)}</a> <span className="muted small">{e.kind}</span></> },
    { key: 'where', label: 'Where', filter: 'pick', value: where },
    { key: 'why', label: 'Why it fits your book', filter: 'none', value: (e) => e.why, cell: (e) => <span className="small">{e.why}</span> },
    { key: 'go', label: '', filter: 'none', value: () => '',
      cell: (e) => <CopyButton primary label="Create campaign" text={createPrompt(`It's an Event invite for "${cleanName(e.name)}" on ${e.date}${where(e) ? ` (${where(e)})` : ''}. Registration link: ${e.url}`)} /> },
  ];
  return (
    <>
      <div className="row" style={{ margin: '4px 0 10px' }}>
        <select aria-label="Region" value={geo} onChange={(e) => { setGeo(e.target.value); localStorage.setItem('sc-geo', e.target.value); }}>
          {GEOS.map((g) => <option key={g} value={g}>{g}</option>)}
        </select>
      </div>
      <ErrorNote error={events.error} />
      {!events.data && !events.error && <Loader messages={['Finding events that fit your book']} />}
      {events.data && !events.data.events.length && <div className="empty">No upcoming events in {geo} fit your book right now.</div>}
      {events.data && events.data.events.length > 0 && <FilterTable rows={events.data.events} cols={cols} rowKey={(e) => e.url + e.date} />}
    </>
  );
}

type Use = { feature: string; credits: number };
type Match = { account_id: string; account: string; credits: number; uses: Use[] };
type Feature = { url: string; title: string; released: string | null; status: string; category: string; summary: string;
  telemetry: string[]; accounts: Match[] };
/** A feature for one account; `score` ranks how well it fits what they run. */
type Try = { feature: Feature; score: number; via: Use[] };
type Fit = { account_id: string; account: string; credits: number; uses: Use[]; features: Try[] };
const STATUSES = ['GA', 'Public preview', 'Private preview'];
const STATUS_TONE: Record<string, string> = { GA: 'ok', 'Public preview': 'info', 'Private preview': 'warn' };
const credits = (n: number) => `${new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(n)} credits`;
const usesText = (uses: Use[]) => uses.map((u) => `${u.feature}, ${credits(u.credits)}`).join('; ');
const RULES = `Use product usage only to choose who gets it, never in the email copy. Say plainly when a feature is in preview.`;

/** Accounts first: for each account, the new features that build on what it already runs. Best fits first: usage
 *  this account runs more of than its peers, on things few accounts in the book run (so a niche workload beats
 *  the broad transformation credits every account has). */
function byAccount(features: Feature[]): Fit[] {
  const peers = new Map<string, Map<string, number>>();
  for (const f of features) for (const m of f.accounts) for (const u of m.uses) {
    peers.set(u.feature, (peers.get(u.feature) ?? new Map()).set(m.account_id, u.credits));
  }
  const accounts = new Set([...peers.values()].flatMap((m) => [...m.keys()])).size;
  const fit = (u: Use) => {
    const p = peers.get(u.feature)!;
    const avg = [...p.values()].reduce((s, c) => s + c, 0) / p.size;
    return (avg > 0 ? u.credits / avg : 1) * Math.log(1 + accounts / p.size);
  };
  const out = new Map<string, Fit>();
  for (const f of features) {
    for (const m of f.accounts) {
      const a = out.get(m.account_id) ?? { account_id: m.account_id, account: m.account, credits: 0, uses: [], features: [] };
      a.features.push({ feature: f, score: m.uses.reduce((s, u) => s + fit(u), 0), via: m.uses });
      for (const u of m.uses) if (!a.uses.some((x) => x.feature === u.feature)) { a.uses.push(u); a.credits += u.credits; }
      out.set(m.account_id, a);
    }
  }
  for (const a of out.values()) {
    a.uses.sort((x, y) => y.credits - x.credits);
    a.features.sort((x, y) => y.score - x.score || (y.feature.released ?? '').localeCompare(x.feature.released ?? ''));
  }
  const best = (a: Fit) => a.features.slice(0, 3).reduce((s, x) => s + x.score, 0);
  return [...out.values()].sort((a, b) => best(b) - best(a));
}

const featureCampaign = (f: Feature, days: number) => createPrompt(`It's a Product update on "${f.title}" (${f.status}, ${f.url}): ${f.summary}
Send it to the accounts in my book already using what it builds on (product usage, last ${days} days): ${f.accounts.slice(0, 30).map((a) => `${a.account} (${a.account_id}; ${usesText(a.uses)})`).join(', ')}.
Pick the people at those accounts who'd work with it. ${RULES}`);

const accountCampaign = (a: Fit, days: number) => createPrompt(`It's a Product update for ${a.account} (${a.account_id}) on new Snowflake features that build on what they already run (product usage, last ${days} days: ${usesText(a.uses)}):
${a.features.slice(0, 5).map(({ feature: f, via }) => `- ${f.title} (${f.status}, ${f.url}), builds on their ${via.map((u) => u.feature).join(' and ')}: ${f.summary}`).join('\n')}
Lead with the 2 or 3 that matter most to them and pick the right people there for each. ${RULES}`);

const featurePrompt = (fs: Feature[], days: number) => `Use the snowball-campaigns-ideas skill to turn these new Snowflake features into campaigns for my book. Don't publish anything until I pick.
Each comes with the accounts in my book already using what it builds on (product usage, last ${days} days):
${fs.slice(0, 40).map((f) => `- ${f.title} (${f.status}, ${f.url}): ${f.summary} Accounts: ${f.accounts.length ? f.accounts.slice(0, 10).map((a) => `${a.account} (${a.account_id})`).join(', ') : 'none matched'}`).join('\n')}
${RULES}
Suggest 3 to 5 Product update campaigns, each with the features, who it's for, why now and a rough audience size.
Then ask which ones to build with the snowball-campaigns-build skill.`;

/** New features from the release notes (refreshed weekly in Snowhouse), matched to the accounts in your book already
 *  running what each builds on. By feature, or by account. */
function Features() {
  const q = useQuery({ queryKey: ['ideas-features'], queryFn: () => api<{ days: number; features: Feature[] }>('/api/ideas/features') });
  const [view, setView] = useState<'features' | 'accounts'>('features');
  const [status, setStatus] = useState('all');
  const [category, setCategory] = useState('');
  const all = q.data?.features ?? [];
  const days = q.data?.days ?? 30;
  const counts: Record<string, number> = {};
  for (const f of all) counts[f.status] = (counts[f.status] ?? 0) + 1;
  const categories = [...new Set(all.map((f) => f.category).filter(Boolean))].sort();
  const shown = all.filter((f) => (status === 'all' || f.status === status) && (!category || f.category === category));
  return (
    <>
      <ErrorNote error={q.error} />
      {!q.data && !q.error && <Loader messages={['Loading new features', 'Matching them to your accounts']} />}
      {q.data && !all.length && <div className="empty">No new features yet.</div>}
      {all.length > 0 && (
        <>
          <div className="row spread" style={{ margin: '4px 0 10px' }}>
            <div className="row">
              <div className="view-toggle" role="group" aria-label="Show by">
                <button className={view === 'features' ? 'active' : ''} aria-pressed={view === 'features'} onClick={() => setView('features')}>By feature</button>
                <button className={view === 'accounts' ? 'active' : ''} aria-pressed={view === 'accounts'} onClick={() => setView('accounts')}>By account</button>
              </div>
              <div className="chips" role="group" aria-label="Status">
                <button className={status === 'all' ? 'on' : ''} aria-pressed={status === 'all'} onClick={() => setStatus('all')}>All <span className="muted small">{all.length}</span></button>
                {STATUSES.filter((s) => counts[s]).map((s) => (
                  <button key={s} className={status === s ? 'on' : ''} aria-pressed={status === s} onClick={() => setStatus(s)}>
                    {s} <span className="muted small">{counts[s]}</span>
                  </button>
                ))}
              </div>
              <select aria-label="Category" value={category} onChange={(e) => setCategory(e.target.value)}>
                <option value="">All categories</option>
                {categories.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>
            {shown.length > 0 && <CopyButton primary label="Turn this into campaigns" text={featurePrompt(shown, days)} />}
          </div>
          {view === 'features'
            ? <ByFeature features={shown} days={days} reset={`${status}|${category}`} />
            : <ByAccount features={shown} days={days} reset={`${status}|${category}`} />}
        </>
      )}
    </>
  );
}

function ByFeature({ features, days, reset }: { features: Feature[]; days: number; reset: string }) {
  const [open, setOpen] = useState<string | null>(null);
  const paged = usePaged(features, { reset });
  if (!features.length) return <div className="empty">No features match.</div>;
  return (
    <>
      {paged.anchor}
      <table className="due-table">
        <tbody>
          <tr><th>Feature</th><th>Status</th><th>Released</th><th>Your accounts using it</th><th></th></tr>
          {paged.rows.map((f) => (
            <Fragment key={f.url}>
              <tr>
                <td><a href={f.url} target="_blank" rel="noreferrer">{f.title}</a><div className="small muted">{f.summary}</div></td>
                <td className="small"><span className={`pill ${STATUS_TONE[f.status] ?? ''}`}>{f.status}</span></td>
                <td className="small nowrap">{f.released ? day(f.released) : ''}</td>
                <td className="small">
                  {f.accounts.length
                    ? <button className="link" aria-expanded={open === f.url} onClick={() => setOpen(open === f.url ? null : f.url)}>{plural(f.accounts.length, 'account')}</button>
                    : <span className="muted">None</span>}
                  {f.telemetry.length > 0 && <div className="muted">{f.telemetry.join(', ')}</div>}
                </td>
                <td className="nowrap">{f.accounts.length > 0 && <CopyButton primary label="Create campaign" text={featureCampaign(f, days)} />}</td>
              </tr>
              {open === f.url && (
                <tr className="contact-history"><td colSpan={5}>
                  {f.accounts.map((a) => (
                    <div key={a.account_id} className="row spread small" style={{ flexWrap: 'nowrap', gap: 10, padding: '2px 0' }}>
                      <span className="ellip">{a.account}</span>
                      <span className="muted nowrap">{usesText(a.uses)}</span>
                    </div>
                  ))}
                </td></tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
      {paged.pager()}
    </>
  );
}

function ByAccount({ features, days, reset }: { features: Feature[]; days: number; reset: string }) {
  const [open, setOpen] = useState<string | null>(null);
  const fits = byAccount(features);
  const paged = usePaged(fits, { reset });
  if (!fits.length) return <div className="empty">None of these features match what your accounts run.</div>;
  return (
    <>
      {paged.anchor}
      <table className="due-table">
        <tbody>
          <tr><th>Account</th><th>Already running ({days} days)</th><th>Should try</th><th></th></tr>
          {paged.rows.map((a) => (
            <Fragment key={a.account_id}>
              <tr>
                <td><b>{a.account}</b></td>
                <td className="small">{a.uses.slice(0, 3).map((u) => <div key={u.feature}>{u.feature} <span className="muted">{credits(u.credits)}</span></div>)}
                  {a.uses.length > 3 && <div className="muted">+{a.uses.length - 3} more</div>}</td>
                <td className="small">
                  {a.features.slice(0, 3).map(({ feature: f, via }) => (
                    <div key={f.url}><a href={f.url} target="_blank" rel="noreferrer">{f.title}</a> <span className="muted">for {via.map((u) => u.feature).join(', ')}</span></div>
                  ))}
                  {a.features.length > 3 && <button className="link" aria-expanded={open === a.account_id} onClick={() => setOpen(open === a.account_id ? null : a.account_id)}>
                    {open === a.account_id ? 'Show less' : `+${a.features.length - 3} more`}</button>}
                </td>
                <td className="nowrap"><CopyButton primary label="Create campaign" text={accountCampaign(a, days)} /></td>
              </tr>
              {open === a.account_id && (
                <tr className="contact-history"><td colSpan={4}>
                  {a.features.slice(3).map(({ feature: f, via }) => (
                    <div key={f.url} className="row spread small" style={{ flexWrap: 'nowrap', gap: 10, padding: '2px 0' }}>
                      <span className="ellip"><a href={f.url} target="_blank" rel="noreferrer">{f.title}</a> <span className="muted">for {via.map((u) => u.feature).join(', ')}</span></span>
                      <span className="nowrap"><span className={`pill ${STATUS_TONE[f.status] ?? ''}`}>{f.status}</span> <span className="muted">{f.released ? day(f.released) : ''}</span></span>
                    </div>
                  ))}
                </td></tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
      {paged.pager()}
    </>
  );
}

function Accounts() {
  const due = useQuery({ queryKey: ['ideas-accounts'], queryFn: () => api<{ due_days: number; accounts: Due[] }>('/api/ideas/accounts') });
  const [open, setOpen] = useState<string | null>(null);
  const [term, setTerm] = useState('');
  const [renewing, setRenewing] = useState(false);
  const all = due.data?.accounts ?? [];
  const soon = (a: Due) => !!a.renewal && Date.parse(`${a.renewal}T12:00:00Z`) - Date.now() <= 90 * 86400_000;
  const renewCount = all.filter(soon).length;
  // The Renewal column only when some account has one.
  const anyRenewal = all.some((a) => a.renewal);
  const shown = all.filter((a) => (!term || a.account.toLowerCase().includes(term.toLowerCase())) && (!renewing || soon(a)));
  const paged = usePaged(shown, { reset: `${term}|${renewing}` });
  const days = due.data?.due_days ?? 60;
  const prompt = () => createPrompt(`It's probably a Check-in for these accounts in my book that nobody has contacted in ${days}+ days: ${shown.map((a) => `${a.account} (${a.account_id}${a.renewal ? `, renewal ${a.renewal}` : ''})`).join(', ')}.
Start with the people who already know me there, then leaders I've never emailed. Suggest one campaign or a few by theme, and confirm the type with me first.`);
  return (
    <>
      <ErrorNote error={due.error} />
      {!due.data && !due.error && <Loader messages={['Checking your book', 'Finding who you know at each account']} />}
      {due.data && !all.length && <div className="empty">Every account in your book has had a recent touch.</div>}
      {all.length > 0 && (
        <>
          <div className="row spread" style={{ margin: '4px 0 10px' }}>
          <div className="row tight">
            <input aria-label="Find an account" placeholder="Find an account" value={term} style={{ width: 280 }}
              onChange={(e) => setTerm(e.target.value)} />
            {renewCount > 0 && (
              <div className="chips">
                <button className={renewing ? 'on' : ''} aria-pressed={renewing} onClick={() => setRenewing(!renewing)}>
                  Renewing in 90 days <span className="muted small">{renewCount}</span>
                </button>
              </div>
            )}
          </div>
          {shown.length > 0 && <CopyButton primary label="Turn this into campaigns" text={prompt()} />}
          </div>
          <table className="due-table">
            <tbody>
              <tr><th>Account</th><th>Who knows you</th><th>Leaders not emailed</th><th>Last contacted</th>{anyRenewal && <th>Renewal</th>}<th></th></tr>
              {paged.rows.map((a) => (
                <Fragment key={a.account_id}>
                  <tr className="contact-row" onClick={() => setOpen(open === a.account_id ? null : a.account_id)}>
                    <td><b>{a.account}</b><div className="muted small">{a.owner}</div></td>
                    <td>
                      {a.champions > 0 && <span className="pill ok">{a.champions} {a.champions === 1 ? 'champion' : 'champions'}</span>}{' '}
                      {a.met > 0 && <span className="pill ok">{a.met} met</span>}{' '}
                      {a.friendly > 0 && <span className="pill info">{a.friendly} engaged</span>}
                      {!a.champions && !a.met && !a.friendly && <span className="muted small">Nobody yet</span>}
                    </td>
                    <td>{a.leaders_not_emailed} of {a.leaders}</td>
                    <td>{a.last_contacted ? when(a.last_contacted) : <span className="muted">Never</span>}</td>
                    {anyRenewal && <td>{a.renewal ? <span className={soon(a) ? 'pill warn' : 'muted small'}>{when(Date.parse(`${a.renewal}T12:00:00Z`) / 1000)}</span> : ''}</td>}
                    <td><button className="link small" aria-expanded={open === a.account_id}>{open === a.account_id ? 'Hide people' : `${a.total} people`}</button></td>
                  </tr>
                  {open === a.account_id && (
                    <tr className="contact-history"><td colSpan={anyRenewal ? 6 : 5}>
                      <table>
                        <tbody>
                          <tr><th>Name</th><th>Title</th><th>Level</th><th>Relationship</th><th>LinkedIn</th><th>Last contacted</th></tr>
                          {a.people.map((p) => <PersonRow key={p.email} p={p} />)}
                        </tbody>
                      </table>
                      {a.total > a.people.length && <p className="muted small">Showing the {a.people.length} you know best and most senior of {a.total}. See everyone on Relationships.</p>}
                    </td></tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
          {paged.pager()}
        </>
      )}
    </>
  );
}

const day = (d: string) => when(Date.parse(`${d}T12:00:00Z`) / 1000);
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** Event follow-ups two ways: by event (who came to or missed each recent one) or by person (who comes to the most). */
function FollowUps() {
  const [view, setView] = useState<'events' | 'people'>('events');
  // Same query as the Most engaged list, so the button above the toggle has who to plan for.
  const regs = useQuery({ queryKey: ['ideas-regulars'], queryFn: () => api<{ days: number; people: Regular[] }>('/api/ideas/regulars'), enabled: view === 'people' });
  const people = regs.data?.people ?? [];
  const evs = useQuery({ queryKey: ['ideas-followups'], queryFn: () => api<{ events: FollowUp[] }>('/api/ideas/followups'), enabled: view === 'events' });
  const events = evs.data?.events ?? [];
  return (
    <>
      <div className="row spread" style={{ margin: '4px 0 10px' }}>
        <div className="view-toggle" role="group" aria-label="Follow up by">
          <button className={view === 'events' ? 'active' : ''} aria-pressed={view === 'events'} onClick={() => setView('events')}>By event</button>
          <button className={view === 'people' ? 'active' : ''} aria-pressed={view === 'people'} onClick={() => setView('people')}>Most engaged</button>
        </div>
        {view === 'events' && events.length > 0 && <CopyButton primary label="Turn this into campaigns" text={followupPrompt(events)} />}
        {view === 'people' && people.length > 0 && <CopyButton primary label="Turn this into campaigns" text={planPrompt(people)} />}
      </div>
      {view === 'events' ? <ByEvent /> : <Regulars />}
    </>
  );
}

/** One planning prompt for the people who keep coming to events: group them by what they're learning and turn
 *  that into a few campaigns, including their colleagues. Usage only ranks and shapes; emails never mention it. */
const planPrompt = (people: Regular[]) => `Use the snowball-campaigns-ideas skill to turn event attendance in my book into campaigns. Don't publish anything until I pick.

These ${people.length} people came to the most Snowflake events and webinars in the last year (name, title, account, events attended, then their latest events):
${people.map((r) => `- ${r.name}, ${r.title || 'no title'} at ${r.account} (${r.email}; account ${r.account_id}): ${r.attended} events. ${r.events.slice(0, 6).map((e) => `${e.date} ${cleanName(e.name)}`).join('; ')}`).join('\n')}

1. Group them by what they're learning, from the events they came to (for example AI and agents, data engineering, apps). Find what each event covered if a title isn't clear.
2. For each group, propose 2 or 3 campaigns: an invite to upcoming Snowflake events on the same topic, a Product update on what's new in that area, and for the most engaged people a Meeting request.
3. Reach further at their accounts: for each group, suggest similar roles at the same accounts who haven't come to events, as a second audience.
4. Where I have access, use their accounts' product usage only to rank the groups and pick angles. Emails never mention usage, events attended, or how we know.

Show me the groups and the campaign options with rough audience sizes, then ask which ones to build with the snowball-campaigns-build skill.`;

/** One Event follow-up for every recent event listed: thanks and a next step for people who came, the recording
 *  or a catch-up for people who registered and missed it. */
const followupPrompt = (events: FollowUp[]) => createPrompt(`It's an Event follow-up for these past events: ${events.map((e) => `"${cleanName(e.name)}" on ${e.date} (Salesforce campaign ${e.campaign_id})`).join('; ')}.
People in my book who came (member status Attended, Attended On-demand or Visited Booth) get a thank-you and a next step; people who registered and didn't come (No Show) get the recording or a short catch-up.
Group events on the same topic so each person gets one email. Members are in SNOW_CERTIFIED.SALESFORCE_CAMPAIGN_MEMBER.DD_SALESFORCE_CAMPAIGN_MEMBER. Skip anyone I've emailed since the event.`);

/** The people in your book who come to the most events: the ones already learning, worth a personal note. */
function Regulars() {
  const q = useQuery({ queryKey: ['ideas-regulars'], queryFn: () => api<{ days: number; people: Regular[] }>('/api/ideas/regulars') });
  const [open, setOpen] = useState<string | null>(null);
  const all = q.data?.people ?? [];
  const paged = usePaged(all);
  return (
    <>
      <ErrorNote error={q.error} />
      {!q.data && !q.error && <Loader messages={['Counting who comes to events']} />}
      {q.data && !all.length && <div className="empty">Nobody in your book came to two or more events in the last year.</div>}
      {all.length > 0 && (
        <>
        {paged.anchor}
        <table className="due-table">
          <tbody>
            <tr><th>Name</th><th>Account</th><th>Events</th><th>Last came</th><th>Relationship</th></tr>
            {paged.rows.map((r) => (
              <Fragment key={r.email}>
                <tr>
                  <td><a href={`/contacts/${encodeURIComponent(r.email)}`}>{r.name}</a><div className="muted small">{r.title}</div></td>
                  <td className="small">{r.account}</td>
                  <td><button className="link" aria-expanded={open === r.email} onClick={() => setOpen(open === r.email ? null : r.email)}>{r.attended}</button></td>
                  <td className="small nowrap">{day(r.last)}</td>
                  <td className="small">{r.relationship_id !== 'none' ? r.relationship : r.emailed ? 'Emailed' : ''}</td>
                </tr>
                {open === r.email && (
                  <tr className="contact-history"><td colSpan={5}>
                    {r.events.map((e) => (
                      <div key={e.campaign_id} className="row spread small" style={{ flexWrap: 'nowrap', gap: 10, padding: '2px 0' }}>
                        <span className="ellip">{cleanName(e.name)}</span>
                        <span className="nowrap"><span className="pill ok">{e.status}</span> <span className="muted">{day(e.date)}</span></span>
                      </div>
                    ))}
                    {r.attended > r.events.length && <p className="muted small">The latest {r.events.length} of {r.attended}.</p>}
                  </td></tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
        {paged.pager()}
        </>
      )}
    </>
  );
}

/** Past events your book came to or missed. Pick a few and Cortex Code writes one Event follow-up: a thank-you
 *  and next step for people who came, the recording or a catch-up for people who missed it. */
function ByEvent() {
  const q = useQuery({ queryKey: ['ideas-followups'], queryFn: () => api<{ events: FollowUp[] }>('/api/ideas/followups') });
  const [open, setOpen] = useState<string | null>(null);
  const all = q.data?.events ?? [];
  const paged = usePaged(all);
  return (
    <>
      <ErrorNote error={q.error} />
      {!q.data && !q.error && <Loader messages={['Finding who came to recent events']} />}
      {q.data && !all.length && <div className="empty">Nobody in your book came to or missed a Snowflake event in the last 45 days.</div>}
      {all.length > 0 && (
        <>
        {paged.anchor}
        <table className="due-table">
          <tbody>
            <tr><th>Date</th><th>Event</th><th>Came</th><th>Missed</th><th>Accounts</th><th></th></tr>
            {paged.rows.map((e) => (
              <Fragment key={e.campaign_id}>
                <tr className="contact-row" onClick={() => setOpen(open === e.campaign_id ? null : e.campaign_id)}>
                  <td className="nowrap">{day(e.date)}</td>
                  <td>{e.url ? <a href={e.url} target="_blank" rel="noreferrer" onClick={(x) => x.stopPropagation()}>{cleanName(e.name)}</a> : cleanName(e.name)} <span className="muted small">{e.kind}</span></td>
                  <td>{e.came || ''}</td>
                  <td>{e.missed || ''}</td>
                  <td>{e.accounts}</td>
                  <td><button className="link small" aria-expanded={open === e.campaign_id}>{open === e.campaign_id ? 'Hide people' : plural(e.people.length, 'person', 'people')}</button></td>
                </tr>
                {open === e.campaign_id && (
                  <tr className="contact-history"><td colSpan={6}>
                    <table>
                      <tbody>
                        <tr><th>Name</th><th>Title</th><th>Account</th><th>Level</th><th>Status</th></tr>
                        {e.people.map((p) => (
                          <tr key={p.email}>
                            <td><a href={`/contacts/${encodeURIComponent(p.email)}`}>{p.name}</a>{p.emailed_since && <> <span className="pill info" title="You've sent them a Snowball email since the event">Emailed since</span></>}</td>
                            <td className="small">{p.title}</td>
                            <td className="small">{p.account}</td>
                            <td className="small">{p.level}</td>
                            <td><span className={`pill ${p.came ? 'ok' : ''}`}>{p.status}</span></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </td></tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
        {paged.pager()}
        </>
      )}
    </>
  );
}

const MOVE = { promoted: 'Promoted', joined: 'Joined', left: 'Left' } as const;

/** Ideas for turning job changes into reasons to reach out: congratulations, a dinner or event invite, a small
 *  gift, help with the new scope. Cortex Code proposes; you pick what to build and send any gift yourself. */
const movePrompt = (people: Move[]) => `Use the snowball-campaigns-ideas skill to help me make the most of recent job changes at my accounts. Don't publish anything until I pick.

${people.map((m) => `- ${m.name}${m.email ? ` (${m.email})` : ''}: ${m.kind === 'promoted' ? `promoted to ${m.title}${m.from_title ? ` (was ${m.from_title})` : ''} at ${m.account}`
  : m.kind === 'joined' ? `joined ${m.account} as ${m.title}${m.from_account ? `, from ${m.from_account}` : ''}`
  : `left ${m.from_account} for ${m.account} (${m.title}); not in my book now`}, ${when(m.at)}${m.relationship_id !== 'none' ? `; ${m.relationship}` : m.emailed ? '; I have emailed them' : ''}`).join('\n')}

1. Group them: big promotions and new leaders, new arrivals, and people I already know. Note who looks most worth a personal touch.
2. Brainstorm ways to use the move, for example:
   - a short congratulations note about the new role (not a pitch)
   - an invite to dinner or to an upcoming Snowflake event, dinner or field event near them
   - a small gift (a gift card, a book) within Snowflake's gift and entertainment policy; just suggest it, I'll send it myself
   - something useful for the new scope: a briefing on what's new in their area, a working session, or an intro to the right people on my side
   - congratulating them on LinkedIn first
3. Propose 2 or 3 campaigns (for example a Check-in congratulations, or an Event invite to a dinner), with who goes in each, plus a short list of personal touches for the top people.
4. Never say how we know about the move, and keep it about them. People who left aren't in my book: suggest a LinkedIn note and who on their new account's team to tell, not an email from me.

Then ask which ones to build with the snowball-campaigns-build skill.`;

/** People promoted at your accounts, who joined them from another company, or (people you know) who left them.
 *  Promotions and new arrivals are worth a hello; someone you know who left is worth following to their new company. */
function Moves() {
  const q = useQuery({ queryKey: ['ideas-moves'], queryFn: () => api<{ days: number; moves: Move[] }>('/api/ideas/moves') });
  const [kind, setKind] = useState<Move['kind'] | 'all'>('all');
  const all = q.data?.moves ?? [];
  const counts = { promoted: 0, joined: 0, left: 0 };
  for (const m of all) counts[m.kind]++;
  const shown = all.filter((m) => kind === 'all' || m.kind === kind);
  const paged = usePaged(shown, { reset: kind });
  const change = (m: Move) => m.kind === 'promoted' ? (m.from_title ? `Was ${m.from_title}` : 'New title')
    : m.kind === 'joined' ? (m.from_account ? `From ${m.from_account}` : 'New here') : `Now at ${m.account}`;
  return (
    <>
      <ErrorNote error={q.error} />
      {!q.data && !q.error && <Loader messages={['Checking Salesforce for job changes']} />}
      {q.data && !all.length && <div className="empty">No job changes at your accounts in the last {q.data.days} days.</div>}
      {all.length > 0 && (
        <>
          <div className="row spread" style={{ margin: '4px 0 10px' }}>
          <div className="chips" role="group" aria-label="Kind of change">
            <button className={kind === 'all' ? 'on' : ''} aria-pressed={kind === 'all'} onClick={() => setKind('all')}>All <span className="muted small">{all.length}</span></button>
            {(['promoted', 'joined', 'left'] as const).filter((k) => counts[k]).map((k) => (
              <button key={k} className={kind === k ? 'on' : ''} aria-pressed={kind === k} onClick={() => setKind(k)}>
                {k === 'promoted' ? 'Promoted' : k === 'joined' ? 'Joined your accounts' : 'Left (people you know)'} <span className="muted small">{counts[k]}</span>
              </button>
            ))}
          </div>
          {shown.length > 0 && <CopyButton primary label="Turn this into campaigns" text={movePrompt(shown)} />}
          </div>
          {paged.anchor}
          <table className="due-table">
            <tbody>
              <tr><th>Name</th><th>Title</th><th>Account</th><th>Change</th><th>When</th><th>Relationship</th></tr>
              {paged.rows.map((m) => (
                <tr key={m.person_id}>
                  <td>
                    {m.email && m.kind !== 'left' ? <a href={`/contacts/${encodeURIComponent(m.email)}`}>{m.name}</a> : <b>{m.name}</b>}
                    {m.kind === 'left' && <div><a className="small" target="_blank" rel="noreferrer"
                      href={`https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(`${m.name} ${m.account}`)}`}>Find on LinkedIn</a></div>}
                  </td>
                  <td className="small">{m.title}<div className="muted">{m.level}</div></td>
                  <td className="small">{m.kind === 'left' ? m.from_account : m.account}</td>
                  <td className="small"><span className={`pill ${m.kind === 'left' ? 'warn' : 'info'}`}>{MOVE[m.kind]}</span> {change(m)}</td>
                  <td className="small nowrap">{when(m.at)}</td>
                  <td className="small">{m.relationship_id !== 'none' ? m.relationship : m.emailed ? 'Emailed' : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {paged.pager()}
        </>
      )}
    </>
  );
}
