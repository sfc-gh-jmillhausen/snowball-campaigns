'use client';

/** One person in your book: the shared pieces of the Relationships drawer and the full contact page.
 *  Both read the same cached list and save through the same edit, so a change in one shows in the other. */
import { api, when } from '@/lib/client';
import { copyText } from '@/lib/clipboard';
import { Copy, Maximize2 } from 'lucide-react';
import Link from 'next/link';
import { changeNotes, NOTE_MAX, RELATIONSHIPS, type Note, type Relationship, type Stage } from '@/lib/contacts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';

export type LinkedIn = { status: 'NONE' | 'SENT' | 'CONNECTED'; url?: string };
export type Contact = { person_id: string; email: string; name: string; title: string; level: number; side: string; account: string;
  account_id: string; type: string; relationship: Relationship; manual: boolean; stage: Stage; auto_stage: Stage; stage_manual: boolean;
  replied: boolean; bounced: boolean; unsubscribed: boolean; linkedin: LinkedIn; last_contacted: number | null; contacted_by_you: number | null;
  relationship_why: string | null; notes: Note[];
  last_emailed: { campaign: string; at: number } | null; history: { campaign: string; step: number; at: number; replied_at?: number | null }[] };
export type Contacts = { contacts: Contact[]; capped: boolean };
export type NoteChange = { id: string; text?: string; remove?: boolean };
export type Edit = { email: string; relationship?: string; stage?: string; contacted?: string | null; linkedin?: LinkedIn; note?: NoteChange };
export type Call = { at: number; title: string; mins: number; brief: string; url: string | null; others: number };

// Email activity, worked out from sends, replies and campaign-board outcomes.
// Email activity on Relationships: what your emails have done with this person. A logged meeting or
// opportunity counts as Replied here; those stages live on each campaign's board.
export type Activity = 'new' | 'emailed' | 'replied' | 'stopped';
export const ACTIVITY: { id: Activity; label: string; how: string }[] = [
  { id: 'new', label: 'Not emailed', how: 'No Snowball email yet' },
  { id: 'emailed', label: 'Emailed', how: 'Emailed, no reply yet' },
  { id: 'replied', label: 'Replied', how: 'A human reply, or a meeting or opportunity logged on a campaign' },
  { id: 'stopped', label: 'Can\u2019t email', how: 'Bounced, unsubscribed or on the do-not-email list' },
];
export const STAGE_LABEL: Record<string, string> = Object.fromEntries(ACTIVITY.map((s) => [s.id, s.label]));
export const activityOf = (c: Pick<Contact, 'auto_stage'>): Activity =>
  c.auto_stage === 'meeting' || c.auto_stage === 'opportunity' ? 'replied' : c.auto_stage;
export const REL_LABEL: Record<string, string> = Object.fromEntries(RELATIONSHIPS.map((r) => [r.id, r.label]));
export const REL_TONE: Record<string, string> = { friendly: 'info', virtual: 'info', in_person: 'ok', champion: 'ok' };
export const LI = { NONE: 'Not connected', SENT: 'Invite sent', CONNECTED: 'Connected' } as const;
export const isoDay = (t: number) => new Date(t * 1000).toISOString().slice(0, 10);
export const linkedinHref = (c: Contact) => c.linkedin.url
  ?? `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(`${c.name} ${c.account}`)}`;
export const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
export const contactHref = (email: string) => `/contacts/${encodeURIComponent(email)}`;

/** What Snowball would say on its own: Engaged after a reply, registration, meeting or opportunity. */
export const autoRelationship = (c: Contact): Relationship => (c.replied || ['replied', 'meeting', 'opportunity'].includes(c.auto_stage) ? 'friendly' : 'none');

export function applyEdit(c: Contact, b: Edit): Contact {
  const n = { ...c };
  if (b.relationship !== undefined) {
    n.manual = b.relationship !== 'auto';
    n.relationship = b.relationship === 'auto' ? autoRelationship(c) : (b.relationship as Relationship);
    n.relationship_why = null;
  }
  if (b.note) n.notes = changeNotes(c.notes, b.note, Math.floor(Date.now() / 1000));
  if (b.stage !== undefined) {
    n.stage_manual = b.stage !== 'auto';
    n.stage = b.stage === 'auto' ? c.auto_stage : (b.stage as Stage);
  }
  if (b.contacted !== undefined) {
    const yours = b.contacted ? Date.parse(`${b.contacted}T12:00:00Z`) / 1000 : null;
    const others = c.contacted_by_you && c.last_contacted === c.contacted_by_you ? c.last_emailed?.at ?? null : c.last_contacted;
    n.contacted_by_you = yours;
    n.last_contacted = Math.max(others ?? 0, yours ?? 0) || null;
  }
  if (b.linkedin) n.linkedin = b.linkedin;
  return n;
}

/** Everyone in your book, and one edit for all of it: it changes on screen right away and saves behind it. */
export function useContacts() {
  const qc = useQueryClient();
  const query = useQuery({ queryKey: ['contacts'], queryFn: () => api<Contacts>('/api/contacts') });
  const edit = useMutation({
    mutationFn: async (b: Edit) => {
      // Someone past the first 5,000 was loaded on their own (the full page's ?email= lookup).
      const c = query.data?.contacts.find((x) => x.email === b.email) ?? qc.getQueryData<Contacts>(['contact-one', b.email])?.contacts[0];
      if (b.linkedin && c) await api('/api/people', { body: { person_id: c.person_id, status: b.linkedin.status, url: b.linkedin.url } });
      const { linkedin: _li, ...notes } = b;
      if (Object.keys(notes).length > 1) await api('/api/contacts', { body: notes });
    },
    onMutate: async (b) => {
      await qc.cancelQueries({ queryKey: ['contacts'] });
      const before = qc.getQueryData<Contacts>(['contacts']);
      if (before) qc.setQueryData<Contacts>(['contacts'], { ...before, contacts: before.contacts.map((c) => (c.email === b.email ? applyEdit(c, b) : c)) });
      return { before };
    },
    onError: (_e, _b, ctx) => { if (ctx?.before) qc.setQueryData(['contacts'], ctx.before); },
    onSettled: () => qc.invalidateQueries({ queryKey: ['contacts'] }),
  });
  return { ...query, edit };
}

export type Signals = { events: { name: string; date: string; status: string; came: boolean }[];
  roles: { at: number; title: string; account: string }[]; renewal: string | null };

/** Recorded calls you were both on (Gong), and with their Salesforce ids, their events, roles and renewal.
 *  Waits for the ids so it loads once. */
export function useCalls(email: string, c: { person_id: string; account_id: string } | null, ready: boolean) {
  const ids = c ? `?pid=${encodeURIComponent(c.person_id)}&account=${encodeURIComponent(c.account_id)}` : '';
  return useQuery({
    queryKey: ['calls', email, c?.person_id ?? null], enabled: ready, staleTime: 5 * 60_000,
    queryFn: () => api<{ gong: boolean; calls: Call[]; signals: Signals | null }>(`/api/contacts/${encodeURIComponent(email)}${ids}`),
  });
}

type OnEdit = (b: Omit<Edit, 'email'>) => void;

/** Avatar, name, email (copy) and title: the top of the record, and of the drawer (where `full` adds
 *  the pop-out to the full page next to the name). */
export function PersonHead({ c, full }: { c: Contact; full?: boolean }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="person-head">
      <span className="avatar huge" aria-hidden>{initials(c.name)}</span>
      <div className="grow" style={{ minWidth: 0 }}>
        <div className="person-name">
          <h1>{c.name}</h1>
          {full && <Link className="icon-btn small" href={contactHref(c.email)} aria-label="Open full page" title="Open full page"><Maximize2 size={15} /></Link>}
        </div>
        <div className="person-email">
          <a href={`mailto:${c.email}`}>{c.email}</a>
          <button className="icon-btn small" aria-label="Copy email" title={copied ? 'Copied' : 'Copy email'}
            onClick={async () => setCopied(await copyText(c.email))}><Copy size={13} /></button>
        </div>
        <div className="muted small ellip">{c.title}{c.title && c.account ? ' · ' : ''}{c.account}</div>
        <span className={`pill ${REL_TONE[c.relationship] ?? ''}`} style={{ marginTop: 6 }}>{REL_LABEL[c.relationship]}</span>
      </div>
    </div>
  );
}

export function Highlights({ c, calls, compact }: { c: Contact; calls: number | null; compact?: boolean }) {
  return (
    <section className={compact ? 'highlights-compact' : 'hs-card'}>
      {!compact && <div className="hs-card-title">Data highlights</div>}
      <div className="highlights">
        <div><span>Relationship</span>{REL_LABEL[c.relationship]}</div>
        <div><span>Last contacted</span>{c.last_contacted ? when(c.last_contacted) : 'Never'}</div>
        <div><span>Email activity</span>{c.unsubscribed ? 'Unsubscribed' : c.bounced ? 'Bounced' : STAGE_LABEL[activityOf(c)]}</div>
        {calls !== null && <div><span>Calls with you</span>{calls}</div>}
      </div>
    </section>
  );
}


const newNoteId = () => `note-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const noteDate = (t: number) => new Date(t * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

/** Dated notes, newest first. Type in the box and click away to add one; click a note to change it
 *  (clicking away saves, Esc puts it back, emptying it removes it). Imported notes are marked until you edit them. */
export function Notes({ c, onEdit, label = 'Notes' }: { c: Contact; onEdit: OnEdit; label?: string }) {
  const [draft, setDraft] = useState('');
  const [saved, setSaved] = useState(false);
  useEffect(() => { if (!saved) return; const t = setTimeout(() => setSaved(false), 1800); return () => clearTimeout(t); }, [saved]);
  const add = () => {
    if (!draft.trim()) return;
    onEdit({ note: { id: newNoteId(), text: draft } });
    setDraft('');
    setSaved(true);
  };
  return (
    <section className="drawer-section">
      <div className="row spread">
        <div className="drawer-label">{label}{c.notes.length ? ` (${c.notes.length})` : ''}</div>
        {saved && <span className="muted small" role="status">Saved</span>}
      </div>
      <textarea className="notes-box notes-new" rows={draft ? Math.min(8, Math.max(2, draft.split('\n').length + 1)) : 2} value={draft} maxLength={NOTE_MAX}
        placeholder="Add a note: how you met, what they care about, who they work with..."
        onChange={(e) => setDraft(e.target.value)} onBlur={add}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); add(); }
          if (e.key === 'Escape') { e.stopPropagation(); setDraft(''); (e.target as HTMLTextAreaElement).blur(); }
        }} />
      {c.notes.length > 0 && (
        <ol className="note-list">{c.notes.map((n) => <NoteItem key={n.id} n={n} onEdit={onEdit} onSaved={() => setSaved(true)} />)}</ol>
      )}
    </section>
  );
}

function NoteItem({ n, onEdit, onSaved }: { n: Note; onEdit: OnEdit; onSaved: () => void }) {
  const [text, setText] = useState(n.text);
  const [editing, setEditing] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const cancelled = useRef(false);
  useEffect(() => { if (!editing) setText(n.text); }, [n.text]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (editing) box.current?.focus(); }, [editing]);
  const save = () => {
    setEditing(false);
    if (cancelled.current) { cancelled.current = false; return; }
    if (text.trim() === n.text) return;
    onEdit({ note: { id: n.id, text } });
    onSaved();
  };
  return (
    <li className="note-item">
      <div className="note-meta small">
        <span className="muted">{noteDate(n.at)}</span>
        {n.by === 'import' && <span className="ai-tag" title="Imported from your Gong calls, earlier Snowball and local notes. Edit it to make it yours.">Imported</span>}
        <button className="icon-btn small note-remove" aria-label="Remove note" title="Remove note"
          onClick={() => { if (window.confirm('Remove this note?')) onEdit({ note: { id: n.id, remove: true } }); }}>×</button>
      </div>
      {editing ? (
        <textarea ref={box} className="notes-box" rows={Math.min(10, Math.max(2, text.split('\n').length + 1))} value={text} maxLength={NOTE_MAX}
          onChange={(e) => setText(e.target.value)} onFocus={() => { cancelled.current = false; }} onBlur={save}
          onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); cancelled.current = true; setText(n.text); setEditing(false); } }} />
      ) : (
        <div className="notes-text" role="button" tabIndex={0} title="Click to edit" onClick={() => setEditing(true)}
          onKeyDown={(e) => e.key === 'Enter' && setEditing(true)}>{n.text}</div>
      )}
    </li>
  );
}

export function RelationshipEditor({ c, onEdit }: { c: Contact; onEdit: OnEdit }) {
  const auto = autoRelationship(c);
  return (
    <section className="drawer-section">
      <div className="drawer-label">Relationship</div>
      <div className="choice-row" role="radiogroup" aria-label="Relationship">
        {RELATIONSHIPS.map((r) => (
          <button key={r.id} role="radio" aria-checked={c.relationship === r.id} className={c.relationship === r.id ? 'on' : ''}
            title={r.how} onClick={() => onEdit({ relationship: r.id === auto && !c.manual ? 'auto' : r.id })}>{r.label}</button>
        ))}
      </div>
      <div className="muted small">
        {RELATIONSHIPS.find((r) => r.id === c.relationship)?.how}.{' '}
        {c.manual ? <button className="link small" onClick={() => onEdit({ relationship: 'auto' })}>Back to automatic ({REL_LABEL[auto]})</button> : 'Set automatically.'}
      </div>
      {c.relationship_why && <div className="ai-why small"><span className="ai-tag">Imported</span> {c.relationship_why} Pick one above to make it yours.</div>}
    </section>
  );
}

export function ActivityStatus({ c }: { c: Contact }) {
  return (
    <section className="drawer-section">
      <div className="drawer-label">Email activity</div>
      <div><span className={`pill ${c.unsubscribed || c.bounced ? 'bad' : c.auto_stage === 'new' ? '' : 'info'}`}>{c.unsubscribed ? 'Unsubscribed' : c.bounced ? 'Bounced' : STAGE_LABEL[activityOf(c)]}</span>
        {c.last_emailed && <span className="muted small"> Last email {when(c.last_emailed.at)}, {c.last_emailed.campaign}</span>}</div>
    </section>
  );
}

export function LinkedInEditor({ c, onEdit }: { c: Contact; onEdit: OnEdit }) {
  const [link, setLink] = useState(c.linkedin.url ?? '');
  useEffect(() => setLink(c.linkedin.url ?? ''), [c.email, c.linkedin.url]);
  const goodLink = !link || /^https:\/\/([a-z]{2,3}\.)?linkedin\.com\/in\/[^\s"'<>]{1,300}$/.test(link);
  return (
    <section className="drawer-section">
      <div className="drawer-label">LinkedIn</div>
      <div className="segmented" role="radiogroup" aria-label="LinkedIn">
        {(['NONE', 'SENT', 'CONNECTED'] as const).map((s) => (
          <button key={s} role="radio" aria-checked={c.linkedin.status === s} className={c.linkedin.status === s ? 'on' : ''}
            onClick={() => onEdit({ linkedin: { ...c.linkedin, status: s } })}>{LI[s]}</button>
        ))}
      </div>
      <div className="row tight" style={{ marginTop: 8, flexWrap: 'nowrap' }}>
        <input aria-label="LinkedIn profile link" placeholder="Paste their profile link" value={link} onChange={(e) => setLink(e.target.value.trim())} style={{ flex: 1, minWidth: 0 }} />
        <button disabled={!goodLink || link === (c.linkedin.url ?? '')}
          onClick={() => onEdit({ linkedin: { status: c.linkedin.status, ...(link ? { url: link } : {}) } })}>Save</button>
      </div>
      {!goodLink && <div className="small" role="alert">Use their profile link: https://www.linkedin.com/in/...</div>}
    </section>
  );
}

export function LastContactedEditor({ c, onEdit }: { c: Contact; onEdit: OnEdit }) {
  const [day, setDay] = useState(isoDay(c.last_contacted ?? Date.now() / 1000));
  useEffect(() => setDay(isoDay(c.last_contacted ?? Date.now() / 1000)), [c.email, c.last_contacted]);
  return (
    <section className="drawer-section">
      <div className="drawer-label">Last contacted</div>
      <div className="drawer-value">{c.last_contacted ? when(c.last_contacted) : 'Never'}{c.contacted_by_you ? <span className="muted small"> (you set {when(c.contacted_by_you)})</span> : null}</div>
      <div className="row tight" style={{ marginTop: 8 }}>
        <input type="date" aria-label="Last contacted" value={day} max={isoDay(Date.now() / 1000)} onChange={(e) => setDay(e.target.value)} />
        <button disabled={!day} onClick={() => onEdit({ contacted: day })}>Set</button>
        {c.contacted_by_you && <button className="link small" onClick={() => onEdit({ contacted: null })}>Clear mine</button>}
      </div>
      <div className="muted small">The latest of Salesforce, your Snowball emails and the date you set.</div>
    </section>
  );
}

export function EmailHistory({ c }: { c: Contact }) {
  return (
    <section className="drawer-section">
      <div className="drawer-label">Emails</div>
      {c.history.length ? (
        <ol className="timeline">{c.history.map((x, i) => (
          <li key={i}><b>{x.campaign}</b><span className="muted small">{x.step === 1 ? 'First email' : `Follow-up ${x.step - 1}`} · {when(x.at)}</span></li>
        ))}</ol>
      ) : <p className="muted small" style={{ margin: 0 }}>No campaign emails yet.</p>}
    </section>
  );
}
