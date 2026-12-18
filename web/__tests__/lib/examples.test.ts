import { describe, expect, it } from 'vitest';
import { MAX_PICKS, pickExamples } from '@/lib/examples';
import type { History } from '@/lib/history';

type S = { message_id: string; subject: string; at: number; sent: boolean };
function fake(rows: [string, number, S][]): History {
  return {
    campaignSteps: () => {
      const m = new Map<string, Map<number, S>>();
      for (const [email, step, s] of rows) m.set(email, (m.get(email) ?? new Map()).set(step, s));
      return m;
    },
  } as unknown as History;
}
const send = (id: string, subject: string, at: number, sent = true): S => ({ message_id: id, subject, at, sent });

describe('pickExamples', () => {
  it('takes different subject lines first, newest first, then other recipients, per step', () => {
    const h = fake([
      ['a@example.com', 1, send('<1>', 'Tech version', 10)],
      ['b@example.com', 1, send('<2>', 'Tech version', 30)],
      ['c@example.com', 1, send('<3>', 'Business version', 20)],
      ['d@example.com', 1, send('<4>', 'Tech version', 5)],
      ['a@example.com', 2, send('<5>', 'Re: Tech version', 40)],
      ['e@example.com', 2, send('<6>', 'Re: Tech version', 50, false)],
    ]);
    expect(pickExamples(h, 'c')).toEqual([
      { step: 1, message_id: '<2>' }, { step: 1, message_id: '<3>' }, { step: 1, message_id: '<1>' },
      { step: 2, message_id: '<5>' },
    ]);
  });

  it('never asks Gmail for more than the cap', () => {
    const rows: [string, number, S][] = [];
    for (let step = 1; step <= 6; step++) for (let i = 0; i < 5; i++) rows.push([`p${i}@example.com`, step, send(`<${step}-${i}>`, `S${i}`, i)]);
    expect(pickExamples(fake(rows), 'c')).toHaveLength(MAX_PICKS);
  });
});
