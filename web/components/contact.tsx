'use client';

/** One person in your book: the shared pieces of the Relationships drawer and the full contact page.
 *  Both read the same cached list and save through the same edit, so a change in one shows in the other. */
import { api, when } from '@/lib/client';
import { copyText } from '@/lib/clipboard';
import { CalendarCheck, Copy, Mail, NotebookPen } from 'lucide-react';
import { RELATIONSHIPS, STAGES, type Relationship, type Stage } from '@/lib/contacts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';

export type LinkedIn = { status: 'NONE' | 'SENT' | 'CONNECTED'; url?: string };
export type Contact = { person_id: string; email: string; name: string; title: string; level: number; side: string; account: string;
  account_id: string; type: string; relationship: Relationship; manual: boolean; stage: Stage; auto_stage: Stage; stage_manual: boolean;
  replied: boolean; bounced: boolean; unsubscribed: boolean; linkedin: LinkedIn; last_contacted: number | null; contacted_by_you: number | null;
  relationship_why: string | null; notes: { text: string; by: 'import' | 'you'; at: number } | null;
  last_emailed: { campaign: string; at: number } | null; history: { campaign: string; step: number; at: number }[] };
export type Contacts = { contacts: Contact[]; capped: boolean };
export type Edit = { email: string; relationship?: string; stage?: string; contacted?: string | null; linkedin?: LinkedIn; notes?: string };
export type Call = { at: number; title: string; mins: number; brief: string; url: string | null; others: number };

// Email activity, worked out from sends, replies and campaign-board outcomes.
export const ACTIVITY: { id: Stage; label: string }[] = [...STAGES, { id: 'stopped', label: 'Stopped' }];
export const STAGE_LABEL: Record<string, string> = Object.fromEntries(ACTIVITY.map((s) => [s.id, s.label]));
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
  if (b.notes !== undefined) n.notes = b.notes.trim() ? { text: b.notes.trim(), by: 'you', at: Date.now() / 1000 } : null;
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
      const c = query.data?.contacts.find((x) => x.email === b.email);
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

/** Recorded calls you were both on (Gong), for the full page. */
export function useCalls(email: string) {
  return useQuery({ queryKey: ['calls', email], queryFn: () => api<{ gong: boolean; calls: Call[] }>(`/api/contacts/${encodeURIComponent(email)}`), staleTime: 5 * 60_000 });
}

type OnEdit = (b: Omit<Edit, 'email'>) => void;
const today = () => new Date().toISOString().slice(0, 10);

/** Avatar, name, email (copy) and title: the top of the record, and of the drawer. */
export function PersonHead({ c }: { c: Contact }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="person-head">
      <span className="avatar huge" aria-hidden>{initials(c.name)}</span>
      <div className="grow" style={{ minWidth: 0 }}>
        <h1>{c.name}</h1>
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

/** The row of round buttons under the name. Nothing here sends anything: email opens your mail app. */
export function QuickActions({ c, onNote, onEdit, extra }: { c: Contact; onNote: () => void; onEdit: OnEdit; extra?: ReactNode }) {
  return (
    <div className="quick-actions">
      <button onClick={onNote}><span><NotebookPen size={16} /></span>Note</button>
      <a href={`mailto:${c.email}`}><span><Mail size={16} /></span>Email</a>
      <a href={linkedinHref(c)} target="_blank" rel="noreferrer"><span className="li-glyph">in</span>LinkedIn</a>
      <button title="Set last contacted to today" onClick={() => onEdit({ contacted: today() })}><span><CalendarCheck size={16} /></span>Touched</button>
      {extra}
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
        <div><span>Email activity</span>{c.unsubscribed ? 'Unsubscribed' : c.bounced ? 'Bounced' : STAGE_LABEL[c.auto_stage]}</div>
        {calls !== null && <div><span>Calls with you</span>{calls}</div>}
      </div>
    </section>
  );
}


/** Quick things you know about someone. Click to edit; clicking away saves (Esc puts it back).
 *  Imported notes (from Gong, your earlier Snowball and local notes) are marked until you edit them. */
export function Notes({ c, onEdit, label = 'Notes' }: { c: Contact; onEdit: OnEdit; label?: string }) {
  const [text, setText] = useState(c.notes?.text ?? '');
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const cancelled = useRef(false);
  useEffect(() => { if (!editing) setText(c.notes?.text ?? ''); }, [c.notes?.text]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (editing) box.current?.focus(); }, [editing]);
  useEffect(() => { if (!saved) return; const t = setTimeout(() => setSaved(false), 1800); return () => clearTimeout(t); }, [saved]);
  const save = () => {
    setEditing(false);
    if (cancelled.current) { cancelled.current = false; return; }
    if (text.trim() === (c.notes?.text ?? '')) return;
    onEdit({ notes: text });
    setSaved(true);
  };
  return (
    <section className="drawer-section">
      <div className="row spread">
        <div className="drawer-label">{label}</div>
        {saved ? <span className="muted small" role="status">Saved</span>
          : c.notes && c.notes.by !== 'you' && !editing && <span className="ai-tag" title="Imported from your Gong calls, earlier Snowball and local notes. Edit it to make it yours.">Imported</span>}
      </div>
      {editing || !c.notes ? (
        <textarea ref={box} className="notes-box" rows={Math.min(10, Math.max(3, text.split('\n').length + 1))} value={text} maxLength={4000}
          placeholder="What you know: how you met, what they care about, who they work with..."
          onChange={(e) => { setText(e.target.value); setEditing(true); }}
          onFocus={() => { cancelled.current = false; }}
          onBlur={save}
          onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); cancelled.current = true; setText(c.notes?.text ?? ''); setEditing(false); } }} />
      ) : (
        <div className="notes-text" role="button" tabIndex={0} title="Click to edit" onClick={() => setEditing(true)}
          onKeyDown={(e) => e.key === 'Enter' && setEditing(true)}>{c.notes.text}</div>
      )}
    </section>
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
      <div><span className={`pill ${c.unsubscribed || c.bounced ? 'bad' : c.auto_stage === 'new' ? '' : 'info'}`}>{c.unsubscribed ? 'Unsubscribed' : c.bounced ? 'Bounced' : STAGE_LABEL[c.auto_stage]}</span>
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
