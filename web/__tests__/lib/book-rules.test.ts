import { describe, expect, it } from 'vitest';
import { assignedBook } from '@/lib/book-rules';

describe('books come only from Salesforce', () => {
  const assigned = new Set(['Owner One', 'Owner Two']);

  it('keeps only books Salesforce assigns you', () => {
    expect(assignedBook(['Owner One', 'Someone Else'], assigned)).toEqual(['Owner One']);
  });

  it('lets you drop a book but never add one', () => {
    expect(assignedBook(['Owner Two'], assigned)).toEqual(['Owner Two']);
    expect(assignedBook(['Someone Else'], assigned)).toEqual([]);
  });

  it('trims, dedupes and ignores blanks', () => {
    expect(assignedBook([' Owner One ', 'Owner One', ''], assigned)).toEqual(['Owner One']);
  });
});
