import { describe, expect, it } from 'vitest';
import { levelOf, relationship, RELATIONSHIPS, sideOf } from '@/lib/contacts';

describe('contacts', () => {
  it('has exactly three relationships', () => {
    expect(RELATIONSHIPS.map((r) => r.label)).toEqual(['No contact', 'Engaged', 'Met virtually', 'Met in person', 'Close / champion']);
  });

  it('a human reply or logged outcome makes someone Friendly; your choice wins, including moving down', () => {
    expect(relationship({ replied: false, outcome: false })).toBe('none');
    expect(relationship({ replied: true, outcome: false })).toBe('friendly');
    expect(relationship({ replied: false, outcome: true })).toBe('friendly');
    expect(relationship({ replied: false, outcome: false }, 'champion')).toBe('champion');
    expect(relationship({ replied: true, outcome: true }, 'none')).toBe('none');
    expect(relationship({ replied: true, outcome: false }, 'best friend')).toBe('friendly');
  });

  it('groups by level and side like the audience rules', () => {
    expect([levelOf('CxO / Founder'), levelOf('VP'), levelOf('Director / Head of'), levelOf('Manager'), levelOf('IC'), levelOf(null)]).toEqual([0, 1, 2, 3, 4, 4]);
    expect(sideOf(false, 'Engineer')).toBe('Technical');
    expect(sideOf(false, 'Finance')).toBe('Business');
    expect(sideOf(false, 'Unknown')).toBe('Not sure');
  });
});

describe('stageOf', () => {
  const base = { sent: false, replied: false, outcomes: new Set<string>(), stopped: false };
  it('goes as far as what happened, and your pick wins', async () => {
    const { stageOf } = await import('@/lib/contacts');
    expect(stageOf(base)).toBe('new');
    expect(stageOf({ ...base, sent: true })).toBe('emailed');
    expect(stageOf({ ...base, sent: true, replied: true })).toBe('replied');
    expect(stageOf({ ...base, sent: true, outcomes: new Set(['meeting']) })).toBe('meeting');
    expect(stageOf({ ...base, outcomes: new Set(['meeting', 'opportunity']) })).toBe('opportunity');
    expect(stageOf({ ...base, sent: true, stopped: true })).toBe('stopped');
    expect(stageOf({ ...base, stopped: true, outcomes: new Set(['meeting']) })).toBe('meeting');
    expect(stageOf({ ...base, sent: true }, 'meeting')).toBe('meeting');
    expect(stageOf({ ...base, sent: true }, 'nonsense')).toBe('emailed');
  });
});
