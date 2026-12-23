'use client';

import { Loader } from '@/components/loader';
import { MultiSelect } from '@/components/multi-select';
import { ErrorNote } from '@/components/shell';
import { api } from '@/lib/client';
import type { Card } from '@/lib/board';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { PersonDrawerByEmail } from '@/components/person-drawer';

const PAGE = 50;

type Board = { stages: { id: string; name: string }[]; cards: Card[]; counts: Record<string, number> };

export function PipelineTab({ id }: { id: string }) {
  const qc = useQueryClient();
  const { data, error } = useQuery({ queryKey: ['board', id], queryFn: () => api<Board>(`/api/campaigns/${id}/board`), refetchInterval: 60_000 });
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [dragging, setDragging] = useState<string[] | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [picks, setAccounts] = useState<string[]>([]);
  const [tier, setTier] = useState('');
  const [side, setSide] = useState('');
  const [term, setTerm] = useState('');
  const [more, setMore] = useState<Record<string, number>>({});
  // Click a card to open the person (the same drawer as Relationships); tick its box, or ⌘/Ctrl/Shift-click,
  // to select several and move them together.
  const [open, setOpen] = useState<{ email: string; name: string } | null>(null);
  const toggle = (email: string) => setPicked((p) => { const n = new Set(p); if (n.has(email)) n.delete(email); else n.add(email); return n; });
  const move = useMutation({
    mutationFn: ({ emails, stage }: { emails: string[]; stage: string }) => api(`/api/campaigns/${id}/board`, { body: { emails, stage } }),
    // Move the cards right away; the save and the reload happen behind it.
    onMutate: async ({ emails, stage }) => {
      await qc.cancelQueries({ queryKey: ['board', id] });
      const before = qc.getQueryData<Board>(['board', id]);
      if (before) {
        const set = new Set(emails);
        const cards = before.cards.map((c) => (set.has(c.email) ? { ...c, stage } : c));
        const counts: Record<string, number> = {};
        for (const c of cards) counts[c.stage] = (counts[c.stage] ?? 0) + 1;
        qc.setQueryData<Board>(['board', id], { ...before, cards, counts });
      }
      return { before };
    },
    onError: (_e, _v, ctx) => { if (ctx?.before) qc.setQueryData(['board', id], ctx.before); },
    onSuccess: () => setPicked(new Set()),
    onSettled: () => qc.invalidateQueries({ queryKey: ['board', id] }),
  });
  const cards = data?.cards;
  const accounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const c of cards ?? []) if (c.account) m.set(c.account, (m.get(c.account) ?? 0) + 1);
    return [...m].sort((a, b) => a[0].localeCompare(b[0])).map(([name, n]) => ({ id: name, name, n }));
  }, [cards]);
  // Name the "everyone" choice by who's actually here, so a technical-only campaign doesn't read
  // "Technical and business"; a filter with only one kind of person has nothing to choose.
  const kinds = useMemo(() => ({
    tiers: new Set((cards ?? []).map((c) => c.tier).filter(Boolean)),
    sides: new Set((cards ?? []).map((c) => c.side).filter(Boolean)),
  }), [cards]);
  const allTiers = kinds.tiers.size === 1 ? (kinds.tiers.has('leader') ? 'Leaders' : 'Individual contributors') : 'All levels';
  const allSides = kinds.sides.size === 1 ? (kinds.sides.has('technical') ? 'Technical' : 'Business') : 'Technical and business';
  const shown = useMemo(() => (cards ?? []).filter((c) => (!picks.length || picks.includes(c.account))
    && (!tier || c.tier === tier) && (!side || c.side === side)
    && (!term || `${c.name} ${c.title ?? ''} ${c.account} ${c.email}`.toLowerCase().includes(term.toLowerCase()))), [cards, picks, tier, side, term]);
  const counts = useMemo(() => {
    const n: Record<string, number> = {};
    for (const c of shown) n[c.stage] = (n[c.stage] ?? 0) + 1;
    return n;
  }, [shown]);
  if (error) return <ErrorNote error={error} />;
  if (!data) return <Loader messages={['Loading the board']} />;
  const cols = [...data.stages, ...(data.counts.stopped ? [{ id: 'stopped', name: 'Stopped' }] : [])];
  return (
    <>
      <div className="filters-bar">
        <div className="row tight">
          <MultiSelect label="Accounts" all={`All accounts (${accounts.length})`} options={accounts} value={picks} onChange={setAccounts} />
          <select aria-label="Level" value={tier} disabled={kinds.tiers.size < 2 && !tier} onChange={(e) => setTier(e.target.value)}>
            <option value="">{allTiers}</option>
            <option value="leader">Leaders</option>
            <option value="ic">Individual contributors</option>
          </select>
          <select aria-label="Technical or business" value={side} disabled={kinds.sides.size < 2 && !side} onChange={(e) => setSide(e.target.value)}>
            <option value="">{allSides}</option>
            <option value="technical">Technical</option>
            <option value="business">Business</option>
          </select>
          <input placeholder="Search name, title or account" value={term} onChange={(e) => setTerm(e.target.value)} style={{ minWidth: 240 }} />
          {(picks.length > 0 || tier || side || term) && (
            <button className="link small" onClick={() => { setAccounts([]); setTier(''); setSide(''); setTerm(''); }}>Clear filters</button>
          )}
        </div>
      </div>
      {picked.size === 0 && (
        <p className="muted small board-hint">Click someone for their details. Tick the box on a card (or ⌘-click) to select several and move them.</p>
      )}
      {picked.size > 0 && (
        <div className="bulk row">
          <span>{picked.size} selected, move to</span>
          <select aria-label="Move to stage" defaultValue="" onChange={(e) => e.target.value && move.mutate({ emails: [...picked], stage: e.target.value })}>
            <option value="">Choose a stage</option>
            {data.stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <button onClick={() => setPicked(new Set())}>Clear</button>
        </div>
      )}
      <ErrorNote error={move.error} />
      <div className={`board ${picked.size ? 'picking' : ''}`}>
        {cols.map((s) => {
          const droppable = s.id !== 'stopped' && data.stages.some((x) => x.id === s.id);
          return (
          <div key={s.id} className={`bcol ${s.id === 'stopped' ? 'stopped' : ''} ${over === s.id ? 'drop-over' : ''}`}
            onDragOver={(e) => { if (droppable && dragging) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setOver(s.id); } }}
            onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(null); }}
            onDrop={(e) => {
              e.preventDefault();
              setOver(null);
              const emails = (dragging ?? []).filter((em) => data.cards.find((c) => c.email === em)?.stage !== s.id);
              if (droppable && emails.length) move.mutate({ emails, stage: s.id });
              setDragging(null);
            }}>
            <div className="bcol-head row spread"><b>{s.name}</b><span className="muted small">{(counts[s.id] ?? 0).toLocaleString()}</span></div>
            <div className="bcol-body">
              {shown.filter((c) => c.stage === s.id).slice(0, more[s.id] ?? PAGE).map((c) => {
                const on = picked.has(c.email);
                return (
                  <div key={c.email} className={`bcard ${on ? 'picked' : ''} ${dragging?.includes(c.email) ? 'dragging' : ''}`} role="button" tabIndex={0}
                    aria-label={`${c.name}: open details`}
                    style={on ? { borderColor: 'var(--accent)', boxShadow: '0 0 0 2px #bfe6f7' } : undefined}
                    draggable onDragStart={(e) => {
                      e.dataTransfer.setData('text/plain', c.email);
                      e.dataTransfer.effectAllowed = 'move';
                      setDragging(on ? [...picked] : [c.email]);
                    }}
                    onDragEnd={() => { setDragging(null); setOver(null); }}
                    onClick={(e) => (e.metaKey || e.ctrlKey || e.shiftKey ? toggle(c.email) : setOpen({ email: c.email, name: c.name }))}
                    onKeyDown={(e) => {
                      if (e.target !== e.currentTarget) return;
                      if (e.key === 'Enter') setOpen({ email: c.email, name: c.name });
                      if (e.key === ' ') { e.preventDefault(); toggle(c.email); }
                    }}>
                    <input type="checkbox" className="bcard-check" checked={on} aria-label={`Select ${c.name}`}
                      onClick={(e) => e.stopPropagation()} onChange={() => toggle(c.email)} />
                    <b className="ellip" style={{ display: 'block' }}>{c.name}</b>
                    <div className="small muted ellip">{c.title}{c.title && c.account ? ' | ' : ''}{c.account}</div>
                    <div className="row tight" style={{ marginTop: 4 }}>
                      {c.stopped && <span className="pill bad">{c.stopped}</span>}
                      {c.auto_reply && <span className="pill warn">Auto-reply</span>}
                      {c.queued && <span className="pill info">Queued</span>}
                      {c.days !== null && <span className="small muted">{c.days}d</span>}
                    </div>
                  </div>
                );
              })}
              {!counts[s.id] && <div className="bempty small muted">Nobody here</div>}
              {(counts[s.id] ?? 0) > (more[s.id] ?? PAGE) && (
                <button className="link small bmore" onClick={() => setMore({ ...more, [s.id]: (more[s.id] ?? PAGE) + PAGE })}>
                  Show {Math.min(PAGE, (counts[s.id] ?? 0) - (more[s.id] ?? PAGE))} more of {(counts[s.id] ?? 0).toLocaleString()}
                </button>
              )}
            </div>
          </div>
          );
        })}
      </div>
      {open && <PersonDrawerByEmail email={open.email} name={open.name} onClose={() => setOpen(null)} />}
    </>
  );
}
