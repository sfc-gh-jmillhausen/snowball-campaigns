'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';

const SIZES = [25, 50, 100];

/** Page numbers to show: always the first and last, the current one and its neighbours, gaps as null. */
export function pageList(at: number, pages: number): (number | null)[] {
  const keep = new Set([0, pages - 1, at - 1, at, at + 1].filter((n) => n >= 0 && n < pages));
  const out: (number | null)[] = [];
  let last = -1;
  for (const n of [...keep].sort((a, b) => a - b)) {
    if (n - last > 1) out.push(null);
    out.push(n);
    last = n;
  }
  return out;
}

/** One page of rows and the pager that moves through them. Goes back to the first page when `reset`
 *  changes (a new filter or search), and scrolls the list back into view when you change page. */
export function usePaged<T>(rows: T[], { size: initial = 25, reset = '' }: { size?: number; reset?: unknown } = {}) {
  const [size, setSize] = useState(initial);
  const [page, setPage] = useState(0);
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => setPage(0), [reset, rows.length, size]);
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const at = Math.min(page, pages - 1);
  const from = at * size;
  const go = (n: number) => { setPage(n); top.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); };
  const pager = (extra?: ReactNode) => (
    <div className="row spread muted small pager">
      <span>
        {rows.length ? `${(from + 1).toLocaleString()}–${Math.min(from + size, rows.length).toLocaleString()} of ${rows.length.toLocaleString()}` : 'None'}
        {extra}
      </span>
      {rows.length > SIZES[0] && (
        <span className="row tight">
          {pages > 1 && (
            <nav className="pages" aria-label="Pages">
              <button disabled={at === 0} onClick={() => go(at - 1)} aria-label="Previous page">‹</button>
              {pageList(at, pages).map((n, i) => n === null
                ? <span key={`gap${i}`} className="muted">…</span>
                : <button key={n} className={n === at ? 'on' : ''} aria-current={n === at ? 'page' : undefined} onClick={() => go(n)}>{n + 1}</button>)}
              <button disabled={at >= pages - 1} onClick={() => go(at + 1)} aria-label="Next page">›</button>
            </nav>
          )}
          <select aria-label="Rows per page" value={size} onChange={(e) => setSize(Number(e.target.value))}>
            {SIZES.map((n) => <option key={n} value={n}>{n} per page</option>)}
          </select>
        </span>
      )}
    </div>
  );
  return { rows: rows.slice(from, from + size), pager, anchor: <div ref={top} aria-hidden /> };
}
