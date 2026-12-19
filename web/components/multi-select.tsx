'use client';

import { useEffect, useMemo, useRef, useState } from 'react';

export type Option = { id: string; name: string; n: number };

/** A dropdown that looks like the other filter selects but lets you tick several options, with a search
 *  box for long lists. Nothing ticked means all. */
export function MultiSelect({ label, all, options, value, onChange }: {
  label: string; all: string; options: Option[]; value: string[]; onChange: (v: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState('');
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', esc); };
  }, [open]);
  const picked = new Set(value);
  const shown = useMemo(() => options.filter((o) => !term || o.name.toLowerCase().includes(term.toLowerCase())), [options, term]);
  const names = options.filter((o) => picked.has(o.id)).map((o) => o.name);
  const text = !names.length ? all : names.length === 1 ? names[0] : `${names.length} accounts`;
  const toggle = (id: string) => onChange(picked.has(id) ? value.filter((v) => v !== id) : [...value, id]);
  return (
    <div className="ms" ref={box}>
      <button type="button" className={`ms-btn ${names.length ? 'on' : ''}`} aria-label={label} aria-haspopup="listbox" aria-expanded={open}
        title={names.length > 1 ? names.join(', ') : undefined} onClick={() => setOpen((o) => !o)}>
        <span className="ellip">{text}</span>
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>
      </button>
      {open && (
        <div className="ms-pop" role="listbox" aria-multiselectable="true" aria-label={label}>
          {options.length > 8 && <input autoFocus placeholder="Search accounts" value={term} onChange={(e) => setTerm(e.target.value)} />}
          <div className="ms-list">
            {shown.map((o) => (
              <label key={o.id} className="ms-opt" role="option" aria-selected={picked.has(o.id)}>
                <input type="checkbox" checked={picked.has(o.id)} onChange={() => toggle(o.id)} />
                <span className="grow ellip">{o.name}</span>
                <span className="muted small">{o.n.toLocaleString()}</span>
              </label>
            ))}
            {!shown.length && <div className="muted small ms-none">No matches</div>}
          </div>
          {value.length > 0 && <button type="button" className="link small" onClick={() => onChange([])}>Clear</button>}
        </div>
      )}
    </div>
  );
}
