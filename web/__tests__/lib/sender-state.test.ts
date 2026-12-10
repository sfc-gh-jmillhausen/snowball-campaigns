import { describe, expect, it } from 'vitest';
import { senderConnected, senderState, type Heartbeat } from '@/lib/client';

const heartbeat = (age_s: number, status: Record<string, unknown>): Heartbeat => ({
  host: 'test-mac', version: '0.1.0', status, age_s, seen_at: '2026-12-10T12:00:00Z',
});

describe('sender status', () => {
  it('shows a connected sender with nothing queued as connected, never paused', () => {
    const sender = heartbeat(5, { sending: false, attention: null, queued: 0 });
    expect(senderConnected(sender)).toBe(true);
    expect(senderState(sender)).toMatchObject({ tone: 'ok', label: 'Sender connected' });
  });

  it('shows approved mail going out as sending', () => {
    expect(senderState(heartbeat(5, { sending: true, queued: 3 })).label).toBe('Sending');
  });

  it('surfaces only safety stops as needing attention', () => {
    const s = senderState(heartbeat(5, { sending: false, attention: 'Credential unavailable; review required', queued: 2 }));
    expect(s).toMatchObject({ tone: 'warn', label: 'Needs attention' });
    expect(s.detail).toContain('Credential unavailable');
  });

  it('waits for a real check-in and rejects stale or errored heartbeats', () => {
    expect(senderConnected(null)).toBe(false);
    expect(senderConnected(heartbeat(181, {}))).toBe(false);
    expect(senderConnected(heartbeat(5, { error: 'Not configured' }))).toBe(false);
    expect(senderState(heartbeat(181, {})).label).toBe('Sender offline');
  });
});
