import { describe, expect, it } from 'vitest';
import { typeProblems } from '@/lib/campaign-types';
import { connectPrompt } from '@/lib/client';
import { clampLimits } from '@/lib/limits';
import { newSpec, validate, type Spec } from '@/lib/spec';

const limits = clampLimits({});
const draft = (type: Spec['type']): Spec => {
  const s = newSpec('Winter note', type, ['Avery Owner'], limits);
  s.theme = 'Reconnecting after the holidays';
  s.variants = { default: { subject: 'Hello', paragraphs: ['Short note.'] } };
  return s;
};
const followup = (locked = false) => ({ after_business_days: 3, locked, variants: { default: { paragraphs: ['Bumping this.'] } } });

describe('follow-up limit per type (same rule as the kit)', () => {
  it('caps a Check-in at one follow-up', () => {
    const s = draft('checkin');
    s.followups = [followup(), followup()];
    expect(validate(s, limits)).toContain('2 follow-ups; the limit is 1 for Check-in');
    s.followups = [followup()];
    expect(validate(s, limits)).toEqual([]);
  });
  it('never counts follow-ups that already went out against the cap', () => {
    const s = draft('checkin');
    s.followups = [followup(true), followup(true)];
    expect(validate(s, limits).some((p) => p.includes('follow-ups; the limit'))).toBe(false);
  });
});

describe('event invites', () => {
  it('need the registration link in event.url', () => {
    const s = draft('event');
    s.event = { name: 'Data day', date: '2027-01-14', url: '' };
    expect(typeProblems(s)).toEqual(['Add the registration link (https)']);
    s.event.url = 'https://www.snowflake.com/events/';
    expect(typeProblems(s)).toEqual([]);
  });
});

describe('connect prompt', () => {
  const base = { email: 'avery.owner@snowflake.com', stateSchema: 'DB.SCHEMA', name: 'Avery Owner', role: 'SE',
    timezone: 'America/New_York', appUrl: 'https://snowball.example' };
  it('carries the book, role, time zone and app address, and opens in plain words', () => {
    const p = connectPrompt({ ...base, book: ['Contoso Owner', 'Fabrikam Owner'] });
    expect(p.split('\n')[0]).toBe('Set up Snowball on this Mac and connect my Gmail, then show me around and help me make my first campaign.');
    expect(p).toContain('My book in the app: Contoso Owner; Fabrikam Owner');
    expect(p).toContain('role SE');
    expect(p).toContain('time zone America/New_York');
    expect(p).toContain('App: https://snowball.example');
    expect(p).not.toMatch(/sender mode/i);
  });
  it('downloads the kit without the app\'s code', () => {
    const p = connectPrompt({ ...base, book: ['Contoso Owner'] });
    expect(p).toContain('--filter=blob:none --no-checkout');
    expect(p).toContain("sparse-checkout set --no-cone '/*' '!/web/' '!/sql/'");
    // Its own hidden folder, never a folder someone works in.
    expect(p).toContain('~/.snowball-campaigns && ');
    expect(p).not.toMatch(/~\/snowball-campaigns/);
  });
  it('says when the book isn\'t picked yet instead of leaving a placeholder', () => {
    expect(connectPrompt({ ...base, book: [] })).toContain('not set yet (ask me to pick it in the app first)');
  });
});
