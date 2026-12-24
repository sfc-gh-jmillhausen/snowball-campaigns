import type { Job } from '@/lib/db';
import type { LintItem } from '@/lib/lint';
import type { Limits } from '@/lib/limits';
import type { Spec } from '@/lib/spec';

export type Batch = { batch_id: string; step: number; kind: string; state: string; digest: string; detail: Record<string, unknown>;
  messages: number; approved_at: string | null; updated_at: string };

export type Detail = {
  spec: Spec;
  problems: string[];
  lint: Record<string, LintItem[]>;
  locked_steps: number;
  audience: { summary: AudienceSummary; warnings: string[]; loaded_at: string } | null;
  batches: Batch[];
  jobs: Job[];
  tests: { step: number; copy_hash: string; test: string; result: Record<string, unknown>; at: string }[];
  stats: { emailed: number; followed_up: number; queued: number; replied: number; bounced: number;
    by_step: Record<string, { sent: number; queued: number; first_at?: number; last_at?: number }>; last_sent: number | null };
  hashes: Record<string, string>;
  followup_approval: Record<string, 'approved' | 'changed' | 'none'>;
  signer: string;
  book: string[];
  limits: Limits;
  required_tests: string[];
};

export type AudienceSummary = { included: number; excluded: number; excluded_by_reason: Record<string, number>;
  by_variant: Record<string, number>; by_account?: Record<string, string>; accounts: number; verified?: Record<string, number> };

export const OPEN = ['PENDING', 'CLAIMED', 'WAITING'];
