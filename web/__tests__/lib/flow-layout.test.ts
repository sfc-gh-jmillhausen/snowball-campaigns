import { describe, expect, it } from 'vitest';
import { flow } from '@/lib/flow-layout';

const tiles = ['a', 'b', 'c', 'd', 'e', 'f'].map((i, n) => ({ i, x: n * 2, y: 0, w: 2, h: 2 }));
const cards = [{ i: 'replies', x: 0, y: 2, w: 6, h: 9 }, { i: 'quiet', x: 6, y: 2, w: 6, h: 9 }];
const at = (l: ReturnType<typeof flow>) => Object.fromEntries(l.map((x) => [x.i, [x.x, x.y]]));

describe('flow', () => {
  it('keeps the default layout as it is', () => {
    expect(at(flow([...tiles, ...cards], 12))).toEqual(at([...tiles, ...cards]));
  });

  it('dropping a tile on the first spot slides the others right, no gaps', () => {
    const moved = tiles.map((t) => (t.i === 'f' ? { ...t, x: 0, moved: true } : t));
    const out = at(flow([...moved, ...cards], 12));
    expect(out).toMatchObject({ f: [0, 0], a: [2, 0], b: [4, 0], c: [6, 0], d: [8, 0], e: [10, 0] });
    expect(out.replies).toEqual([0, 2]);
  });

  it('a wider tile pushes the last one onto the next row instead of overlapping', () => {
    const wide = tiles.map((t) => (t.i === 'a' ? { ...t, w: 4 } : t));
    const out = flow([...wide, ...cards], 12);
    const cells = new Set<string>();
    for (const x of out) for (let r = x.y; r < x.y + x.h; r++) for (let c = x.x; c < x.x + x.w; c++) {
      expect(cells.has(`${r},${c}`)).toBe(false);
      cells.add(`${r},${c}`);
    }
    expect(at(out).f).toEqual([0, 2]);
  });

  it('a short tile wraps under a tall card rather than on top of it', () => {
    const out = at(flow([{ i: 'tall', x: 0, y: 0, w: 6, h: 9 }, { i: 'big', x: 6, y: 0, w: 6, h: 4 }, { i: 't', x: 0, y: 1, w: 6, h: 2 }], 12));
    expect(out.t).toEqual([6, 4]);
  });
});
