/**
 * Approving a campaign batch (in Cortex Code: snowball_campaigns/approvals.py) approves its follow-ups too,
 * so they send on schedule without another yes. What's approved is the exact copy (the same hash the
 * sender computes), so editing a follow-up afterwards puts that step back to "needs approval" and the
 * sender won't send it. The app only reads this; approveFollowups is the TypeScript form of the kit's.
 */
import { contentHash } from '@/lib/hash';
import { lockedSteps, type Spec } from '@/lib/spec';

export type Series = { approved_at: string; by: string; steps: Record<string, Record<string, string>> };
export type StepApproval = 'approved' | 'changed' | 'none';
type HashProfile = { email: string; first_name: string; footer_address: string };

/** Follow-up steps that can still send (2..1+followups, after any imported steps). */
export function followupSteps(spec: Spec): number[] {
  const out: number[] = [];
  for (let step = Math.max(2, lockedSteps(spec) + 1); step <= 1 + (spec.followups?.length ?? 0); step++) out.push(step);
  return out;
}

/** The hash of every version of one step, as the sender will render it. */
export function stepHashes(spec: Spec, step: number, p: HashProfile): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of Object.keys(spec.variants ?? {})) {
    try { out[key] = contentHash(spec, step, key, p); } catch { /* incomplete copy: not approvable */ }
  }
  return out;
}

const same = (a: Record<string, string> | undefined, b: Record<string, string>) =>
  !!a && Object.keys(b).length > 0 && Object.keys(a).length === Object.keys(b).length && Object.entries(b).every(([k, v]) => a[k] === v);

export function followupApproval(spec: Spec, p: HashProfile): Record<number, StepApproval> {
  const out: Record<number, StepApproval> = {};
  for (const step of followupSteps(spec)) {
    const approved = spec.series?.steps?.[String(step)];
    out[step] = !approved ? 'none' : same(approved, stepHashes(spec, step, p)) ? 'approved' : 'changed';
  }
  return out;
}

/** Approve follow-up steps (all after `afterStep`, or just `only`) on their current copy. */
export function approveFollowups(spec: Spec, p: HashProfile, by: string, opts: { afterStep?: number; only?: number }): Series {
  const steps = { ...(spec.series?.steps ?? {}) };
  for (const step of followupSteps(spec)) {
    if (opts.only !== undefined ? step !== opts.only : step <= (opts.afterStep ?? 1)) continue;
    const hashes = stepHashes(spec, step, p);
    if (Object.keys(hashes).length) steps[String(step)] = hashes;
  }
  return { approved_at: new Date().toISOString(), by, steps };
}

/** Weekdays only, the same way the sender counts the gap. */
export function addBusinessDays(epochSeconds: number, days: number): Date {
  const d = new Date(epochSeconds * 1000);
  let left = days;
  while (left > 0) {
    d.setDate(d.getDate() + 1);
    if (d.getDay() !== 0 && d.getDay() !== 6) left--;
  }
  return d;
}
