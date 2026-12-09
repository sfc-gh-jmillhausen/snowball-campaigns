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
  const move = useMutation({
    mutationFn: (stage: string) => api(`/api/campaigns/${id}/board`, { body: { emails: [...picked], stage } }),
    onSuccess: () => { setPicked(new Set()); qc.invalidateQueries({ queryKey: ['board', id] }); },
  });
  if (error) return <ErrorNote error={error} />;
  if (!data) return <Loader messages={['Loading the board']} />;
  const max = Math.max(1, ...data.stages.map((s) => data.counts[s.id] ?? 0));
  const cols = [...data.stages, ...(data.counts.stopped ? [{ id: 'stopped', name: 'Stopped' }] : [])];
  return (
    <>
      <div className="funnel" style={{ maxWidth: 520 }}>
        {data.stages.map((s) => (
          <div key={s.id} className="funnel-row" title={`${s.name}: ${data.counts[s.id] ?? 0}`}>
            <span className="small muted">{s.name}</span>
            <span className="funnel-bar"><i style={{ width: `${Math.round((100 * (data.counts[s.id] ?? 0)) / max)}%` }} /></span>
            <span className="small">{data.counts[s.id] ?? 0}</span>
          </div>
        ))}
      </div>
      <p className="muted small">Stages fill in on their own from sends and replies. Move someone to Meeting set or Opportunity when it happens; it counts in your results.</p>
      {picked.size > 0 && (
        <div className="bulk row">
          <span>{picked.size} selected, move to</span>
          <select aria-label="Move to stage" defaultValue="" onChange={(e) => e.target.value && move.mutate(e.target.value)}>
            <option value="">Choose a stage</option>
            {data.stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <button onClick={() => setPicked(new Set())}>Clear</button>
        </div>
      )}
      <ErrorNote error={move.error} />
      <div className="board">
        {cols.map((s) => (
          <div key={s.id} className={`bcol ${s.id === 'stopped' ? 'stopped' : ''}`}>
            <div className="bcol-head row spread"><b>{s.name}</b><span className="muted small">{data.counts[s.id] ?? 0}</span></div>
            <div className="bcol-body">
              {data.cards.filter((c) => c.stage === s.id).slice(0, 150).map((c) => {
                const on = picked.has(c.email);
                return (
                  <div key={c.email} className="bcard" role="button" tabIndex={0} aria-pressed={on}
                    style={on ? { borderColor: 'var(--accent)', boxShadow: '0 0 0 2px #bfe6f7' } : undefined}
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
        ))}
      </div>
    </>
  );
}
