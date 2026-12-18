/** Which sent emails to show as "what went out": a few per step, as different from each other as we can tell. */
import type { History } from '@/lib/history';

export const PER_STEP = 3;
export const MAX_PICKS = 12;

export type Pick = { step: number; message_id: string };

/** Per step, newest first: a different subject line first (other versions), then other recipients. */
export function pickExamples(h: History, campaignId: string): Pick[] {
  const byStep = new Map<number, { message_id: string; subject: string; email: string; at: number }[]>();
  for (const [email, steps] of h.campaignSteps(campaignId))
    for (const [step, s] of steps)
      if (s.sent && s.message_id) byStep.set(step, [...(byStep.get(step) ?? []), { message_id: s.message_id, subject: s.subject ?? '', email, at: s.at }]);
  const out: Pick[] = [];
  for (const step of [...byStep.keys()].sort((a, b) => a - b)) {
    const sends = byStep.get(step)!.sort((a, b) => b.at - a.at);
    const chosen: typeof sends = [];
    const subjects = new Set<string>();
    for (const s of sends) if (chosen.length < PER_STEP && !subjects.has(s.subject)) { chosen.push(s); subjects.add(s.subject); }
    for (const s of sends) if (chosen.length < PER_STEP && !chosen.includes(s)) chosen.push(s);
    out.push(...chosen.map((s) => ({ step, message_id: s.message_id })));
  }
  return out.slice(0, MAX_PICKS);
}
