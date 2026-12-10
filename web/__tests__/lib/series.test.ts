import { describe, expect, it } from 'vitest';
import { clampLimits } from '@/lib/limits';
import { addBusinessDays, approveFollowups, followupApproval } from '@/lib/series';
import { newSpec, type Spec } from '@/lib/spec';

const p = { email: 'pat.example@snowflake.com', first_name: 'Pat', footer_address: 'Snowflake Inc.' };

function campaign(): Spec {
  const s = newSpec('Winter webinar', 'update', ['Avery Owner'], clampLimits({}));
  s.variants = { default: { subject: 'A quick Snowflake update', paragraphs: ['Short note on a new feature.'] } };
  s.followups = [
    { after_business_days: 3, variants: { default: { paragraphs: ['Bumping this up.'] } } },
    { after_business_days: 3, variants: { default: { paragraphs: ['Last note.'] } } },
  ];
  return s;
}

describe('follow-up approval', () => {
  it('approving the first email schedules every follow-up on its exact copy', () => {
    const s = campaign();
    expect(followupApproval(s, p)).toEqual({ 2: 'none', 3: 'none' });
    s.series = approveFollowups(s, p, 'PAT', { afterStep: 1 });
    expect(followupApproval(s, p)).toEqual({ 2: 'approved', 3: 'approved' });
  });

  it('an edit after approval needs a new approval for that step only', () => {
    const s = campaign();
    s.series = approveFollowups(s, p, 'PAT', { afterStep: 1 });
    s.followups[1].variants.default.paragraphs = ['Edited after approval.'];
    expect(followupApproval(s, p)).toEqual({ 2: 'approved', 3: 'changed' });
    s.series = approveFollowups(s, p, 'PAT', { only: 3 });
    expect(followupApproval(s, p)).toEqual({ 2: 'approved', 3: 'approved' });
  });

  it('counts business days the way the sender does', () => {
    const friday = Date.UTC(2026, 11, 11, 18) / 1000;
    expect(addBusinessDays(friday, 3).getUTCDate()).toBe(16); // Mon, Tue, Wed
  });
});
