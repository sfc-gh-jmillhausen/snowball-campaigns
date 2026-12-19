import { route } from '@/lib/api';
import { jobs, listCampaigns, q, STATE } from '@/lib/db';
import { campaignStats, userHistory, type History } from '@/lib/history';
import { memo } from '@/lib/memo';
import { relationships } from '@/lib/relationships';

export const dynamic = 'force-dynamic';

/** The home screen: every campaign with its numbers, and what's waiting on you. */
export const GET = route(async ({ me, profile }) => {
  if (!profile?.onboarded_at) return { onboarded: false };
  const book = profile.book ?? [];
  const [campaigns, h, previews, recent, rel, coverage] = await Promise.all([
    listCampaigns(me.email),
    userHistory(me.email),
    q(`SELECT BATCH_ID, CAMPAIGN_ID, STEP, ARRAY_SIZE(MESSAGES) AS N, UPDATED_AT FROM ${STATE}.SC_BATCH
        WHERE OWNER_EMAIL = ? AND STATE = 'PREVIEW' AND KIND = 'campaign' ORDER BY UPDATED_AT DESC`, [me.email]),
    jobs(me.email, undefined, 10),
    relationships(me.email),
    memo(`coverage:${me.email}:${book.join('|')}`, 10 * 60_000, () => accountCoverage(me.email, book)),
  ]);
  // Each person once, however many campaigns they were in.
  const reached = new Set<string>();
  for (const { spec } of campaigns)
    for (const [email, recs] of h.campaignSteps(spec.id)) if ([...recs.values()].some((r) => r.sent)) reached.add(email);
  const replied = [...reached].filter((e) => h.outcome(e).replied).length;
  const now = Date.now() / 1000;
  const champions = rel.marked(['champion']);
  const recentReplies = repliesSince(h, now - 30 * 86400).slice(0, 6);
  // Champions and people you've met, not in touch for 60+ days (a Snowball email, a recorded call or a date you set).
  const met = rel.marked(['champion', 'in_person']);
  const calls = await lastCalls(me.email, met);
  const quiet = met
    .map((email) => ({ email, last: Math.max(lastSent(h, email) ?? 0, rel.contacted(email) ?? 0, calls.get(email) ?? 0) || null }))
    .filter((x) => !x.last || x.last < now - 60 * 86400)
    .sort((a, b) => (a.last ?? 0) - (b.last ?? 0)).slice(0, 6);
  const who = await people([...recentReplies.map((r) => r.email), ...quiet.map((x) => x.email)]);
  const names = Object.fromEntries(campaigns.map(({ spec }) => [spec.id, spec.name]));
  return {
    onboarded: true,
    profile,
    totals: { people: reached.size, replied, meetings: rel.withOutcomes().length, champions: champions.length },
    coverage,
    weekly: weekly(h, now),
    replies: recentReplies.map((r) => ({ ...r, ...who.get(r.email), campaign: names[r.campaign ?? ''] ?? null })),
    quiet: quiet.map((x) => ({ ...x, relationship: champions.includes(x.email) ? 'champion' : 'in_person', ...who.get(x.email) })),
    previews: previews.map((p) => ({ batch_id: p.BATCH_ID, campaign_id: p.CAMPAIGN_ID, step: Number(p.STEP), messages: Number(p.N) })),
    working: recent.filter((j) => j.state === 'PENDING' || j.state === 'CLAIMED' || j.state === 'WAITING'),
    campaigns: campaigns.map(({ spec, updated_at }) => ({
      id: spec.id, name: spec.name, type: spec.type, event: spec.event ?? null, updated_at,
      versions: Object.keys(spec.variants ?? {}).length, followups: spec.followups?.length ?? 0,
      stats: campaignStats(h, spec.id),
    })),
  };
});

const PEOPLE = 'SALES.RAVEN.DIM_PERSON_LATEST_VIEW';

/** Accounts in your book, and how many got a Snowball email in the last 90 days. */
async function accountCoverage(email: string, book: string[]) {
  if (!book.length) return { accounts: 0, emailed: 0 };
  const [r] = await q<{ ACCOUNTS: number; EMAILED: number }>(
    `SELECT COUNT(DISTINCT p.ACCOUNT_ID) AS ACCOUNTS, COUNT(DISTINCT IFF(m.R IS NOT NULL, p.ACCOUNT_ID, NULL)) AS EMAILED
       FROM ${PEOPLE} p
       LEFT JOIN (SELECT DISTINCT LOWER(RECIPIENT) AS R FROM ${STATE}.SC_MESSAGE
                   WHERE OWNER_EMAIL = ? AND STATE IN ('ACCEPTED', 'UNKNOWN', 'IN_FLIGHT')
                     AND LAST_ATTEMPT_AT > DATE_PART(EPOCH_SECOND, DATEADD(day, -90, CURRENT_TIMESTAMP()))) m ON m.R = LOWER(p.EMAIL)
      WHERE p.ACCOUNT_OWNER IN (${book.map(() => '?').join(', ')}) AND p.EMAIL IS NOT NULL`,
    [email, ...book]);
  return { accounts: Number(r?.ACCOUNTS ?? 0), emailed: Number(r?.EMAILED ?? 0) };
}

/** Name, title and account for a handful of people. */
async function people(emails: string[]): Promise<Map<string, { name: string; title: string; account: string }>> {
  const list = [...new Set(emails)];
  if (!list.length) return new Map();
  const rows = await q(
    `SELECT LOWER(EMAIL) AS E, FIRST_NAME, LAST_NAME, TITLE, ACCOUNT_NAME FROM ${PEOPLE}
      WHERE LOWER(EMAIL) IN (${list.map(() => '?').join(', ')})
    QUALIFY ROW_NUMBER() OVER (PARTITION BY LOWER(EMAIL) ORDER BY IFF(TYPE = 'Contact', 0, 1), PERSON_ID) = 1`, list);
  return new Map(rows.map((r) => [String(r.E), {
    name: `${r.FIRST_NAME ?? ''} ${r.LAST_NAME ?? ''}`.trim(), title: String(r.TITLE ?? ''), account: String(r.ACCOUNT_NAME ?? ''),
  }]));
}

const REPLIES = ['REPLY_CANDIDATE', 'REPLY_REVIEW'];
const replyAt = (s: History['byEmail'] extends Map<string, (infer S)[]> ? S : never) =>
  Math.max(0, ...REPLIES.map((k) => s.event_at[k] ?? 0));
const lastSent = (h: History, email: string) =>
  Math.max(0, ...(h.byEmail.get(email) ?? []).filter((s) => s.sent).map((s) => s.at)) || null;

/** People who replied since a time, newest first, with the campaign they replied to. */
function repliesSince(h: History, since: number) {
  const out: { email: string; at: number; campaign: string | null }[] = [];
  for (const [email, sends] of h.byEmail) {
    let best: { at: number; campaign: string | null } | null = null;
    for (const s of sends) {
      const at = replyAt(s);
      if (at > since && (!best || at > best.at)) best = { at, campaign: s.campaign };
    }
    if (best) out.push({ email, ...best });
  }
  return out.sort((a, b) => b.at - a.at);
}

/** Emails sent and replies, per week (Monday start), for the last 12 weeks. */
function weekly(h: History, now: number) {
  const monday = (t: number) => { const d = new Date(t * 1000); d.setUTCHours(0, 0, 0, 0); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.getTime() / 1000; };
  const start = monday(now) - 11 * 7 * 86400;
  const weeks = Array.from({ length: 12 }, (_, i) => ({ week: new Date((start + i * 7 * 86400) * 1000).toISOString().slice(0, 10), sent: 0, replies: 0 }));
  const slot = (t: number) => Math.floor((monday(t) - start) / (7 * 86400));
  for (const sends of h.byEmail.values()) {
    let replied = 0;
    for (const s of sends) {
      if (s.sent && s.at >= start) weeks[slot(s.at)] && weeks[slot(s.at)].sent++;
      replied = Math.max(replied, replyAt(s));
    }
    if (replied >= start && weeks[slot(replied)]) weeks[slot(replied)].replies++;
  }
  return weeks;
}

/** The latest recorded call you were on with each of these people (Gong). Empty if Gong can't be read. */
async function lastCalls(mine: string, emails: string[]): Promise<Map<string, number>> {
  if (!emails.length) return new Map();
  try {
    const rows = await q(
      `SELECT LOWER(t.GONG_CONVERSATION_PARTICIPANT_EMAIL) AS E, DATE_PART(EPOCH_SECOND, MAX(c.GONG_CALL_STARTED_AT)) AS AT
         FROM SNOW_CERTIFIED.SALESFORCE_ACCOUNT.FCT_GONG_CALL_PARTICIPANT t
         JOIN SNOW_CERTIFIED.SALESFORCE_ACCOUNT.FCT_GONG_CALL_PARTICIPANT y
           ON y.GONG_CONVERSATION_KEY = t.GONG_CONVERSATION_KEY AND LOWER(y.GONG_CONVERSATION_PARTICIPANT_EMAIL) = ?
         JOIN SNOW_CERTIFIED.SALESFORCE_ACCOUNT.FCT_GONG_CALL c ON c.GONG_CONVERSATION_KEY = t.GONG_CONVERSATION_KEY
        WHERE LOWER(t.GONG_CONVERSATION_PARTICIPANT_EMAIL) IN (${emails.map(() => '?').join(', ')}) AND t.IS_GONG_CONVERSATION_PARTICIPANT_ATTENDEE
        GROUP BY 1`, [mine, ...emails]);
    return new Map(rows.map((r) => [String(r.E), Number(r.AT)]));
  } catch {
    return new Map();
  }
}
