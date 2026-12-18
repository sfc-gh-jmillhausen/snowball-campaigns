'use client';

import {
  contactHref, initials, LastContactedEditor, LI, LinkedInEditor, linkedinHref, Notes, REL_LABEL, REL_TONE,
  RelationshipEditor, STAGE_LABEL, useCalls, useContacts, type Call, type Contact, type Edit,
} from '@/components/contact';
import { Loader } from '@/components/loader';
import { ErrorNote, Shell } from '@/components/shell';
import { when } from '@/lib/client';
import { LEVELS } from '@/lib/contacts';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';

const TABS = [{ id: 'overview', label: 'Overview' }, { id: 'activities', label: 'Activities' }, { id: 'intelligence', label: 'Intelligence' }] as const;
type Tab = (typeof TABS)[number]['id'];
// Warmest first, for "who you know" at the account.
const WARMTH: Record<string, number> = { champion: 0, in_person: 1, virtual: 2, friendly: 3, none: 4 };

type Item = { at: number; kind: 'email' | 'call' | 'you' | 'note'; title: string; detail: string; url?: string | null };

/** One person, full page: who they are and your quick edits on the left, Overview / Activities /
 *  Intelligence in the middle, their account and campaigns on the right. Same data and edits as the
 *  drawer on Relationships. */
export default function ContactPage() {
  const email = decodeURIComponent(useParams<{ email: string }>().email ?? '').toLowerCase();
  const { data, error, edit } = useContacts();
  const calls = useCalls(email);
  const [tab, setTab] = useState<Tab>('overview');
  useEffect(() => { const h = window.location.hash.slice(1); if (TABS.some((t) => t.id === h)) setTab(h as Tab); }, []);
  const pick = (t: Tab) => { setTab(t); history.replaceState(null, '', `#${t}`); };

  const c = data?.contacts.find((x) => x.email === email) ?? null;
  const onEdit = (b: Omit<Edit, 'email'>) => c && edit.mutate({ email: c.email, ...b });
  const colleagues = useMemo(() => (c ? (data?.contacts ?? []).filter((x) => x.account_id === c.account_id && x.email !== c.email) : []), [data, c]);
  const items = useMemo(() => (c ? timeline(c, calls.data?.calls ?? []) : []), [c, calls.data]);

  return (
    <Shell>
      <div className="crumbs small"><Link href="/contacts">Relationships</Link>{c && <> / <span className="muted">{c.account}</span></>}</div>
      <ErrorNote error={error ?? edit.error} />
      {!data && !error && <Loader messages={['Loading your book']} />}
      {data && !c && <div className="panel">This person isn&apos;t in your book, or isn&apos;t among the people Relationships loads. <Link href="/contacts">Back to Relationships</Link></div>}
      {c && (
        <div className="person-page">
          <aside className="card person-card">
            <div className="person-id">
              <span className="avatar huge" aria-hidden>{initials(c.name)}</span>
              <h1>{c.name}</h1>
              <div className="muted">{c.title}</div>
              <Link className="drawer-account" href={`/people/${c.account_id}`}>{c.account}</Link>
              <div className="muted small drawer-email">{c.email}</div>
              <div className="row tight drawer-tags" style={{ justifyContent: 'center' }}>
                <span className={`pill ${REL_TONE[c.relationship] ?? ''}`}>{REL_LABEL[c.relationship]}</span>
                <span className="pill">{LEVELS[c.level]}</span>
                <span className="pill">{c.side}</span>
                <a className="pill li-pill" href={linkedinHref(c)} target="_blank" rel="noreferrer">{c.linkedin.url ? 'LinkedIn' : 'Find on LinkedIn'} ↗</a>
              </div>
            </div>
            <RelationshipEditor c={c} onEdit={onEdit} />
            <LastContactedEditor c={c} onEdit={onEdit} />
            <LinkedInEditor c={c} onEdit={onEdit} />
          </aside>

          <main className="card person-main">
            <div className="tabs" role="tablist">
              {TABS.map((t) => (
                <button key={t.id} role="tab" aria-selected={tab === t.id} className={tab === t.id ? 'active' : ''} onClick={() => pick(t.id)}>
                  {t.label}{t.id === 'activities' && items.length ? <span className="muted small"> {items.length}</span> : null}
                </button>
              ))}
            </div>
            {tab === 'overview' && <Overview c={c} items={items} calls={calls.data?.calls ?? []} onEdit={onEdit} onAll={() => pick('activities')} />}
            {tab === 'activities' && <Activities items={items} gong={calls.data?.gong ?? true} loading={calls.isPending} />}
            {tab === 'intelligence' && <Intelligence c={c} calls={calls.data?.calls ?? []} colleagues={colleagues} />}
          </main>

          <aside className="person-side">
            <AccountCard c={c} colleagues={colleagues} />
            <section className="card">
              <div className="drawer-label">Campaigns</div>
              <Campaigns c={c} />
            </section>
          </aside>
        </div>
      )}
    </Shell>
  );
}

function timeline(c: Contact, calls: Call[]): Item[] {
  const out: Item[] = [
    ...c.history.map((h): Item => ({ at: h.at, kind: 'email', title: h.campaign, detail: h.step === 1 ? 'First email' : `Follow-up ${h.step - 1}` })),
    ...calls.map((k): Item => ({ at: k.at, kind: 'call', title: k.title, detail: `${k.mins} min call${k.others ? ` with ${k.others} others from their side` : ''}`, url: k.url })),
  ];
  if (c.contacted_by_you) out.push({ at: c.contacted_by_you, kind: 'you', title: 'You were in touch', detail: 'Date you set' });
  if (c.notes) out.push({ at: c.notes.at, kind: 'note', title: c.notes.by === 'you' ? 'You updated notes' : 'Notes imported', detail: c.notes.text.split('\n')[0] });
  return out.sort((a, b) => b.at - a.at);
}

const KIND = { email: 'Email', call: 'Call', you: 'Touch', note: 'Note' } as const;

function ItemRow({ x }: { x: Item }) {
  return (
    <li className={`act act-${x.kind}`}>
      <span className="act-kind small">{KIND[x.kind]}</span>
      <div className="grow" style={{ minWidth: 0 }}>
        <b>{x.url ? <a href={x.url} target="_blank" rel="noreferrer">{x.title} ↗</a> : x.title}</b>
        <div className="muted small ellip">{x.detail}</div>
      </div>
      <span className="muted small nowrap">{when(x.at)}</span>
    </li>
  );
}

function Overview({ c, items, calls, onEdit, onAll }: { c: Contact; items: Item[]; calls: Call[]; onEdit: (b: Omit<Edit, 'email'>) => void; onAll: () => void }) {
  const sent = c.history.length;
  return (
    <>
      <div className="row stats">
        <div className="stat"><span className="muted small">Last contacted</span><b>{c.last_contacted ? when(c.last_contacted) : 'Never'}</b></div>
        <div className="stat"><span className="muted small">Calls with you</span><b>{calls.length}</b></div>
        <div className="stat"><span className="muted small">Campaign emails</span><b>{sent}</b></div>
        <div className="stat"><span className="muted small">Email activity</span><b>{c.unsubscribed ? 'Unsubscribed' : c.bounced ? 'Bounced' : STAGE_LABEL[c.auto_stage]}</b></div>
      </div>
      <Notes key={c.email} c={c} onEdit={onEdit} />
      <section className="drawer-section">
        <div className="row spread"><div className="drawer-label">Recent activity</div>{items.length > 4 && <button className="link small" onClick={onAll}>See all {items.length}</button>}</div>
        {items.length ? <ol className="acts">{items.slice(0, 4).map((x, i) => <ItemRow key={i} x={x} />)}</ol>
          : <p className="muted small" style={{ margin: 0 }}>Nothing yet. Emails from your campaigns and recorded calls you were both on show up here.</p>}
      </section>
    </>
  );
}

function Activities({ items, gong, loading }: { items: Item[]; gong: boolean; loading: boolean }) {
  const [kind, setKind] = useState<Item['kind'] | 'all'>('all');
  const shown = kind === 'all' ? items : items.filter((x) => x.kind === kind);
  const kinds = (['email', 'call', 'note', 'you'] as const).filter((k) => items.some((x) => x.kind === k));
  return (
    <>
      <div className="chips" role="group" aria-label="Activity type">
        <button className={kind === 'all' ? 'on' : ''} aria-pressed={kind === 'all'} onClick={() => setKind('all')}>All <span className="muted small">{items.length}</span></button>
        {kinds.map((k) => (
          <button key={k} className={kind === k ? 'on' : ''} aria-pressed={kind === k} onClick={() => setKind(k)}>
            {KIND[k]}s <span className="muted small">{items.filter((x) => x.kind === k).length}</span>
          </button>
        ))}
      </div>
      {loading && <p className="muted small">Loading calls...</p>}
      {!gong && <p className="muted small">Recorded calls aren&apos;t available right now; emails and notes still show.</p>}
      {shown.length ? <ol className="acts">{shown.map((x, i) => <ItemRow key={i} x={x} />)}</ol>
        : !loading && <p className="muted small">No activity yet.</p>}
    </>
  );
}

function Intelligence({ c, calls, colleagues }: { c: Contact; calls: Call[]; colleagues: Contact[] }) {
  const known = colleagues.filter((x) => x.relationship !== 'none').sort((a, b) => WARMTH[a.relationship] - WARMTH[b.relationship] || a.level - b.level);
  return (
    <>
      <section className="drawer-section" style={{ borderTop: 0, marginTop: 0, paddingTop: 0 }}>
        <div className="drawer-label">Where they sit</div>
        <div>{c.title || 'No title in Salesforce'}{' · '}{LEVELS[c.level]}{' · '}{c.side}</div>
        {c.relationship_why && <div className="ai-why small"><span className="ai-tag">Imported</span> {c.relationship_why}</div>}
      </section>
      <section className="drawer-section">
        <div className="drawer-label">What came up on calls</div>
        {calls.filter((k) => k.brief).slice(0, 3).map((k, i) => (
          <div key={i} className="brief">
            <div className="row spread"><b className="ellip">{k.title}</b><span className="muted small nowrap">{when(k.at)}</span></div>
            <p className="small">{k.brief}</p>
          </div>
        ))}
        {!calls.some((k) => k.brief) && <p className="muted small" style={{ margin: 0 }}>No recorded calls with a summary yet.</p>}
      </section>
      <section className="drawer-section">
        <div className="drawer-label">Who you know at {c.account}</div>
        {known.length ? (
          <ul className="people-list">{known.slice(0, 12).map((x) => (
            <li key={x.email}>
              <Link href={contactHref(x.email)}><b>{x.name}</b></Link>
              <span className="muted small ellip"> {x.title}</span>
              <span className={`pill ${REL_TONE[x.relationship] ?? ''}`}>{REL_LABEL[x.relationship]}</span>
            </li>
          ))}</ul>
        ) : <p className="muted small" style={{ margin: 0 }}>Nobody else there you know yet. A warm intro could start with {c.name.split(' ')[0]}.</p>}
      </section>
    </>
  );
}

function AccountCard({ c, colleagues }: { c: Contact; colleagues: Contact[] }) {
  const all = [c, ...colleagues];
  const known = all.filter((x) => x.relationship !== 'none').length;
  const champions = all.filter((x) => x.relationship === 'champion');
  const leaders = all.filter((x) => x.level <= 1).length;
  return (
    <section className="card">
      <div className="drawer-label">Account</div>
      <Link href={`/people/${c.account_id}`}><b>{c.account}</b></Link>
      <div className="row stats" style={{ marginTop: 10 }}>
        <div className="stat"><span className="muted small">People</span><b>{all.length.toLocaleString()}</b></div>
        <div className="stat"><span className="muted small">You know</span><b>{known}</b></div>
        <div className="stat"><span className="muted small">VP and up</span><b>{leaders}</b></div>
      </div>
      {champions.length > 0 && (
        <div className="small" style={{ marginTop: 10 }}>
          <span className="muted">Champions: </span>
          {champions.map((x, i) => <span key={x.email}>{i ? ', ' : ''}<Link href={contactHref(x.email)}>{x.name}</Link></span>)}
        </div>
      )}
      <Link className="small" href={`/people/${c.account_id}`} style={{ display: 'inline-block', marginTop: 10 }}>Org chart</Link>
    </section>
  );
}

function Campaigns({ c }: { c: Contact }) {
  const by = new Map<string, { n: number; at: number }>();
  for (const h of c.history) by.set(h.campaign, { n: (by.get(h.campaign)?.n ?? 0) + 1, at: Math.max(by.get(h.campaign)?.at ?? 0, h.at) });
  const list = [...by.entries()].sort((a, b) => b[1].at - a[1].at);
  return list.length ? (
    <ul className="people-list">{list.map(([name, v]) => (
      <li key={name}><b className="ellip">{name}</b><span className="muted small nowrap">{v.n} email{v.n === 1 ? '' : 's'} · {when(v.at)}</span></li>
    ))}</ul>
  ) : <p className="muted small" style={{ margin: 0 }}>Not in any campaign yet. LinkedIn: {LI[c.linkedin.status]}.</p>;
}

