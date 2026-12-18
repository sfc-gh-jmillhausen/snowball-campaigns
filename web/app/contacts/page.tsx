'use client';

import { FilterTable, type Col } from '@/components/filter-table';
import { Loader } from '@/components/loader';
import { ErrorNote, Shell } from '@/components/shell';
import {
  ACTIVITY, ActivityStatus, contactHref, EmailHistory, initials, LastContactedEditor, LI, LinkedInEditor, linkedinHref, Notes,
  REL_LABEL, REL_TONE, RelationshipEditor, STAGE_LABEL, useContacts, type Contact, type Edit,
} from '@/components/contact';
import { when } from '@/lib/client';
import { LEVELS, RELATIONSHIPS, type Relationship, type Stage } from '@/lib/contacts';
import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';

const PAGE = 40;

/** Everyone in your book as a relationship board: columns go from No contact to Close / champion. Engaged
 *  fills in on its own; drag a card (or use its panel) for the rest. Email activity and the rest are filters. */
export default function ContactsPage() {
  const { data, error, edit } = useContacts();

  const [activity, setActivity] = useState<Stage | 'all'>('all');
  const [account, setAccount] = useState('');
  const [side, setSide] = useState('');
  const [level, setLevel] = useState('');
  const [term, setTerm] = useState('');
  const [view, setView] = useState<'board' | 'list'>('board');
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => { const v = localStorage.getItem('sc-contacts-view'); if (v === 'list' || v === 'board') setView(v); }, []);

  const all = data?.contacts ?? [];
  const accounts = useMemo(() => {
    const m = new Map<string, { id: string; name: string; n: number }>();
    for (const c of all) m.set(c.account_id, { id: c.account_id, name: c.account, n: (m.get(c.account_id)?.n ?? 0) + 1 });
    return [...m.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [all]);
  // Everything but activity, so the activity counts show what each choice would give.
  const base = useMemo(() => all.filter((c) => (!account || c.account_id === account) && (!side || c.side === side)
    && (!level || String(c.level) === level)
    && (!term || `${c.name} ${c.title} ${c.account}`.toLowerCase().includes(term.toLowerCase()))), [all, account, side, level, term]);
  const actCounts = useMemo(() => Object.fromEntries(ACTIVITY.map((a) => [a.id, base.filter((c) => c.auto_stage === a.id).length])), [base]);
  const shown = useMemo(() => (activity === 'all' ? base : base.filter((c) => c.auto_stage === activity)), [base, activity]);
  const person = all.find((c) => c.email === open) ?? null;

  return (
    <Shell>
      <div className="row spread">
        <div>
          <h1>Relationships</h1>
          <div className="muted">Everyone in your book, by how well you know them. People move to Engaged on their own when they reply or register; drag a card when you meet someone or they become a champion.</div>
        </div>
        <div className="view-toggle" role="group" aria-label="View">
          {(['board', 'list'] as const).map((v) => (
            <button key={v} className={view === v ? 'active' : ''} aria-pressed={view === v}
              onClick={() => { setView(v); localStorage.setItem('sc-contacts-view', v); }}>{v === 'board' ? 'Board' : 'List'}</button>
          ))}
        </div>
      </div>
      <ErrorNote error={error ?? edit.error} />
      {!data && !error && <Loader messages={['Loading your book', 'Matching replies and meetings']} />}
      {data && (
        <>
          <div className="filters-bar">
            <div className="chips" role="group" aria-label="Email activity">
              <button className={activity === 'all' ? 'on' : ''} aria-pressed={activity === 'all'} onClick={() => setActivity('all')}>
                Everyone <span className="muted small">{base.length.toLocaleString()}</span>
              </button>
              {ACTIVITY.filter((a) => a.id !== 'stopped' || actCounts.stopped > 0).map((a) => (
                <button key={a.id} className={activity === a.id ? 'on' : ''} aria-pressed={activity === a.id} onClick={() => setActivity(a.id)}>
                  {a.label} <span className="muted small">{actCounts[a.id].toLocaleString()}</span>
                </button>
              ))}
            </div>
            <div className="row tight">
              <select aria-label="Account" value={account} onChange={(e) => setAccount(e.target.value)}>
                <option value="">All accounts ({accounts.length})</option>
                {accounts.map((a) => <option key={a.id} value={a.id}>{a.name} ({a.n})</option>)}
              </select>
              <select aria-label="Level" value={level} onChange={(e) => setLevel(e.target.value)}>
                <option value="">All levels</option>
                {LEVELS.map((l, i) => <option key={l} value={String(i)}>{l}</option>)}
              </select>
              <select aria-label="Technical or business" value={side} onChange={(e) => setSide(e.target.value)}>
                <option value="">Technical and business</option>
                <option value="Technical">Technical</option>
                <option value="Business">Business</option>
                <option value="Not sure">Not sure</option>
              </select>
              <input placeholder="Search name, title or account" value={term} onChange={(e) => setTerm(e.target.value)} style={{ minWidth: 240 }} />
            </div>
          </div>
          {data.capped && <p className="muted small">Showing 5,000 people: everyone you&apos;ve emailed, then the most senior. Pick an account to narrow it down.</p>}
          {view === 'board'
            ? <Board people={shown} onOpen={setOpen} onMove={(email, relationship) => edit.mutate({ email, relationship })} />
            : <List people={shown} onOpen={setOpen} />}
        </>
      )}
      {person && <Panel c={person} onClose={() => setOpen(null)} onEdit={(b) => edit.mutate({ email: person.email, ...b })} />}
    </Shell>
  );
}

/** Drag a card to another column to set how well you know them yourself; back to automatic is in its
 *  panel. Clicking a card still opens it. */
function Board({ people, onOpen, onMove }: { people: Contact[]; onOpen: (email: string) => void; onMove: (email: string, relationship: Relationship) => void }) {
  const [more, setMore] = useState<Record<string, number>>({});
  const [over, setOver] = useState<string | null>(null);
  const [dragging, setDragging] = useState<Contact | null>(null);
  const by = useMemo(() => {
    const m = new Map<string, Contact[]>();
    for (const c of people) m.set(c.relationship, [...(m.get(c.relationship) ?? []), c]);
    return m;
  }, [people]);
  return (
    <div className="board pipeline">
      {RELATIONSHIPS.map((s) => {
        const list = by.get(s.id) ?? [];
        const limit = more[s.id] ?? PAGE;
        const leaders = list.filter((c) => c.level <= 3).length;
        return (
          <div key={s.id} className={`bcol ${over === s.id ? 'drop-over' : ''}`}
            onDragOver={(e) => { if (dragging && dragging.relationship !== s.id) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setOver(s.id); } }}
            onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(null); }}
            onDrop={(e) => {
              e.preventDefault();
              setOver(null);
              if (dragging && dragging.relationship !== s.id) onMove(dragging.email, s.id);
              setDragging(null);
            }}>
            <div className="bcol-head row spread" title={s.how}><b>{s.label}</b><span className="muted small">{list.length.toLocaleString()}</span></div>
            <div className="bcol-body">
              {list.slice(0, limit).map((c) => (
                <div key={c.email} className={`bcard ${dragging?.email === c.email ? 'dragging' : ''}`} role="button" tabIndex={0}
                  draggable onDragStart={(e) => { e.dataTransfer.setData('text/plain', c.email); e.dataTransfer.effectAllowed = 'move'; setDragging(c); }}
                  onDragEnd={() => { setDragging(null); setOver(null); }}
                  onClick={() => onOpen(c.email)}
                  onKeyDown={(e) => e.key === 'Enter' && onOpen(c.email)}>
                  <b className="ellip" style={{ display: 'block' }}>{c.name}</b>
                  <div className="small muted ellip">{c.title}</div>
                  <div className="small ellip">{c.account}</div>
                  {c.notes && <div className="bcard-note small">{c.notes.text.split('\n')[0]}</div>}
                  <div className="row tight bcard-foot">
                    <span className={`li-dot ${c.linkedin.status === 'CONNECTED' ? 'on' : ''}`} title={`LinkedIn: ${LI[c.linkedin.status]}`}>in</span>
                    {c.unsubscribed ? <span className="pill bad">Unsubscribed</span> : c.bounced ? <span className="pill bad">Bounced</span>
                      : c.auto_stage !== 'new' && c.auto_stage !== 'emailed' && <span className="pill ok">{STAGE_LABEL[c.auto_stage]}</span>}
                    <span className="small muted">{c.last_contacted ? when(c.last_contacted) : 'Never contacted'}</span>
                  </div>
                </div>
              ))}
              {list.length > limit && (
                <button className="link small" onClick={() => setMore({ ...more, [s.id]: limit + PAGE })}>Show {Math.min(PAGE, list.length - limit)} more</button>
              )}
              {!list.length && <div className="bempty small muted">Nobody here</div>}
            </div>
            <div className="bcol-foot small muted">{list.length.toLocaleString()} people · {leaders.toLocaleString()} leaders</div>
          </div>
        );
      })}
    </div>
  );
}

function List({ people, onOpen }: { people: Contact[]; onOpen: (email: string) => void }) {
  const cols: Col<Contact>[] = [
    { key: 'name', label: 'Name', filter: 'text', value: (c) => c.name, cell: (c) => <b>{c.name}</b> },
    { key: 'title', label: 'Title', filter: 'text', value: (c) => c.title },
    { key: 'account', label: 'Account', filter: 'pick', value: (c) => c.account },
    { key: 'level', label: 'Level', filter: 'pick', value: (c) => LEVELS[c.level] },
    { key: 'relationship', label: 'Relationship', filter: 'pick', value: (c) => REL_LABEL[c.relationship],
      cell: (c) => <span className={`pill ${REL_TONE[c.relationship] ?? ''}`}>{REL_LABEL[c.relationship]}</span> },
    { key: 'activity', label: 'Email activity', filter: 'pick', value: (c) => STAGE_LABEL[c.auto_stage] },
    { key: 'linkedin', label: 'LinkedIn', filter: 'pick', value: (c) => LI[c.linkedin.status] },
    { key: 'last', label: 'Last contacted', filter: 'none', value: (c) => (c.last_contacted ? when(c.last_contacted) : 'Never') },
  ];
  return <FilterTable rows={people} cols={cols} rowKey={(c) => c.email} onRow={(c) => onOpen(c.email)} />;
}

/** Everything about one person, editable. Saves to your Snowball notes; nothing goes to Salesforce.
 *  Drag the left edge to resize; the width is remembered on this browser. */
function Panel({ c, onClose, onEdit }: { c: Contact; onClose: () => void; onEdit: (b: Omit<Edit, 'email'>) => void }) {
  const [width, setWidth] = useState(460);
  useEffect(() => { const w = Number(localStorage.getItem('sc-drawer-width')); if (w >= 360 && w <= 1000) setWidth(w); }, []);
  useEffect(() => { const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose(); window.addEventListener('keydown', esc); return () => window.removeEventListener('keydown', esc); }, [onClose]);
  const resize = (e: React.PointerEvent) => {
    e.preventDefault();
    const move = (ev: PointerEvent) => setWidth(Math.round(Math.min(Math.max(window.innerWidth - ev.clientX, 360), Math.min(1000, window.innerWidth - 40))));
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.classList.remove('resizing');
      setWidth((w) => { localStorage.setItem('sc-drawer-width', String(w)); return w; });
    };
    document.body.classList.add('resizing');
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  return (
    <>
      <div className="drawer-scrim" onClick={onClose} />
      <aside className="drawer" aria-label={c.name} style={{ width }}>
        <div className="drawer-handle" role="separator" aria-orientation="vertical" aria-label="Resize panel" title="Drag to resize" onPointerDown={resize} />
        <header className="drawer-head">
          <span className="avatar big" aria-hidden>{initials(c.name)}</span>
          <div className="grow" style={{ minWidth: 0 }}>
            <h2>{c.name}</h2>
            <div className="muted">{c.title}</div>
            <div className="drawer-account">{c.account}</div>
          </div>
          <Link className="btn small open-full" href={contactHref(c.email)} title="Overview, activities and intelligence">Open full page</Link>
          <button className="icon-btn" onClick={onClose} aria-label="Close" title="Close (Esc)">×</button>
        </header>
        <div className="row tight drawer-tags">
          <span className="pill">{LEVELS[c.level]}</span>
          <span className="pill">{c.side}</span>
          {c.type && <span className="pill">Salesforce {c.type.toLowerCase()}</span>}
          <a className="pill li-pill" href={linkedinHref(c)} target="_blank" rel="noreferrer">{c.linkedin.url ? 'LinkedIn profile' : 'Find on LinkedIn'} ↗</a>
        </div>
        <div className="muted small drawer-email">{c.email}</div>
        <Notes key={c.email} c={c} onEdit={onEdit} />
        <RelationshipEditor c={c} onEdit={onEdit} />
        <ActivityStatus c={c} />
        <LinkedInEditor c={c} onEdit={onEdit} />
        <LastContactedEditor c={c} onEdit={onEdit} />
        <EmailHistory c={c} />
      </aside>
    </>
  );
}
