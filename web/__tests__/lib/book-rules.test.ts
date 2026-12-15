import { describe, expect, it } from 'vitest';
import { splitBook } from '@/lib/book-rules';

describe('splitBook', () => {
  const allowed = new Set(['Owner One']);

  it('keeps your own books and turns anyone else into a request', () => {
    expect(splitBook(['Owner One', 'Owner Two'], allowed, [])).toEqual({ keep: ['Owner One'], ask: ['Owner Two'] });
  });

  it('leaves books saved before the rule alone', () => {
    expect(splitBook(['Owner Two'], allowed, ['Owner Two'])).toEqual({ keep: ['Owner Two'], ask: [] });
  });

  it('trims, dedupes and ignores blanks', () => {
    expect(splitBook([' Owner One ', 'Owner One', ''], allowed, [])).toEqual({ keep: ['Owner One'], ask: [] });
  });
});
