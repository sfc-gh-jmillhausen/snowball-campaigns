import { needProfile, route, UserError } from '@/lib/api';
import { getCampaign, jobs, json, q, STATE } from '@/lib/db';
import { campaignStats, History, importRules } from '@/lib/history';
import { contentHash } from '@/lib/hash';
import { lintCampaign } from '@/lib/lint';
import { followupApproval } from '@/lib/series';
import { typeProblems } from '@/lib/campaign-types';
import { isCampaignId, lockedSteps, validate, type Spec } from '@/lib/spec';

export const dynamic = 'force-dynamic';

type P = { id: string };

async function load(email: string, id: string): Promise<Spec> {
  if (!isCampaignId(id)) throw new UserError('No such campaign', 404);
  const spec = await getCampaign(email, id);
  if (!spec) throw new UserError('No such campaign', 404);
  return spec;
}

export const GET = route<P>(async ({ me, profile, params }) => {
  const p = needProfile(profile);
  const spec = await load(me.email, params.id);
  const [aud, batches, js, tests, h] = await Promise.all([
    q(`SELECT DATA:summary AS SUMMARY, DATA:warnings AS WARNINGS, LOADED_AT FROM ${STATE}.SC_AUDIENCE
        WHERE OWNER_EMAIL = ? AND CAMPAIGN_ID = ?`, [me.email, spec.id]),
    q(`SELECT BATCH_ID, STEP, KIND, STATE, DIGEST, DETAIL, ARRAY_SIZE(MESSAGES) AS N, APPROVED_AT, UPDATED_AT FROM ${STATE}.SC_BATCH
        WHERE OWNER_EMAIL = ? AND CAMPAIGN_ID = ? ORDER BY UPDATED_AT DESC LIMIT 20`, [me.email, spec.id]),
    jobs(me.email, spec.id, 15),
    q(`SELECT STEP, COPY_HASH, TEST, RESULT, AT FROM ${STATE}.SC_TEST_RESULT WHERE OWNER_EMAIL = ? AND CAMPAIGN_ID = ?
        ORDER BY AT DESC`, [me.email, spec.id]),
    importRules(me.email).then((r) => History.load(me.email, r)),
  ]);
  const stats = campaignStats(h, spec.id);
  return {
    spec,
    // What the type needs only matters before anything has gone out.
    problems: [...validate(spec, p.limits), ...(stats.emailed ? [] : typeProblems(spec))],
    lint: lintCampaign(spec, p),
    locked_steps: lockedSteps(spec),
    audience: aud[0] ? { summary: json(aud[0].SUMMARY, {}), warnings: json(aud[0].WARNINGS, []), loaded_at: aud[0].LOADED_AT } : null,
    batches: batches.map((b) => ({
      batch_id: b.BATCH_ID, step: Number(b.STEP), kind: b.KIND, state: b.STATE, digest: b.DIGEST,
      detail: json(b.DETAIL, {}), messages: Number(b.N), approved_at: b.APPROVED_AT, updated_at: b.UPDATED_AT,
    })),
    jobs: js,
    tests: tests.map((t) => ({ step: Number(t.STEP), copy_hash: t.COPY_HASH, test: t.TEST, result: json(t.RESULT, {}), at: t.AT })),
    stats,
    hashes: copyHashes(spec, p),
    followup_approval: followupApproval(spec, p),
    signer: p.first_name,
    book: p.book,
    limits: p.limits,
    required_tests: p.required_tests,
  };
});

function copyHashes(spec: Spec, p: { email: string; first_name: string; footer_address: string }) {
  const out: Record<string, string> = {};
  for (let step = lockedSteps(spec) + 1; step <= 1 + (spec.followups?.length ?? 0); step++)
    for (const key of Object.keys(spec.variants ?? {})) {
      try { out[`${step}:${key}`] = contentHash(spec, step, key, p); } catch { /* incomplete copy */ }
    }
  return out;
}

export const DELETE = route<P>(async ({ me, params }) => {
  await load(me.email, params.id);
  await q(`UPDATE ${STATE}.SC_CAMPAIGN SET ARCHIVED = TRUE, UPDATED_AT = CURRENT_TIMESTAMP() WHERE OWNER_EMAIL = ? AND CAMPAIGN_ID = ?`,
    [me.email, params.id]);
  return { ok: true };
});
