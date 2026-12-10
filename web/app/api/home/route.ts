import { route } from '@/lib/api';
import { jobs, listCampaigns, q, STATE } from '@/lib/db';
import { campaignStats, History, importRules } from '@/lib/history';

export const dynamic = 'force-dynamic';

/** The home screen: every campaign with its numbers, and what's waiting on you. */
export const GET = route(async ({ me, profile }) => {
  if (!profile?.onboarded_at) return { onboarded: false };
  const [campaigns, h, previews, recent] = await Promise.all([
    listCampaigns(me.email),
    importRules(me.email).then((r) => History.load(me.email, r)),
    q(`SELECT BATCH_ID, CAMPAIGN_ID, STEP, ARRAY_SIZE(MESSAGES) AS N, UPDATED_AT FROM ${STATE}.SC_BATCH
        WHERE OWNER_EMAIL = ? AND STATE = 'PREVIEW' AND KIND = 'campaign' ORDER BY UPDATED_AT DESC`, [me.email]),
    jobs(me.email, undefined, 10),
  ]);
  // Each person once, however many campaigns they were in.
  const reached = new Set<string>();
  for (const { spec } of campaigns)
    for (const [email, recs] of h.campaignSteps(spec.id)) if ([...recs.values()].some((r) => r.sent)) reached.add(email);
  const replied = [...reached].filter((e) => h.outcome(e).replied).length;
  return {
    onboarded: true,
    profile,
    totals: { people: reached.size, replied },
    previews: previews.map((p) => ({ batch_id: p.BATCH_ID, campaign_id: p.CAMPAIGN_ID, step: Number(p.STEP), messages: Number(p.N) })),
    working: recent.filter((j) => j.state === 'PENDING' || j.state === 'CLAIMED' || j.state === 'WAITING'),
    campaigns: campaigns.map(({ spec, updated_at }) => ({
      id: spec.id, name: spec.name, type: spec.type, event: spec.event ?? null, updated_at,
      versions: Object.keys(spec.variants ?? {}).length, followups: spec.followups?.length ?? 0,
      stats: campaignStats(h, spec.id),
    })),
  };
});
