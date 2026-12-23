/** Mirrors src/snowball_campaigns/config.py. Users can make limits stricter, never looser. */
export const LIMITS = {
  campaign_gap_days: { def: 28, floor: 21, ceiling: null },
  max_followups: { def: 3, floor: 0, ceiling: 3 },
  followup_gap_business_days: { def: 3, floor: 3, ceiling: null },
  daily_cap: { def: 300, floor: 1, ceiling: 1000 },
  // More people per account is looser, so 25 is a ceiling too: a saved 300 comes back as 25.
  max_per_account: { def: 25, floor: 1, ceiling: 25 },
} as const;

export type LimitKey = keyof typeof LIMITS;
export type Limits = Record<LimitKey, number>;

export const LIMIT_LABELS: Record<LimitKey, string> = {
  campaign_gap_days: 'Days between campaigns to the same person',
  max_followups: 'Follow-ups per campaign',
  followup_gap_business_days: 'Business days between follow-ups',
  daily_cap: 'Emails per day',
  max_per_account: 'People per account per campaign',
};

export function clampLimits(input: Partial<Record<string, unknown>> | null | undefined): Limits {
  const out = {} as Limits;
  for (const [key, rule] of Object.entries(LIMITS) as [LimitKey, (typeof LIMITS)[LimitKey]][]) {
    const raw = Number((input ?? {})[key]);
    let v = Number.isFinite(raw) ? Math.trunc(raw) : rule.def;
    if (rule.floor !== null) v = Math.max(v, rule.floor);
    if (rule.ceiling !== null) v = Math.min(v, rule.ceiling);
    out[key] = v;
  }
  return out;
}

/** Deliverability tests: lint always runs; mail-tester and GlockApps are opt-in. */
export const DEFAULT_TESTS = ['lint'];
export const OPTIONAL_TESTS = ['mail_tester', 'glockapps'] as const;
export const MIN_MAIL_TESTER_SCORE = 8;
export const MIN_GLOCKAPPS_INBOX_RATE = 0.7;
export const DEFAULT_ADDRESS = 'Snowflake Inc., 135 Constitution Drive, Menlo Park, CA 94025';
