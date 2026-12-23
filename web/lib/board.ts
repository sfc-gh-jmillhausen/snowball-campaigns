/** Campaign pipeline board. Mirrors src/snowball_campaigns/board.py. The six stages are fixed
 * (board-stages.json, identical to the kit's copy); nothing adds, renames or reorders them. */
import stageFile from '@/lib/board-stages.json';
import { personName } from '@/lib/contacts';
import type { History, Send } from '@/lib/history';

export const STAGES = stageFile.stages.map(({ id, name }) => ({ id, name }));
export const STOPPED = stageFile.stopped.id;
const ORDER: Record<string, number> = Object.fromEntries(STAGES.map((s, i) => [s.id, i]));

export type Outcome = { email: string; kind: 'meeting' | 'registered' | 'opportunity'; at: string; note?: string };
export type BoardState = { manual?: Record<string, { stage: string; at: number }>; outcomes?: Outcome[]; log?: { email: string; stage_name: string; at: number }[] };
export type AudPerson = { email: string; person_id?: string; first?: string; last?: string | null; title?: string | null;
  account?: string; account_id?: string; tier?: string; side?: string; reason?: string };

const ts = (iso: string) => { const t = Date.parse(iso); return Number.isFinite(t) ? t / 1000 : 0; };

function autoEvents(email: string, steps: Map<number, Send>, h: History, outcomes: Outcome[]): [string, number][] {
  const ev: [string, number][] = [['queue', 0]];
  const s1 = steps.get(1);
  if (s1?.sent) ev.push(['emailed', s1.at]);
  const fups = [...steps].filter(([n, r]) => n >= 2 && r.sent).map(([, r]) => r.at);
  if (fups.length) {
    if (ev.length === 1) ev.push(['emailed', Math.min(...fups)]);
    ev.push(['followed_up', Math.max(...fups)]);
  }
  // Only replies to this campaign's emails: a reply to another campaign belongs on that board.
  const replies = [...steps.values()].flatMap((r) => ['REPLY_CANDIDATE', 'REPLY_REVIEW'].map((k) => r.event_at[k]).filter(Boolean)) as number[];
  if (replies.length) ev.push(['replied', Math.max(...replies)]);
  for (const [kind, stage] of [['meeting', 'meeting'], ['registered', 'meeting'], ['opportunity', 'opportunity']] as const) {
    const hits = outcomes.filter((o) => o.email === email && o.kind === kind).map((o) => ts(o.at));
    if (hits.length) ev.push([stage, Math.min(...hits)]);
  }
  const best = new Map<string, number>();
  for (const [st, at] of ev) best.set(st, Math.max(best.get(st) ?? 0, at));
  return [...best].sort((a, b) => ORDER[a[0]] - ORDER[b[0]]);
}

function place(reached: [string, number][], manual?: { stage: string; at: number }): [string, number] {
  const [autoId, autoAt] = reached[reached.length - 1] ?? ['queue', 0];
  if (manual && manual.stage in ORDER) {
    const later = reached.filter(([st, at]) => at > manual.at && ORDER[st] > ORDER[manual.stage]);
    if (later.length) return later[later.length - 1];
    return [manual.stage, manual.at];
  }
  return [autoId, autoAt];
}

export function computeBoard(id: string, state: BoardState, aud: { included?: AudPerson[]; excluded?: AudPerson[] } | null, h: History) {
  const steps = h.campaignSteps(id);
  const manual = state.manual ?? {};
  const outcomes = state.outcomes ?? [];
  const people = new Map<string, AudPerson & { left_out: string | null }>();
  for (const x of aud?.included ?? []) people.set(x.email, { ...x, left_out: null });
  for (const x of aud?.excluded ?? []) if (steps.has(x.email) && !people.has(x.email)) people.set(x.email, { ...x, left_out: x.reason ?? null });
  for (const email of steps.keys()) if (!people.has(email)) people.set(email, { email, left_out: null });
  const now = Date.now() / 1000;
  const cards = [...people.values()].map((p) => {
    const s = steps.get(p.email) ?? new Map<number, Send>();
    const ev = autoEvents(p.email, s, h, outcomes);
    const o = h.outcome(p.email, id);
    const stop = o.bounced ? 'Bounced' : h.dne.has(p.email) ? 'Unsubscribed / do not email' : null;
    const [stage, since] = stop ? [STOPPED, Math.max(0, ...ev.map(([, at]) => at))] : place(ev, manual[p.email]);
    const sent = [...s].filter(([, r]) => r.sent).map(([n]) => n).sort((a, b) => a - b);
    return {
      email: p.email, person_id: p.person_id ?? null, name: personName(p.first, p.last) || p.email,
      title: p.title ?? null, account: p.account ?? '', account_id: p.account_id ?? null, stage, stopped: stop,
      tier: p.tier ?? null, side: p.side ?? null,
      since: since || null, days: since ? Math.floor((now - since) / 86400) : null, last_step: sent[sent.length - 1] ?? null,
      queued: [...s.values()].some((r) => !r.sent), replied: o.replied, auto_reply: o.auto, left_out: p.left_out,
      manual: p.email in manual,
    };
  });
  cards.sort((a, b) => (ORDER[a.stage] ?? 99) - (ORDER[b.stage] ?? 99) || (b.since ?? 0) - (a.since ?? 0));
  const counts: Record<string, number> = Object.fromEntries([...STAGES.map((s) => [s.id, 0]), [STOPPED, 0]]);
  for (const c of cards) counts[c.stage] = (counts[c.stage] ?? 0) + 1;
  return { stages: STAGES, cards, counts };
}

export type Card = ReturnType<typeof computeBoard>['cards'][number];
