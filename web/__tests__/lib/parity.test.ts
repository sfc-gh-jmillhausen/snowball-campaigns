import { describe, expect, it } from 'vitest';
import fixture from '../fixtures/parity.json';
import { contentHash } from '@/lib/hash';
import { checkMessage } from '@/lib/lint';
import { render } from '@/lib/render';
import type { Spec } from '@/lib/spec';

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
