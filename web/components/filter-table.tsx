'use client';

import type React from 'react';
import { useMemo, useState } from 'react';
import { usePaged } from '@/components/pager';

export type Col<T> = {
  key: string;
  label: string;
  value: (row: T) => string;
  /** text: type to search; pick: dropdown of the values in this column, with counts; none: no filter. */
  filter: 'text' | 'pick' | 'none';
  cell?: (row: T) => React.ReactNode;
};

/** A table with a quick filter under every column header, one page at a time. */
export function FilterTable<T>({ rows, cols, rowKey, pageSize = 25, onRow }: {
  rows: T[]; cols: Col<T>[]; rowKey: (row: T) => string; pageSize?: number; onRow?: (row: T) => void;
}) {
  const [f, setFilters] = useState<Record<string, string>>({});
  const setF = (next: Record<string, string>) => setFilters(next);
  const options = useMemo(() => Object.fromEntries(cols.filter((c) => c.filter === 'pick').map((c) => {
    const counts = new Map<string, number>();
    for (const r of rows) counts.set(c.value(r), (counts.get(c.value(r)) ?? 0) + 1);
    return [c.key, [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 200)];
  })), [rows, cols]);
  const shown = useMemo(() => rows.filter((r) => cols.every((c) => {
    const want = f[c.key];
    if (!want || c.filter === 'none') return true;
    const v = c.value(r);
    return c.filter === 'pick' ? v === want : v.toLowerCase().includes(want.toLowerCase());
  })), [rows, cols, f]);
  const active = Object.values(f).some(Boolean);
  const paged = usePaged(shown, { size: pageSize, reset: JSON.stringify(f) });
  return (
    <>
      {paged.anchor}
      <table className="filter-table">
        <thead>
          <tr>{cols.map((c) => <th key={c.key}>{c.label}</th>)}</tr>
          <tr className="filters">
            {cols.map((c) => (
              <th key={c.key}>
                {c.filter === 'none' ? null : c.filter === 'text' ? (
                  <input aria-label={`Filter ${c.label}`} placeholder="Filter" value={f[c.key] ?? ''}
                    onChange={(e) => setF({ ...f, [c.key]: e.target.value })} />
                ) : (
                  <select aria-label={`Filter ${c.label}`} value={f[c.key] ?? ''} onChange={(e) => setF({ ...f, [c.key]: e.target.value })}>
                    <option value="">All</option>
                    {(options[c.key] ?? []).map(([v, n]) => <option key={v} value={v}>{v || '(blank)'} ({n})</option>)}
                  </select>
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {paged.rows.map((r) => (
            <tr key={rowKey(r)} onClick={onRow ? () => onRow(r) : undefined} style={onRow ? { cursor: 'pointer' } : undefined}>
              {cols.map((c) => <td key={c.key}>{c.cell ? c.cell(r) : c.value(r)}</td>)}
            </tr>
          ))}
          {!shown.length && <tr><td colSpan={cols.length} className="muted">Nobody matches these filters.</td></tr>}
        </tbody>
      </table>
      {paged.pager(<>
        {active ? ` (filtered from ${rows.length.toLocaleString()})` : ''}
        {active && <> <button className="link" onClick={() => setF({})}>Clear filters</button></>}
      </>)}
    </>
  );
}
