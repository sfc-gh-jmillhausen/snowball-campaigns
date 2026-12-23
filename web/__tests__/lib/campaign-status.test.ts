import { describe, expect, it } from 'vitest';
import { campaignStatus } from '@/lib/campaign-status';
import { cleanName, MAX_NAME } from '@/lib/spec';

describe('campaign status', () => {
  it('is a draft until something is approved', () => {
    expect(campaignStatus({ emailed: 0, queued: 0 })).toBe('draft');
  });
  it('is sending once approved, even before the first email lands', () => {
    expect(campaignStatus({ emailed: 0, queued: 0 }, true)).toBe('sending');
    expect(campaignStatus({ emailed: 12, queued: 30 })).toBe('sending');
  });
  it('is sent once everything approved has gone', () => {
    expect(campaignStatus({ emailed: 42, queued: 0 })).toBe('sent');
  });
});

describe('campaign names', () => {
  it('tidies spaces and drops control characters', () => {
    expect(cleanName('  Compute\tit   once\n')).toBe('Compute it once');
  });
  it('refuses empty or too-long names', () => {
    expect(cleanName('   ')).toBe('');
    expect(cleanName('x'.repeat(MAX_NAME + 1))).toBe('');
    expect(cleanName('x'.repeat(MAX_NAME))).toHaveLength(MAX_NAME);
  });
});
