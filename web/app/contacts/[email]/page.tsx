'use client';

import {
  contactHref, Highlights, initials, LastContactedEditor, LI, LinkedInEditor, linkedinHref, Notes, PersonHead, REL_LABEL, REL_TONE,
  RelationshipEditor, useCalls, useContacts, type Call, type Contact, type Edit, type Signals,
} from '@/components/contact';
import { Loader } from '@/components/loader';
import { ErrorNote, Shell } from '@/components/shell';
import { api, eventName as cleanEvent, when } from '@/lib/client';
import { useQuery } from '@tanstack/react-query';
import { LEVELS } from '@/lib/contacts';
import { CalendarCheck, ChevronDown, ChevronLeft, ChevronRight, ExternalLink, Mail, NotebookPen, Phone, Reply, Search } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useMemo, useState, type ReactNode } from 'react';

const TABS = [{ id: 'overview', label: 'Overview' }, { id: 'activities', label: 'Activities' }, { id: 'intelligence', label: 'Intelligence' }] as const;
type Tab = (typeof TABS)[number]['id'];
// Warmest first, for "who you know" at the account.
const WARMTH: Record<string, number> = { champion: 0, in_person: 1, virtual: 2, friendly: 3, none: 4 };

type Item = { at: number; kind: 'email' | 'reply' | 'call' | 'you' | 'note'; title: string; detail: string; url?: string | null };
type OnEdit = (b: Omit<Edit, 'email'>) => void;

/** One person, full page, laid out like a CRM record: who they are and the quick actions on the left,
 *  Overview / Activities / Intelligence in the middle, their account, colleagues and campaigns on the
 *  right. Same data and edits as the drawer on Relationships. */
export default function ContactPage() {
  const email = decodeURIComponent(useParams<{ email: string }>().email ?? '').toLowerCase();
  const { data, error, edit } = useContacts();
  const listed = data?.contacts.find((x) => x.email === email) ?? null;
  // Relationships loads 5,000 people; a link from Ideas can point past them, so fetch that one on its own.
  const one = useQuery({
    queryKey: ['contact-one', email], enabled: !!data && !listed,
    queryFn: () => api<{ contacts: Contact[] }>(`/api/contacts?email=${encodeURIComponent(email)}`),
  });
  const c = listed ?? one.data?.contacts[0] ?? null;
  const calls = useCalls(email, c, !!data && (!!listed || one.isFetched));
  const [tab, setTab] = useState<Tab>('overview');
  useEffect(() => { const h = window.location.hash.slice(1); if (TABS.some((t) => t.id === h)) setTab(h as Tab); }, []);
  const pick = (t: Tab) => { setTab(t); history.replaceState(null, '', `#${t}`); };

  const onEdit: OnEdit = (b) => { if (c) edit.mutate({ email: c.email, ...b }); };
  const colleagues = useMemo(() => (c ? (data?.contacts ?? []).filter((x) => x.account_id === c.account_id && x.email !== c.email) : []), [data, c]);
  const known = useMemo(() => colleagues.filter((x) => x.relationship !== 'none')
    .sort((a, b) => WARMTH[a.relationship] - WARMTH[b.relationship] || a.level - b.level), [colleagues]);
  const items = useMemo(() => (c ? timeline(c, calls.data?.calls ?? []) : []), [c, calls.data]);

  return (
    <Shell>
      <ErrorNote error={error ?? edit.error} />
      {!data && !error && <Loader messages={['Loading your book']} />}
      {data && !c && (listed || one.isFetched) && <div className="panel">This person isn&apos;t in your book. <Link href="/contacts">Back to Relationships</Link></div>}
      {c && (
        <div className="record">
          <div className="record-left">
            <section className="hs-card">
              <Link href="/contacts" className="record-back small"><ChevronLeft size={15} /> Relationships</Link>
              <PersonHead c={c} />
            </section>
            <Card title="About this contact">
              <Field label="Title">{c.title || '--'}</Field>
              <Field label="Account">{c.account}</Field>
              <Field label="Level">{LEVELS[c.level]}</Field>
              <Field label="Technical or business">{c.side}</Field>
              {c.type && <Field label="In Salesforce as">{c.type}</Field>}
              <RelationshipEditor c={c} onEdit={onEdit} />
              <LastContactedEditor c={c} onEdit={onEdit} />
              <LinkedInEditor c={c} onEdit={onEdit} />
            </Card>
          </div>

          <div className="record-main">
            <div className="hs-tabs" role="tablist">
              {TABS.map((t) => (
                <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'active' : ''} onClick={() => pick(t.id)}>{t.label}</button>
              ))}
            </div>
            {tab === 'overview' && (
              <>
                <Highlights c={c} calls={calls.data?.calls.length ?? null} />
                <div className="hs-card"><Notes key={c.email} c={c} onEdit={onEdit} label="Notes" /></div>
                <Card title="Recent activities" action={items.length > 5 ? <button className="link small" onClick={() => pick('activities')}>See all {items.length}</button> : null}>
                  <Feed items={items} limit={5} loading={calls.isPending} gong={calls.data?.gong ?? true} />
                </Card>
                <Card title={`Who you know at ${c.account}`} count={known.length}>
                  <People list={known} empty={`Nobody else there you know yet. A warm intro could start with ${c.name.split(' ')[0]}.`} />
                </Card>
              </>
            )}
            {tab === 'activities' && (
              <Card title="Activities" count={items.length}>
                <Feed items={items} loading={calls.isPending} gong={calls.data?.gong ?? true} searchable />
              </Card>
            )}
            {tab === 'intelligence' && <Intelligence c={c} calls={calls.data?.calls ?? []} signals={calls.data?.signals ?? null} loading={calls.isPending} />}
          </div>

          <div className="record-side">
            <AccountCard c={c} colleagues={colleagues} />
            <Campaigns c={c} />
            <Card title="LinkedIn">
              <div className="row tight"><span className={`li-dot ${c.linkedin.status === 'CONNECTED' ? 'on' : ''}`}>in</span> {LI[c.linkedin.status]}</div>
              <a className="hs-link small" href={linkedinHref(c)} target="_blank" rel="noreferrer">{c.linkedin.url ? 'Open their profile' : 'Find them on LinkedIn'} <ExternalLink size={12} /></a>
            </Card>
          </div>
        </div>
      )}
    </Shell>
  );
}

function Card({ title, count, action, children, open: start = true }: { title: string; count?: number; action?: ReactNode; children: ReactNode; open?: boolean }) {
  const [open, setOpen] = useState(start);
  return (
    <section className="hs-card">
      <div className="hs-card-head">
        <button className="hs-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
          <span className="hs-card-title">{title}{count !== undefined ? ` (${count})` : ''}</span>
        </button>
        {action}
      </div>
      {open && <div className="hs-card-body">{children}</div>}
    </section>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <div className="hs-field"><span>{label}</span><div>{children}</div></div>;
}

/** One entry per reply. A reply in a thread is matched to every email in it, so keep the latest step. */
function replies(history: Contact['history']) {
  const by = new Map<string, Contact['history'][number]>();
  for (const h of history) {
    if (!h.replied_at) continue;
    const k = `${h.campaign}|${h.replied_at}`;
    if (!by.has(k) || h.step > by.get(k)!.step) by.set(k, h);
  }
  return [...by.values()];
}

function timeline(c: Contact, calls: Call[]): Item[] {
  const out: Item[] = [
    ...c.history.map((h): Item => ({ at: h.at, kind: 'email', title: h.campaign, detail: h.step === 1 ? 'First email' : `Follow-up ${h.step - 1}` })),
    ...replies(c.history).map((h): Item => ({ at: h.replied_at!, kind: 'reply', title: h.campaign,
      detail: `Replied to the ${h.step === 1 ? 'first email' : `follow-up ${h.step - 1}`}` })),
    ...calls.map((k): Item => ({ at: k.at, kind: 'call', title: k.title, detail: k.brief || `${k.mins} min call`, url: k.url })),
  ];
  if (c.contacted_by_you) out.push({ at: c.contacted_by_you, kind: 'you', title: 'You were in touch', detail: 'Date you set' });
  for (const n of c.notes) out.push({ at: n.at, kind: 'note', title: n.by === 'import' ? 'Imported note' : 'Note', detail: n.text });
  return out.sort((a, b) => b.at - a.at);
}

const KIND = { email: 'Email', reply: 'Reply', call: 'Call', you: 'Touch', note: 'Note' } as const;
const ICON = { email: <Mail size={14} />, reply: <Reply size={14} />, call: <Phone size={14} />, you: <CalendarCheck size={14} />, note: <NotebookPen size={14} /> };
const month = (t: number) => new Date(t * 1000).toLocaleString('en-US', { month: 'long', year: 'numeric' });

/** Activities grouped by month, newest first, with search and a type filter like a CRM timeline. */
function Feed({ items, limit, loading, gong, searchable }: { items: Item[]; limit?: number; loading: boolean; gong: boolean; searchable?: boolean }) {
  const [kind, setKind] = useState<Item['kind'] | 'all'>('all');
  const [term, setTerm] = useState('');
  const kinds = (['email', 'reply', 'call', 'note', 'you'] as const).filter((k) => items.some((x) => x.kind === k));
  const shown = items.filter((x) => (kind === 'all' || x.kind === kind)
    && (!term || `${x.title} ${x.detail}`.toLowerCase().includes(term.toLowerCase()))).slice(0, limit ?? Infinity);
  const groups: [string, Item[]][] = [];
  for (const x of shown) {
    const m = month(x.at);
    if (groups.at(-1)?.[0] === m) groups.at(-1)![1].push(x); else groups.push([m, [x]]);
  }
  return (
    <>
      {searchable && (
        <div className="feed-tools">
          <label className="feed-search"><Search size={14} /><input placeholder="Search activities" value={term} onChange={(e) => setTerm(e.target.value)} /></label>
          <div className="chips" role="group" aria-label="Activity type">
            <button className={kind === 'all' ? 'on' : ''} aria-pressed={kind === 'all'} onClick={() => setKind('all')}>All <span className="muted small">{items.length}</span></button>
            {kinds.map((k) => (
              <button key={k} className={kind === k ? 'on' : ''} aria-pressed={kind === k} onClick={() => setKind(k)}>
                {k === 'reply' ? 'Replies' : `${KIND[k]}s`} <span className="muted small">{items.filter((x) => x.kind === k).length}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      {loading && <p className="muted small">Loading calls...</p>}
      {!gong && <p className="muted small">Recorded calls aren&apos;t available right now; emails and notes still show.</p>}
      {groups.map(([m, list]) => (
        <div key={m} className="feed-month">
          <h4>{m}</h4>
          <ol className="feed">{list.map((x, i) => (
            <li key={i} className={`feed-item feed-${x.kind}`}>
              <span className="feed-icon" aria-hidden>{ICON[x.kind]}</span>
              <div className="feed-box">
                <div className="row spread" style={{ flexWrap: 'nowrap', gap: 10 }}>
                  <b className="ellip">{x.url ? <a href={x.url} target="_blank" rel="noreferrer">{x.title}</a> : x.title}</b>
                  <span className="muted small nowrap">{KIND[x.kind]} · {new Date(x.at * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}</span>
                </div>
                {x.detail && <p className="small">{x.detail}</p>}
              </div>
            </li>
          ))}</ol>
        </div>
      ))}
      {!shown.length && !loading && <p className="muted small" style={{ margin: 0 }}>{items.length ? 'Nothing matches.' : 'Nothing yet. Emails from your campaigns and recorded calls you were both on show up here.'}</p>}
    </>
  );
}

function People({ list, empty }: { list: Contact[]; empty: string }) {
  return list.length ? (
    <ul className="people-list">{list.slice(0, 12).map((x) => (
      <li key={x.email}>
        <span className="avatar" aria-hidden>{initials(x.name)}</span>
        <div className="grow" style={{ minWidth: 0 }}>
          <Link href={contactHref(x.email)}><b>{x.name}</b></Link>
          <div className="muted small ellip">{x.title}</div>
        </div>
        <span className={`pill ${REL_TONE[x.relationship] ?? ''}`}>{REL_LABEL[x.relationship]}</span>
      </li>
    ))}</ul>
  ) : <p className="muted small" style={{ margin: 0 }}>{empty}</p>;
}

/** What Salesforce and Gong know beyond the basics: events they came to, how their role changed, when their
 *  account renews, and what came up on calls. The basics are on the left. */
function Intelligence({ c, calls, signals, loading }: { c: Contact; calls: Call[]; signals: Signals | null; loading: boolean }) {
  const briefs = calls.filter((k) => k.brief).slice(0, 5);
  const today = new Date().toISOString().slice(0, 10);
  const day = (d: string) => when(Date.parse(`${d}T12:00:00Z`) / 1000);
  return (
    <>
      {c.relationship_why && <Card title="Why this relationship"><p className="small" style={{ margin: 0 }}><span className="ai-tag">Imported</span> {c.relationship_why}</p></Card>}
      <Card title="Events" count={signals?.events.length ?? 0}>
        {signals?.events.map((e, i) => (
          <div key={i} className="row spread" style={{ flexWrap: 'nowrap', gap: 10, padding: '4px 0' }}>
            <span className="ellip small">{cleanEvent(e.name)}</span>
            <span className="nowrap small">
              <span className={`pill ${e.came ? 'ok' : e.date >= today ? 'info' : ''}`}>{e.date >= today && !e.came ? 'Registered' : e.status}</span>
              <span className="muted"> {day(e.date)}</span>
            </span>
          </div>
        ))}
        {!signals?.events.length && <p className="muted small" style={{ margin: 0 }}>{loading ? 'Loading...' : 'No Snowflake events or webinars in the last year.'}</p>}
      </Card>
      <Card title="Role history" count={signals?.roles.length ?? 0}>
        {signals?.roles.map((r, i) => (
          <div key={i} className="row spread" style={{ flexWrap: 'nowrap', gap: 10, padding: '4px 0' }}>
            <span className="small">{r.title}{r.account && r.account !== c.account ? <span className="muted"> at {r.account}</span> : null}</span>
            <span className="muted small nowrap">{i === 0 ? 'Since ' : ''}{when(r.at)}</span>
          </div>
        ))}
        {!signals?.roles.length && <p className="muted small" style={{ margin: 0 }}>{loading ? 'Loading...' : 'No role changes in Salesforce.'}</p>}
      </Card>
      {signals?.renewal && (
        <Card title="Account renewal">
          <p className="small" style={{ margin: 0 }}>{c.account} has a renewal closing {day(signals.renewal)}.</p>
        </Card>
      )}
      <Card title="What came up on calls" count={briefs.length}>
        {briefs.map((k, i) => (
          <div key={i} className="brief">
            <div className="row spread" style={{ flexWrap: 'nowrap', gap: 10 }}>
              <b className="ellip">{k.url ? <a href={k.url} target="_blank" rel="noreferrer">{k.title}</a> : k.title}</b>
              <span className="muted small nowrap">{when(k.at)}</span>
            </div>
            <p className="small">{k.brief}</p>
          </div>
        ))}
        {!briefs.length && <p className="muted small" style={{ margin: 0 }}>No recorded calls with a summary yet.</p>}
      </Card>
    </>
  );
}

function AccountCard({ c, colleagues }: { c: Contact; colleagues: Contact[] }) {
  const all = [c, ...colleagues];
  const known = all.filter((x) => x.relationship !== 'none').length;
  const champions = all.filter((x) => x.relationship === 'champion');
  return (
    <Card title="Account" count={1}>
      <div className="assoc">
        <b>{c.account}</b>
        <div className="assoc-stats">
          <div className="hs-field"><span>In your book</span><div>{all.length.toLocaleString()}</div></div>
          <div className="hs-field"><span>You know</span><div>{known}</div></div>
          <div className="hs-field"><span>VP and up</span><div>{all.filter((x) => x.level <= 1).length}</div></div>
        </div>
        {champions.length > 0 && (
          <div className="row tight" style={{ flexWrap: 'wrap' }}>
            {champions.map((x) => <Link key={x.email} className="pill ok" href={contactHref(x.email)}>{x.name}</Link>)}
          </div>
        )}
      </div>
    </Card>
  );
}

function Campaigns({ c }: { c: Contact }) {
  const by = new Map<string, { n: number; at: number; step: number }>();
  for (const h of c.history) {
    const v = by.get(h.campaign);
    by.set(h.campaign, { n: (v?.n ?? 0) + 1, at: Math.max(v?.at ?? 0, h.at), step: Math.max(v?.step ?? 0, h.step) });
  }
  const list = [...by.entries()].sort((a, b) => b[1].at - a[1].at);
  return (
    <Card title="Campaigns" count={list.length}>
      {list.length ? list.map(([name, v]) => (
        <div key={name} className="assoc">
          <b>{name}</b>
          <div className="hs-field"><span>Emails</span><div>{v.n}{v.step > 1 ? `, last was follow-up ${v.step - 1}` : ''}</div></div>
          <div className="hs-field"><span>Last sent</span><div>{when(v.at)}</div></div>
        </div>
      )) : <p className="muted small" style={{ margin: 0 }}>Not in any campaign yet.</p>}
    </Card>
  );
}
