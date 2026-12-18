'use client';

import { FilterTable, type Col } from '@/components/filter-table';
import { Loader } from '@/components/loader';
import { ErrorNote, Shell } from '@/components/shell';
import { api, createPrompt, when } from '@/lib/client';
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
  friendly: number; met: number; champions: number; last_contacted: number | null; people: Person[] };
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
  { id: 'events', label: 'Upcoming events' },
  { id: 'features', label: 'New features' },
  { id: 'accounts', label: 'Accounts to re-engage' },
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
  const [open, setOpen] = useState<string | null>(null);
  const [term, setTerm] = useState('');
  const [page, setPage] = useState(0);
  const all = due.data?.accounts ?? [];
  const shown = all.filter((a) => !term || a.account.toLowerCase().includes(term.toLowerCase()));
  const pages = Math.max(1, Math.ceil(shown.length / 25));
  const at = Math.min(page, pages - 1);
  const chosen = all.filter((a) => picked.has(a.account_id));
  const toggle = (id: string) => { const n = new Set(picked); if (n.has(id)) n.delete(id); else n.add(id); setPicked(n); };
  const days = due.data?.due_days ?? 60;
  return (
    <>
      <div className="row spread">
        <p className="muted small" style={{ margin: 0 }}>
          Accounts nobody has contacted in {days}+ days (Salesforce Last Contacted Date, or your last Snowball email). Ones where someone
          already knows you come first, then the most leaders you&apos;ve never emailed. Open one to see its people.
        </p>
        {chosen.length > 0 && (
          <CopyButton primary label={`Create campaign for ${chosen.length} ${chosen.length === 1 ? 'account' : 'accounts'}`}
            text={createPrompt(`It's probably a Check-in for these accounts in my book: ${chosen.map((a) => `${a.account} (${a.account_id})`).join(', ')}. Confirm the type with me first.`)} />
        )}
      </div>
      <ErrorNote error={due.error} />
      {!due.data && !due.error && <Loader messages={['Checking your book', 'Finding who you know at each account']} />}
      {due.data && !all.length && <div className="empty">Every account in your book has had a recent touch.</div>}
      {all.length > 0 && (
        <>
          <input aria-label="Find an account" placeholder="Find an account" value={term} style={{ width: 280, margin: '8px 0' }}
            onChange={(e) => { setTerm(e.target.value); setPage(0); }} />
          <table className="due-table">
            <tbody>
              <tr><th></th><th>Account</th><th>Who knows you</th><th>Leaders not emailed</th><th>Last contacted</th><th></th></tr>
              {shown.slice(at * 25, at * 25 + 25).map((a) => (
                <Fragment key={a.account_id}>
                  <tr className="contact-row" onClick={() => setOpen(open === a.account_id ? null : a.account_id)}>
                    <td onClick={(e) => e.stopPropagation()}>
                      <input type="checkbox" aria-label={`Pick ${a.account}`} checked={picked.has(a.account_id)} onChange={() => toggle(a.account_id)} />
                    </td>
                    <td><b>{a.account}</b><div className="muted small">{a.owner}</div></td>
                    <td>
                      {a.champions > 0 && <span className="pill ok">{a.champions} {a.champions === 1 ? 'champion' : 'champions'}</span>}{' '}
                      {a.met > 0 && <span className="pill ok">{a.met} met</span>}{' '}
                      {a.friendly > 0 && <span className="pill info">{a.friendly} engaged</span>}
                      {!a.champions && !a.met && !a.friendly && <span className="muted small">Nobody yet</span>}
                    </td>
                    <td>{a.leaders_not_emailed} of {a.leaders}</td>
                    <td>{a.last_contacted ? when(a.last_contacted) : <span className="muted">Never</span>}</td>
                    <td><button className="link small" aria-expanded={open === a.account_id}>{open === a.account_id ? 'Hide people' : `${a.total} people`}</button></td>
                  </tr>
                  {open === a.account_id && (
                    <tr className="contact-history"><td colSpan={6}>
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
          <div className="row spread muted small pager">
            <span>{shown.length.toLocaleString()} accounts</span>
            {pages > 1 && (
              <span className="row tight">
                <button disabled={at === 0} onClick={() => setPage(at - 1)}>Previous</button>
                <span>Page {at + 1} of {pages}</span>
                <button disabled={at >= pages - 1} onClick={() => setPage(at + 1)}>Next</button>
              </span>
            )}
          </div>
        </>
      )}
    </>
  );
}
