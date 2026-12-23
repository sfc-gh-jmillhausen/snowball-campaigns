import { body, needProfile, route, UserError } from '@/lib/api';
import { getCampaign, jobs, json, q, STATE } from '@/lib/db';
import { campaignStats, userHistory, type History } from '@/lib/history';
import { contentHash } from '@/lib/hash';
import { lintCampaign, type LintItem } from '@/lib/lint';
import { followupApproval } from '@/lib/series';
import { typeProblems } from '@/lib/campaign-types';
import { cleanName, isCampaignId, lockedSteps, MAX_NAME, validate, type Spec } from '@/lib/spec';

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
    userHistory(me.email),
  ]);
  const stats = campaignStats(h, spec.id);
  const lint = lintCampaign(spec, p);
  for (const [key, items] of Object.entries(subjectReuse(spec, h))) lint[key] = [...(lint[key] ?? []), ...items];
  return {
    spec,
    // What the type needs only matters before anything has gone out.
    problems: [...validate(spec, p.limits), ...(stats.emailed ? [] : typeProblems(spec))],
    lint,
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

/** A first-email subject you already sent in another campaign: people who got it once see a repeat. */
function subjectReuse(spec: Spec, h: History): Record<string, LintItem[]> {
  if (lockedSteps(spec) >= 1) return {};
  const norm = (s: string | null | undefined) => String(s ?? '').trim().toLowerCase();
  const used = new Map<string, Set<string>>();
  for (const [email, recs] of h.byEmail)
    for (const r of recs)
      if (r.sent && r.step === 1 && r.campaign !== spec.id && r.subject)
        used.set(norm(r.subject), (used.get(norm(r.subject)) ?? new Set()).add(email));
  const out: Record<string, LintItem[]> = {};
  for (const [key, v] of Object.entries(spec.variants ?? {})) {
    // "{account}" became each company's name when it was sent, so it matches any name there.
    const pattern = new RegExp(`^${norm(v.subject).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\{account\\\}/g, '.+')}$`);
    let n = 0;
    for (const [subject, people] of used) if (pattern.test(subject)) n += people.size;
    if (n) out[`1:${key}`] = [['warn', `subject: you already sent this subject to ${n} ${n === 1 ? 'person' : 'people'} in another campaign`]];
  }
  return out;
}

function copyHashes(spec: Spec, p: { email: string; first_name: string; footer_address: string }) {
  const out: Record<string, string> = {};
  for (let step = lockedSteps(spec) + 1; step <= 1 + (spec.followups?.length ?? 0); step++)
    for (const key of Object.keys(spec.variants ?? {})) {
      try { out[`${step}:${key}`] = contentHash(spec, step, key, p); } catch { /* incomplete copy */ }
    }
  return out;
}

/** Rename: the only change the app makes to a campaign (copy, audience and sends stay in Cortex Code).
 *  It changes nothing that's sent; the kit keeps this name the next time it publishes. */
export const PATCH = route<P>(async ({ me, params, req }) => {
  await load(me.email, params.id);
  const { name } = await body<{ name?: unknown }>(req);
  const clean = cleanName(name);
  if (!clean) throw new UserError(`Give the campaign a name, up to ${MAX_NAME} characters`);
  await q(`UPDATE ${STATE}.SC_CAMPAIGN SET SPEC = OBJECT_INSERT(OBJECT_INSERT(SPEC, 'name', ?::VARIANT, TRUE),
             'renamed_at', ?::VARIANT, TRUE), UPDATED_AT = CURRENT_TIMESTAMP()
           WHERE OWNER_EMAIL = ? AND CAMPAIGN_ID = ? AND NOT COALESCE(ARCHIVED, FALSE)`,
    [clean, Math.floor(Date.now() / 1000), me.email, params.id]);
  return { name: clean };
});

export const DELETE = route<P>(async ({ me, params }) => {
  await load(me.email, params.id);
  await q(`UPDATE ${STATE}.SC_CAMPAIGN SET ARCHIVED = TRUE, UPDATED_AT = CURRENT_TIMESTAMP() WHERE OWNER_EMAIL = ? AND CAMPAIGN_ID = ?`,
    [me.email, params.id]);
  return { ok: true };
});
