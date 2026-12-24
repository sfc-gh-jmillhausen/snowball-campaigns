import { describe, expect, it } from 'vitest';
import fixture from '../fixtures/parity.json';
import { contentHash } from '@/lib/hash';
import { checkMessage } from '@/lib/lint';
import { render } from '@/lib/render';
import { variantFor, type Spec } from '@/lib/spec';

// Cases come from the Python kit (scripts/parity_fixture.py): the sender renders real emails in
// Python, so the previews, copy checks and test-result matching here must agree with it exactly.
type Case = { spec: Spec; step: number; key: string; first: string; account: string | null; subject: string; text: string;
  html: string; lint: [string, string][]; hash: string | null };
const cases = fixture.cases as unknown as Case[];

describe('render matches Python', () => {
  it.each(cases.map((c, i) => [i, c] as const))('case %i', (_i, c) => {
    const r = render(c.spec, c.step, c.key, c.first, fixture.profile, { account: c.account });
    expect(r.subject).toBe(c.subject);
    expect(r.text).toBe(c.text);
    expect(r.html).toBe(c.html);
  });
});

describe('copy lint matches Python', () => {
  it.each(cases.map((c, i) => [i, c] as const))('case %i', (_i, c) => {
    expect(checkMessage(c.subject, c.text, c.html)).toEqual(c.lint);
  });
});

describe('copy hash matches Python', () => {
  it.each(cases.filter((c) => c.hash).map((c, i) => [i, c] as const))('case %i', (_i, c) => {
    expect(contentHash(c.spec, c.step, c.key, fixture.profile)).toBe(c.hash);
  });
});

describe('links in the brief versus the email', () => {
  it('does not send a product update source link', () => {
    const example = cases.find((c) => c.spec.id === '2026-12-product-news' && c.step === 1);
    expect(example).toBeDefined();
    expect(example!.spec.links).toHaveLength(1);
    expect(example!.text).not.toContain('https://');
    expect(example!.html).not.toContain('href=');
  });

  it('still includes the registration link in an event invitation', () => {
    const invite = cases.find((c) => c.spec.type === 'event' && c.step === 1);
    expect(invite!.html).toContain('href=');
    const eventOnly = cases.find((c) => c.spec.id === '2026-12-event-registration-only' && c.step === 1);
    expect(eventOnly!.text).toContain('Register: https://events.snowflake.com/workshop');
    expect(eventOnly!.html).toContain('href="https://events.snowflake.com/workshop"');
  });
});

describe('account-aware copy parity', () => {
  it('routes two accounts with the same role to different rendered and hashed emails', () => {
    const spec = cases.find((c) => c.spec.id === '2026-12-account-pilot')!.spec;
    const one = variantFor(spec, '001000000000001AAA', 'ic', 'technical')!;
    const two = variantFor(spec, '001000000000002AAA', 'ic', 'technical')!;
    expect(one).not.toBe(two);
    expect(variantFor(spec, '001000000000003AAA', 'ic', 'technical')).toBeNull();
    expect(variantFor({ ...spec, account_variants: undefined }, '001000000000003AAA', 'ic', 'technical')).toBeNull();
    expect(render(spec, 1, one, 'Alex', fixture.profile).subject).toBe('Reporting at one account');
    expect(render(spec, 1, two, 'Alex', fixture.profile).subject).toBe('Reporting at another account');
    expect(contentHash(spec, 1, one, fixture.profile)).not.toBe(contentHash(spec, 1, two, fixture.profile));
    const changed = { ...spec, account_variants: { ...spec.account_variants, '001000000000001AAA': { ic_technical: two } } };
    expect(contentHash(spec, 1, one, fixture.profile)).not.toBe(contentHash(changed, 1, one, fixture.profile));
  });
});
