'use client';

import { Loader } from '@/components/loader';
import { ErrorNote } from '@/components/shell';
import { api } from '@/lib/client';
import type { Card } from '@/lib/board';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

type Board = { stages: { id: string; name: string }[]; cards: Card[]; counts: Record<string, number> };

export function PipelineTab({ id }: { id: string }) {
  const qc = useQueryClient();
  const { data, error } = useQuery({ queryKey: ['board', id], queryFn: () => api<Board>(`/api/campaigns/${id}/board`), refetchInterval: 60_000 });
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [dragging, setDragging] = useState<string[] | null>(null);
  const [over, setOver] = useState<string | null>(null);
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
  if (error) return <ErrorNote error={error} />;
  if (!data) return <Loader messages={['Loading the board']} />;
  const cols = [...data.stages, ...(data.counts.stopped ? [{ id: 'stopped', name: 'Stopped' }] : [])];
  return (
    <>
      <p className="muted small">Stages fill in on their own from sends and replies. Drag someone to Meeting set or Opportunity when it happens (select several to move them together); it counts in your results.</p>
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
      <div className="board">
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
            <div className="bcol-head row spread"><b>{s.name}</b><span className="muted small">{data.counts[s.id] ?? 0}</span></div>
            <div className="bcol-body">
              {data.cards.filter((c) => c.stage === s.id).slice(0, 150).map((c) => {
                const on = picked.has(c.email);
                return (
                  <div key={c.email} className={`bcard ${dragging?.includes(c.email) ? 'dragging' : ''}`} role="button" tabIndex={0} aria-pressed={on}
                    style={on ? { borderColor: 'var(--accent)', boxShadow: '0 0 0 2px #bfe6f7' } : undefined}
                    draggable onDragStart={(e) => {
                      e.dataTransfer.setData('text/plain', c.email);
                      e.dataTransfer.effectAllowed = 'move';
                      setDragging(on ? [...picked] : [c.email]);
                    }}
                    onDragEnd={() => { setDragging(null); setOver(null); }}
                    onClick={() => setPicked((p) => { const n = new Set(p); if (n.has(c.email)) n.delete(c.email); else n.add(c.email); return n; })}>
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
              {(data.counts[s.id] ?? 0) === 0 && <div className="bempty small muted">Nobody here</div>}
            </div>
          </div>
          );
        })}
      </div>
    </>
  );
}
