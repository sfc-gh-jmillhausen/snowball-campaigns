import { describe, expect, it } from 'vitest';
import { clampLimits } from '@/lib/limits';
import { newSpec, slug, validate } from '@/lib/spec';
import { parseSource } from '@/lib/history';

describe('limits only get stricter', () => {
  it('clamps looser values to the floors and ceilings', () => {
    expect(clampLimits({ campaign_gap_days: 7, max_followups: 9, daily_cap: 5000, followup_gap_business_days: 1 }))
      .toMatchObject({ campaign_gap_days: 21, max_followups: 3, daily_cap: 1000, followup_gap_business_days: 3 });
  });
  it('keeps stricter values', () => {
    expect(clampLimits({ campaign_gap_days: 35, daily_cap: 100 })).toMatchObject({ campaign_gap_days: 35, daily_cap: 100 });
  });
  it('caps people per account at 25, since more is looser', () => {
    expect(clampLimits({ max_per_account: 300 }).max_per_account).toBe(25);
    expect(clampLimits({ max_per_account: 10 }).max_per_account).toBe(10);
  });
  it('defaults junk', () => {
    expect(clampLimits({ daily_cap: 'lots' })).toMatchObject({ daily_cap: 300, max_per_account: 25 });
  });
});

describe('spec', () => {
  it('slugs like the Python kit', () => {
    expect(slug('Dec 9 Holidata, LA!', new Date(2026, 11, 3))).toBe('2026-12-dec-9-holidata-la');
  });
  it('flags what is missing in plain words', () => {
    const s = newSpec('Holidata', 'event', ['Avery Owner'], clampLimits({}));
    expect(validate(s, clampLimits({}))).toEqual(['Add the event name and date', 'Write the first email']);
    s.followups = [{ after_business_days: 1, variants: {} }];
    expect(validate(s, clampLimits({}), false)).toContain('Follow-up 1: wait at least 3 business days');
  });
});

describe('source ids', () => {
  it('reads kit and imported sources', () => {
    expect(parseSource('camp:2026-12-x:2:003ABC')).toMatchObject({ campaign: '2026-12-x', step: 2, person: '003ABC' });
    expect(parseSource('snowball:abc:manual:sfdc-0031234567890ABCDE', [{ prefix: 'snowball:abc:manual:sfdc-', campaign: 'old', step: 1 }]))
      .toMatchObject({ kind: 'import', campaign: 'old', step: 1 });
    expect(parseSource('camp:x:1:p:cancelled:1').kind).toBe('other');
  });
});
