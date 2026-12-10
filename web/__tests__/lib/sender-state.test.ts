import { describe, expect, it } from 'vitest';
import { senderConnected, type Heartbeat } from '@/lib/client';

const heartbeat = (age_s: number, status: Record<string, unknown>): Heartbeat => ({
  host: 'test-mac', version: '0.1.0', status, age_s, seen_at: '2026-12-10T12:00:00Z',
});

describe('sender connection', () => {
  it('counts a recent check-in as connected, whether or not mail is queued', () => {
    expect(senderConnected(heartbeat(5, { sending: false, queued: 0 }))).toBe(true);
    expect(senderConnected(heartbeat(5, { sending: true, queued: 3 }))).toBe(true);
  });

  it('waits for a real check-in and rejects stale or errored heartbeats', () => {
    expect(senderConnected(null)).toBe(false);
    expect(senderConnected(heartbeat(181, {}))).toBe(false);
    expect(senderConnected(heartbeat(5, { error: 'Not configured' }))).toBe(false);
  });
});
