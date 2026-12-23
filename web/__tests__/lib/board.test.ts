import { describe, expect, it } from 'vitest';
import { computeBoard } from '@/lib/board';
import { campaignStats, History, type Send } from '@/lib/history';

const NOW = Date.now() / 1000;
const DAY = 86400;

function send(email: string, campaign: string, at: number, events: Record<string, number> = {}): Send {
  return { message_id: `<${campaign}:${email}>`, email, campaign, step: 1, person: null, state: 'ACCEPTED', at,
    subject: 'Hello', sent: true, events: new Set(Object.keys(events)), event_at: events };
}

function history(...sends: Send[]): History {
  const h = new History();
  for (const s of sends) h.byEmail.set(s.email, [...(h.byEmail.get(s.email) ?? []), s]);
  return h;
}

const aud = { included: [{ email: 'pat@example.com', first: 'Pat' }] };

describe('replies belong to their own campaign', () => {
  it('a reply to another campaign does not put someone in Replied here', () => {
    const h = history(
      send('pat@example.com', 'older', NOW - 90 * DAY, { REPLY_CANDIDATE: NOW - 60 * DAY }),
      send('pat@example.com', 'new', NOW - DAY),
    );
    const card = computeBoard('new', {}, aud, h).cards[0];
    expect(card.stage).toBe('emailed');
    expect(card.replied).toBe(false);
    expect(campaignStats(h, 'new').replied).toBe(0);
    expect(campaignStats(h, 'older').replied).toBe(1);
  });

  it('a reply to this campaign does', () => {
    const h = history(send('pat@example.com', 'new', NOW - 2 * DAY, { REPLY_CANDIDATE: NOW - DAY }));
    const card = computeBoard('new', {}, aud, h).cards[0];
    expect(card.stage).toBe('replied');
    expect(campaignStats(h, 'new').replied).toBe(1);
  });

  it('a bounce stops someone on every board: it is about the address', () => {
    const h = history(
      send('pat@example.com', 'older', NOW - 90 * DAY, { BOUNCE_CANDIDATE: NOW - 89 * DAY }),
      send('pat@example.com', 'new', NOW - DAY),
    );
    expect(computeBoard('new', {}, aud, h).cards[0].stopped).toBe('Bounced');
  });
});
