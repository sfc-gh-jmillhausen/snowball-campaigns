import { describe, expect, it } from 'vitest';
import { clampLimits } from '@/lib/limits';
import { newSpec, slug, validate, variantFor } from '@/lib/spec';
import { parseSource } from '@/lib/history';

describe('limits only get stricter', () => {
  it('clamps looser values to the floors and ceilings', () => {
    expect(clampLimits({ campaign_gap_days: 7, max_followups: 9, daily_cap: 5000, followup_gap_business_days: 1 }))
      .toMatchObject({ campaign_gap_days: 21, max_followups: 3, daily_cap: 1000, followup_gap_business_days: 3 });
  });
  it('keeps stricter values', () => {
    expect(clampLimits({ campaign_gap_days: 35, daily_cap: 100 })).toMatchObject({ campaign_gap_days: 35, daily_cap: 100 });
  });
  it('keeps the people-per-account limit you set', () => {
    expect(clampLimits({ max_per_account: 300 }).max_per_account).toBe(300);
  });
  it('defaults junk', () => {
    expect(clampLimits({ daily_cap: 'lots' })).toMatchObject({ daily_cap: 300, max_per_account: 25 });
  });
});

describe('spec', () => {
  it('maps an account to a specific version before persona fallback', () => {
    const spec = newSpec('Feature', 'update', ['Avery Owner'], clampLimits({}));
    spec.variants = {
      ic_technical: { subject: 'Role copy', paragraphs: ['Role message'] },
      account_001000000000001AAA_ic_technical: { subject: 'Account copy', paragraphs: ['Account message'] },
    };
    spec.account_variants = { '001000000000001AAA': { ic_technical: 'account_001000000000001AAA_ic_technical' } };
    spec.audience.accounts = ['001000000000001AAA'];
    spec.audience.tiers = ['ic'];
    spec.links = [{ label: 'Source', url: 'https://docs.snowflake.com/example' }];
    expect(variantFor(spec, '001000000000001AAA', 'ic', 'technical')).toBe('account_001000000000001AAA_ic_technical');
    expect(variantFor(spec, '001000000000002AAA', 'ic', 'technical')).toBeNull();
    expect(variantFor({ ...spec, account_variants: undefined }, '001000000000002AAA', 'ic', 'technical')).toBe('ic_technical');
    expect(validate(spec, clampLimits({}))).not.toEqual(expect.arrayContaining([expect.stringContaining('account_variants')]));
    spec.account_variants = { 'not-an-id': { ic_technical: 'missing' } };
    expect(validate(spec, clampLimits({})).filter((p) => p.includes('account_variants'))).toHaveLength(4);
  });
  it('rejects links embedded in a source-only product update', () => {
    const spec = newSpec('News', 'update', ['Avery Owner'], clampLimits({}));
    spec.variants = { default: { subject: 'Product update', paragraphs: ['See https://docs.snowflake.com/updates'] } };
    expect(validate(spec, clampLimits({}))).toContain('Everyone else: source-only product updates cannot include links in the email');
  });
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
