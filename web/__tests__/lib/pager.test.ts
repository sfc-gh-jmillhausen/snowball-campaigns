import { describe, expect, it } from 'vitest';
import { pageList } from '@/components/pager';

describe('pageList', () => {
  it('shows every page when there are few', () => {
    expect(pageList(0, 1)).toEqual([0]);
    expect(pageList(1, 3)).toEqual([0, 1, 2]);
  });

  it('keeps the first, last and neighbours, with gaps between', () => {
    expect(pageList(0, 10)).toEqual([0, 1, null, 9]);
    expect(pageList(5, 10)).toEqual([0, null, 4, 5, 6, null, 9]);
    expect(pageList(9, 10)).toEqual([0, null, 8, 9]);
    expect(pageList(2, 10)).toEqual([0, 1, 2, 3, null, 9]);
  });
});
