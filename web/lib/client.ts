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

export type ConnectInfo = { email: string; name?: string; book?: string[]; role?: string | null;
  timezone?: string; appUrl?: string };

/** What you paste into Cortex Code to install and connect the sender. The first line is for the person;
 *  the rest is what the setup skill needs, so it never has to guess their book or ask for their role. */
export function connectPrompt(c: ConnectInfo): string {
  const book = (c.book ?? []).filter(Boolean);
  return `Set up Snowball on this Mac and connect my Gmail, then show me around and help me make my first campaign.

For Cortex Code:
- First run \`xcode-select -p\`. If it fails, tell me a Mac window will offer to install Apple's developer tools (Snowball needs them), run \`xcode-select --install\`, and wait until I say it's done.
- Then get the kit, without the app's code: \`git clone --filter=blob:none --no-checkout ${KIT_REPO} ~/.snowball-campaigns && git -C ~/.snowball-campaigns sparse-checkout set --no-cone '/*' '!/web/' '!/sql/' && git -C ~/.snowball-campaigns checkout main\` (or \`git -C ~/.snowball-campaigns pull\` if it's there), then run \`sh ~/.snowball-campaigns/scripts/install.sh\`. Then read ~/.snowball-campaigns/skills/snowball-campaigns-setup/SKILL.md and follow its web app mode (on a new Mac the skill isn't loaded until after this install).
- Me: ${c.name ? `${c.name}, ` : ''}${c.email}${c.role ? `, role ${c.role}` : ''}${c.timezone ? `, time zone ${c.timezone}` : ''}
- My book in the app: ${book.length ? book.join('; ') : 'not set yet (ask me to pick it in the app first)'}
- App: ${c.appUrl ?? ''}  Snowhouse connection: the SFCOGSOPS-SNOWHOUSE one
Run every command yourself and keep the technical details out of what you tell me. For my Gmail app password, open the Mac window for me to paste into; never ask me to use Terminal or paste it in chat. Email checks use the team's key from the app.`;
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

/** Sends are approved in Cortex Code: it shows every email first and sends only on your yes. */
export function sendPrompt(name: string, id: string): string {
  return `Use the snowball-campaigns-send skill to send my Snowball campaign "${name}" (${id}).
Run \`snowball-campaigns prepare ${id}\`, show me the preview, and approve only if I say yes to it.`;
}

export function followupsPrompt(name: string, id: string): string {
  return `Use the snowball-campaigns-send skill to schedule the follow-ups of my Snowball campaign "${name}" (${id}).
Run \`snowball-campaigns followups ${id}\`, show me the copy, and approve only if I say yes to it.`;
}
