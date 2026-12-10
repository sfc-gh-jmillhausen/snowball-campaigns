'use client';

import { KIT_REPO } from '@/lib/constants';

/** Browser-side API helpers and shared types for the app's pages. */
export async function api<T = unknown>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const r = await fetch(path, {
    method: init?.method ?? (init?.body ? 'POST' : 'GET'),
    headers: init?.body ? { 'Content-Type': 'application/json' } : undefined,
    body: init?.body ? JSON.stringify(init.body) : undefined,
    cache: 'no-store',
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((data as { error?: string }).error ?? 'Something went wrong');
  return data as T;
}

export type Heartbeat = { host: string; version: string; status: Record<string, unknown>; seen_at: string; age_s: number } | null;

/** A recent bridge check-in means setup completed. */
export function senderConnected(h: Heartbeat): boolean {
  return !!h && h.age_s >= 0 && h.age_s < 180 && !h.status.error;
}

/** Sender connection, in words. Online if it checked in within 3 minutes. Sending turns on and off by
 * itself (approving a batch starts it), so the only thing worth showing is a safety stop. */
export function senderState(h: Heartbeat): { tone: 'ok' | 'warn' | 'off'; label: string; detail: string } {
  if (!h) return { tone: 'off', label: 'Sender not connected', detail: 'Connect your Gmail from Settings to start sending.' };
  const st = h.status as { attention?: string | null; error?: string; queued?: number };
  if (h.age_s >= 0 && h.age_s < 180) {
    const problem = st.attention || st.error;
    if (problem) return { tone: 'warn', label: 'Needs attention', detail: `${problem}. Ask Cortex Code to check your sender.` };
    return st.queued
      ? { tone: 'ok', label: 'Sending', detail: `${st.queued} approved ${st.queued === 1 ? 'email' : 'emails'} going out from ${h.host}, 9 to 5 weekdays.` }
      : { tone: 'ok', label: 'Sender connected', detail: `On ${h.host}, checked in ${ago(h.age_s)}.` };
  }
  return { tone: 'warn', label: 'Sender offline', detail: `Last seen ${ago(h.age_s)} on ${h.host}. Open your laptop and approved emails will go out.` };
}

export function ago(seconds: number): string {
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.round(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)} h ago`;
  return `${Math.round(seconds / 86400)} days ago`;
}

export function when(epoch: number | null | undefined): string {
  if (!epoch) return '';
  return new Date(epoch * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export const pct = (n: number, d: number) => (d ? `${((100 * n) / d).toFixed(1)}%` : '0%');

/** What you paste into Cortex Code to install and connect the sender. */
export function connectPrompt(email: string, stateSchema: string): string {
  return `Set up my Snowball Campaigns sender on this Mac for ${email}.
Get the kit from ${KIT_REPO} (clone it to ~/snowball-campaigns, or pull if it's already there), add its skills, then use the snowball-campaigns-setup skill in sender mode.
Use my Snowhouse connection. The app's state schema is ${stateSchema}.
When setup is complete, offer the guided practice campaign: preview one fictional email to my own inbox and ask separately before approving or sending it.`;
}
