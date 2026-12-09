import { route } from '@/lib/api';
import { heartbeat, jobs, listCampaigns, q, STATE } from '@/lib/db';
import { campaignStats, History, importRules } from '@/lib/history';

export const dynamic = 'force-dynamic';

/** The home screen: every campaign with its numbers, what's waiting on you, and the sender. */
export const GET = route(async ({ me, profile }) => {
  if (!profile?.onboarded_at) return { onboarded: false };
  const [campaigns, h, sender, previews, recent] = await Promise.all([
    listCampaigns(me.email),
    importRules(me.email).then((r) => History.load(me.email, r)),
    heartbeat(me.email),
    q(`SELECT BATCH_ID, CAMPAIGN_ID, STEP, ARRAY_SIZE(MESSAGES) AS N, UPDATED_AT FROM ${STATE}.SC_BATCH
        WHERE OWNER_EMAIL = ? AND STATE = 'PREVIEW' AND KIND = 'campaign' ORDER BY UPDATED_AT DESC`, [me.email]),
    jobs(me.email, undefined, 10),
  ]);
  const today = await q(
    `SELECT COUNT(*) AS N FROM ${STATE}.SC_MESSAGE WHERE OWNER_EMAIL = ? AND STATE IN ('ACCEPTED','UNKNOWN','IN_FLIGHT')
      AND LAST_ATTEMPT_AT > DATE_PART(epoch_second, DATEADD('hour', -24, CURRENT_TIMESTAMP()))`, [me.email]);
  return {
    onboarded: true,
    profile,
    sender,
    sent_24h: Number(today[0]?.N ?? 0),
    previews: previews.map((p) => ({ batch_id: p.BATCH_ID, campaign_id: p.CAMPAIGN_ID, step: Number(p.STEP), messages: Number(p.N) })),
    working: recent.filter((j) => j.state === 'PENDING' || j.state === 'CLAIMED' || j.state === 'WAITING'),
    campaigns: campaigns.map(({ spec, updated_at }) => ({
      id: spec.id, name: spec.name, type: spec.type, event: spec.event ?? null, updated_at,
      versions: Object.keys(spec.variants ?? {}).length, followups: spec.followups?.length ?? 0,
      stats: campaignStats(h, spec.id),
    })),
  };
});
