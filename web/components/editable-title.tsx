'use client';

import { useRef, useState, type KeyboardEvent } from 'react';

/**
 * A page title you can rename in place. Double-click it (or press Enter or F2 on it) to edit; click
 * away or press Enter to save, Esc to cancel. Saving is the caller's job and shows at once: the
 * caller puts the new name on screen right away and puts the old one back if the save fails.
 */
export function EditableTitle({ value, onSave, max, error, label = 'name' }: {
  value: string; onSave: (next: string) => void; max: number; error?: Error | null; label?: string;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const cancelled = useRef(false);

  const start = () => { setDraft(value); cancelled.current = false; setEditing(true); };
  const finish = () => {
    setEditing(false);
    const next = draft.replace(/\s+/g, ' ').trim();
    if (!cancelled.current && next && next !== value) onSave(next);
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') e.currentTarget.blur();
    if (e.key === 'Escape') { cancelled.current = true; e.currentTarget.blur(); }
  };

  return (
    <>
      {editing ? (
        <input className="title-edit" autoFocus value={draft} maxLength={max} aria-label={`Campaign ${label}`}
          onChange={(e) => setDraft(e.target.value)} onBlur={finish} onKeyDown={onKey}
          onFocus={(e) => e.currentTarget.select()} />
      ) : (
        <h1 className="title-editable" tabIndex={0} title="Double-click to rename" onDoubleClick={start}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === 'F2') { e.preventDefault(); start(); } }}>{value}</h1>
      )}
      {error && !editing && <div className="small bad" role="alert">Couldn&apos;t rename: {error.message}. The old name is back.</div>}
    </>
  );
}
