'use client';

import { FilterTable, type Col } from '@/components/filter-table';
import { Loader } from '@/components/loader';
import { ErrorNote, Shell } from '@/components/shell';
import { api, createPrompt, when } from '@/lib/client';
import { copyText } from '@/lib/clipboard';
import { useQuery } from '@tanstack/react-query';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';

type Event = { date: string; kind: string; name: string; city: string; persona: string; url: string; online: boolean; why: string };
type Due = { account_id: string; account: string; owner: string; people: number; leaders: number; leaders_not_emailed: number; last_contacted: number | null };

const GEOS = ['NoAM', 'EMEA', 'APAC', 'LATAM'];
const TABS = [
  { id: 'events', label: 'Upcoming events' },
  { id: 'features', label: 'New features' },
  { id: 'accounts', label: 'Accounts due a touch' },
] as const;
type Tab = (typeof TABS)[number]['id'];

// Salesforce names repeat the date and format: "2026-12-17 - Field Event - English - Holidata".
const cleanName = (n: string) => n.replace(/^\[([^\]]+)\]\s*/, '$1: ').replace(/^\d{4}-\d{2}-\d{2}\s*-\s*/, '')
  .replace(/^(Field Event|Webinar|Live Demo|VHOL)\s*-\s*(English\s*-\s*)?/i, '').replace(/\s+-\s+\d{2}-\d{2}-\d{4}$/, '');
const where = (e: Event) => (e.online ? 'Online' : e.city);

const FEATURES = `Use the snowball-campaigns-ideas skill to run a campaign idea update on new Snowflake features for my book.
Check Snowflake release notes from the last 30 days for generally available or public preview features, and match them to my accounts' product usage where I have access.
Use usage only to decide who gets an idea, never in the email copy. Suggest 3 to 5 Product update campaigns, each with the feature, its public link, who it's for, why now and a rough audience size, then ask which one to build.`;

export default function IdeasPage() {
  return <Shell><Suspense><Ideas /></Suspense></Shell>;
}

/** Things worth sending, in three kinds. Each idea becomes a campaign through Cortex Code. */
function Ideas() {
  const search = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const tab = (TABS.find((t) => t.id === search.get('tab'))?.id ?? 'events') as Tab;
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
      {tab === 'features' && <Features />}
      {tab === 'accounts' && <Accounts />}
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
      cell: (e) => <CopyButton label="Create campaign" text={createPrompt(`It's an Event invite for "${cleanName(e.name)}" on ${e.date}${where(e) ? ` (${where(e)})` : ''}. Registration link: ${e.url}`)} /> },
  ];
  return (
    <>
      <div className="row spread">
        <p className="muted small" style={{ margin: 0 }}>Events and webinars 7 to 60 days out. In-person events show only in cities where people in your book work; industry events only if you have accounts in that industry.</p>
        <select aria-label="Region" value={geo} onChange={(e) => { setGeo(e.target.value); localStorage.setItem('sc-geo', e.target.value); }}>
          {GEOS.map((g) => <option key={g} value={g}>{g}</option>)}
        </select>
      </div>
      <ErrorNote error={events.error} />
      {!events.data && !events.error && <Loader messages={['Finding events that fit your book']} />}
      {events.data && !events.data.events.length && <div className="empty">No upcoming events in {geo} fit your book right now.</div>}
      {events.data && events.data.events.length > 0 && <FilterTable rows={events.data.events} cols={cols} rowKey={(e) => e.url + e.date} pageSize={20} />}
    </>
  );
}

function Features() {
  return (
    <div className="panel">
      <div className="row spread panel-head">
        <h3>New Snowflake features for your book</h3>
        <CopyButton primary label="Run campaign idea update" text={FEATURES} />
      </div>
      <p className="muted small" style={{ margin: 0 }}>
        Cortex Code reads the latest Snowflake release notes, matches new features to your accounts using product usage where you have
        access, and suggests Product update campaigns in chat. Usage only decides who gets an idea; emails never mention it.
      </p>
    </div>
  );
}

function Accounts() {
  const due = useQuery({ queryKey: ['ideas-accounts'], queryFn: () => api<{ due_days: number; accounts: Due[] }>('/api/ideas/accounts') });
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const chosen = (due.data?.accounts ?? []).filter((a) => picked.has(a.account_id));
  const toggle = (id: string) => { const n = new Set(picked); if (n.has(id)) n.delete(id); else n.add(id); setPicked(n); };
  const cols: Col<Due>[] = [
    { key: 'pick', label: '', filter: 'none', value: () => '',
      cell: (a) => <input type="checkbox" aria-label={`Pick ${a.account}`} checked={picked.has(a.account_id)} onChange={() => toggle(a.account_id)} /> },
    { key: 'account', label: 'Account', filter: 'text', value: (a) => a.account },
    { key: 'owner', label: 'Owner', filter: 'pick', value: (a) => a.owner },
    { key: 'leaders', label: 'Leaders not emailed', filter: 'none', value: (a) => `${a.leaders_not_emailed} of ${a.leaders}` },
    { key: 'people', label: 'People', filter: 'none', value: (a) => a.people.toLocaleString() },
    { key: 'last', label: 'Last contacted', filter: 'pick', value: (a) => (a.last_contacted ? `Over ${due.data?.due_days ?? 60} days ago` : 'Never'),
      cell: (a) => (a.last_contacted ? when(a.last_contacted) : <span className="muted">Never</span>) },
  ];
  return (
    <>
      <div className="row spread">
        <p className="muted small" style={{ margin: 0 }}>Accounts nobody has contacted in {due.data?.due_days ?? 60}+ days (Salesforce Last Contacted Date), with the most leaders you&apos;ve never emailed first.</p>
        {chosen.length > 0 && (
          <CopyButton primary label={`Create campaign for ${chosen.length} ${chosen.length === 1 ? 'account' : 'accounts'}`}
            text={createPrompt(`It's for these accounts in my book: ${chosen.map((a) => `${a.account} (${a.account_id})`).join(', ')}. Help me pick the campaign type.`)} />
        )}
      </div>
      <ErrorNote error={due.error} />
      {!due.data && !due.error && <Loader messages={['Checking your book']} />}
      {due.data && !due.data.accounts.length && <div className="empty">Every account in your book has had a recent email.</div>}
      {due.data && due.data.accounts.length > 0 && <FilterTable rows={due.data.accounts} cols={cols} rowKey={(a) => a.account_id} pageSize={25} />}
    </>
  );
}
