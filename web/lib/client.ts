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
  if (!r.ok) throw Object.assign(new Error((data as { error?: string }).error ?? 'Something went wrong'), { status: r.status });
  return data as T;
}

export type Heartbeat = { host: string; version: string; status: Record<string, unknown>; seen_at: string; age_s: number } | null;

/** A recent bridge check-in means setup completed. Sending turns on and off by itself (approving a
 * batch starts it), so the app never shows sender status. */
export function senderConnected(h: Heartbeat): boolean {
  return !!h && h.age_s >= 0 && h.age_s < 180 && !h.status.error;
}

export function ago(seconds: number): string {
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.round(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)} h ago`;
  return `${Math.round(seconds / 86400)} days ago`;
}

export function when(epoch: number | null | undefined): string {
  if (!epoch) return '';
  const d = new Date(epoch * 1000);
  // The year only when it isn't this one, so last December doesn't read as this December.
  const year = d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' as const } : {};
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...year });
}

// Salesforce names repeat the date and format: "2026-12-17 - Field Event - English - Holidata".
export const eventName = (n: string) => n.replace(/^\[([^\]]+)\]\s*/, '$1: ').replace(/^\d{4}-\d{2}-\d{2}\s*-?\s*/, '')
  .replace(/^(Field Event|Webinar|Live Demo|VHOL)\s*[-:]\s*(English\s*-\s*)?/i, '').replace(/\s+-\s+\d{2}-\d{2}-\d{4}$/, '');

export const pct = (n: number, d: number) => (d ? `${((100 * n) / d).toFixed(1)}%` : '0%');

/** What you paste into Cortex Code to install and connect the sender. */
export function connectPrompt(email: string, stateSchema: string): string {
  return `Set up my Snowball Campaigns sender on this Mac for ${email}.
Get the kit from ${KIT_REPO} (clone it to ~/snowball-campaigns, or pull if it's already there), run \`sh ~/snowball-campaigns/scripts/install.sh\`, then use the snowball-campaigns-setup skill in sender mode.
Use my Snowhouse connection. The app's state schema is ${stateSchema}.
Run every command yourself. For my Gmail app password, run the command that opens a Mac window for me to paste into; don't ask me to use Terminal or to paste it in chat. Email checks use the team's key from the app, so don't ask me for one.
When setup is complete, offer the guided practice campaign: preview one fictional email to my own inbox and ask separately before approving or sending it.`;
}

/** Campaigns are created and changed in Cortex Code, then published to the app. */
export function createPrompt(detail?: string): string {
  return `Use the snowball-campaigns-build skill to create a new Snowball campaign with me.${detail ? ` ${detail}` : ''}
Ask me the intake questions first, then publish it to the Snowball app with \`snowball-campaigns publish\`.`;
}

export function changePrompt(name: string, id: string): string {
  return `Use the snowball-campaigns-build skill to change my Snowball campaign "${name}" (${id}).
Run \`snowball-campaigns pull ${id}\` first, ask me what to change, then \`snowball-campaigns publish ${id}\`.`;
}
