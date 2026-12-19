import type { Compactor, Layout, LayoutItem } from 'react-grid-layout';

/**
 * Lays cards out in reading order, like words in a paragraph: each card takes the first spot after the
 * previous one where it fits, wrapping to the next free row. Dropping a card between two others slides
 * the rest along instead of pushing one card down and leaving a hole. Unlike the library's wrap
 * compactor, cards can be different heights.
 */
export function flow(layout: Layout, cols: number): LayoutItem[] {
  // Reading order; a card just dropped on another's spot goes in front of it.
  const order = [...layout].sort((a, b) => a.y - b.y || a.x - b.x || Number(!!b.moved) - Number(!!a.moved));
  const taken: boolean[][] = [];
  const free = (x: number, y: number, w: number, h: number) => {
    for (let r = y; r < y + h; r++) for (let c = x; c < x + w; c++) if (taken[r]?.[c]) return false;
    return true;
  };
  const placed = new Map<string, LayoutItem>();
  let row = 0, col = 0;
  for (const item of order) {
    const w = Math.min(item.w, cols);
    while (!(col + w <= cols && free(col, row, w, item.h))) {
      col += 1;
      if (col + w > cols) { col = 0; row += 1; }
    }
    for (let r = row; r < row + item.h; r++) for (let c = col; c < col + w; c++) (taken[r] ??= [])[c] = true;
    placed.set(item.i, { ...item, x: col, y: row, w, moved: false });
    col += w;
  }
  return layout.map((item) => placed.get(item.i)!);
}

// "wrap" makes the grid shift cards sideways while one is dragged over them.
export const flowCompactor: Compactor = { type: 'wrap', allowOverlap: false, compact: flow };
