import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { STAGES } from '@/lib/board';
import { CAMPAIGN_TYPES, normalType, typeLabel, typeProblems } from '@/lib/campaign-types';
import { clampLimits } from '@/lib/limits';
import { newSpec, validate } from '@/lib/spec';
import { emailCheck } from '@/lib/verify';

const root = join(__dirname, '..', '..', '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

describe('one definition of types and stages, shared with the kit and skills', () => {
  it('app copies match the kit byte for byte', () => {
    expect(read('web/lib/campaign-types.json')).toBe(read('src/snowball_campaigns/campaign_types.json'));
    expect(read('web/lib/board-stages.json')).toBe(read('src/snowball_campaigns/board_stages.json'));
  });

  it('skills name every type and every stage', () => {
    const build = read('skills/snowball-campaigns-build/SKILL.md');
    for (const t of CAMPAIGN_TYPES) expect(build).toContain(t.label);
    expect(build).toMatch(/default voice for \*\*every\*\* campaign.*heads-up/i);
    for (const instruction of ['event invites', 'event follow-ups', 'content shares', 'check-ins', 'meeting requests'])
      expect(build).toContain(instruction);
    expect(read('skills/snowball-campaigns-ideas/SKILL.md')).toMatch(/every chosen idea[\s\S]*?heads-up voice/i);
    const people = read('skills/snowball-campaigns-people/SKILL.md');
    for (const s of STAGES) expect(people).toContain(s.name);
    expect(people).toMatch(/stages are fixed/i);
  });

  it('exactly six stages and six types', () => {
    expect(STAGES.map((s) => s.name)).toEqual(['In queue', 'Emailed', 'Followed up', 'Replied', 'Meeting set', 'Opportunity']);
    expect(CAMPAIGN_TYPES.map((t) => t.id)).toEqual(['event', 'event_followup', 'update', 'content', 'checkin', 'meeting']);
  });

  it('legacy campaign reads as Content share and each type checks what it needs', () => {
    expect(normalType('campaign')).toBe('content');
    expect(typeLabel('campaign')).toBe('Content share');
    const s = newSpec('Winter update', 'update', ['Avery Owner'], clampLimits({}));
    expect(s.email_links).toBe(false);
    expect(typeProblems(s)).toEqual(['Add the public link this is about (https)']);
    s.links = [{ label: 'Docs', url: 'https://docs.snowflake.com/x' }];
    expect(typeProblems(s)).toEqual([]);
    const ev = newSpec('Holidata', 'event', ['Avery Owner'], clampLimits({}));
    expect(ev.email_links).toBe(true);
    ev.email_links = false;
    expect(validate(ev, clampLimits({}))).toContain('Event invitations need their registration link in the email');
    expect(typeProblems(ev)).toHaveLength(3);
  });
});

describe('address check wording', () => {
  it('uses the sender rule and never says "not checked"', () => {
    expect(emailCheck('valid', 3)).toBe('Verified');
    expect(emailCheck('catch-all', 3)).toBe('Risky (catch-all)');
    expect(emailCheck('valid', 120)).toBe('Checked before sending');
    expect(emailCheck(null, null)).toBe('Checked before sending');
    expect(emailCheck('invalid', 1)).toBe('Won’t send');
  });
});
