import { route } from '@/lib/api';
import { jobs, listCampaigns, q, STATE } from '@/lib/db';
import { campaignStats, userHistory, type History } from '@/lib/history';
import { memo, SALESFORCE_TTL_MS } from '@/lib/memo';
import { personName } from '@/lib/contacts';
import { relationships } from '@/lib/relationships';
import { APPROVED_BATCH, campaignStatus } from '@/lib/campaign-status';

export const dynamic = 'force-dynamic';

/** Date ranges the home screen can show, in days; 0 is all time. */
export const RANGES = [7, 30, 60, 90, 0];
const QUIET_DAYS = 60;

/** The home screen for a date range (?days=7|30|60|90|0, default 0 = all time): every campaign with its
 *  numbers, and what's waiting on you. The range drives the campaign cards and the tiles; Recent replies
 *  (newest first) and Gone quiet (60+ days) don't change with it. */
export const GET = route(async ({ me, profile, req }) => {
  if (!profile?.onboarded_at) return { onboarded: false };
  const book = profile.book ?? [];
  const asked = Number(new URL(req.url).searchParams.get('days') ?? 0);
  const days = RANGES.includes(asked) ? asked : 0;
  const now = Date.now() / 1000;
  const since = days ? now - days * 86400 : 0;
  const [campaigns, h, recent, rel, coverage, approved] = await Promise.all([
    listCampaigns(me.email),
    userHistory(me.email),
    jobs(me.email, undefined, 10),
    relationships(me.email),
    memo(`coverage:${me.email}:${days}:${book.join('|')}`, 10 * 60_000, () => accountCoverage(me.email, book, days)),
    q(`SELECT DISTINCT CAMPAIGN_ID FROM ${STATE}.SC_BATCH WHERE OWNER_EMAIL = ? AND STATE IN (${APPROVED_BATCH.map(() => '?').join(', ')})`,
      [me.email, ...APPROVED_BATCH]).then((rows) => new Set(rows.map((r) => String(r.CAMPAIGN_ID)))),
  ]);
  // Each person once, however many campaigns they were in: emailed in the range, and of those who replied.
  const reached = new Set<string>();
  const active = new Set<string>();
  for (const { spec } of campaigns)
    for (const [email, recs] of h.campaignSteps(spec.id))
      if ([...recs.values()].some((r) => r.sent && r.at >= since)) { reached.add(email); active.add(spec.id); }
  const replied = [...reached].filter((e) => h.outcome(e).replied).length;
  const recentReplies = repliesSince(h, 0).slice(0, 20);
  // Champions and people you've met. Salesforce often has the same person twice (two emails at one
  // account), so they're grouped and their activity combined.
  const marked = rel.marked(['champion', 'in_person']);
  // Names and Gong calls change slowly; cached so switching the date range and the minute refresh stay quick.
  const wanted = [...new Set([...recentReplies.map((r) => r.email), ...marked])].sort();
  const [who, calls] = await Promise.all([
    memo(`people:${wanted.join(',')}`, SALESFORCE_TTL_MS, () => people(wanted)),
    memo(`calls:${me.email}:${[...marked].sort().join(',')}`, 10 * 60_000, () => lastCalls(me.email, marked)),
  ]);
  const groups = new Map<string, { emails: string[]; relationship: string }>();
  for (const email of marked) {
    const p = who.get(email);
    // First initial, last name and account, so "Chris Smith" and "Christopher Smith" at CREXi are one person.
    const parts = (p?.name ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    const key = parts.length > 1 ? `${parts[0][0]}|${parts[parts.length - 1]}|${p!.account.toLowerCase()}` : email;
    const g = groups.get(key) ?? { emails: [], relationship: 'in_person' };
    g.emails.push(email);
    if (rel.of(email, false) === 'champion') g.relationship = 'champion';
    groups.set(key, g);
  }
  const touched = (e: string) => Math.max(lastSent(h, e) ?? 0, rel.contacted(e) ?? 0, calls.get(e) ?? 0);
  const known = [...groups.values()].map((g) => {
    const email = g.emails.reduce((a, e) => (touched(e) > touched(a) ? e : a));
    return { email, relationship: g.relationship, last: Math.max(...g.emails.map(touched)) || null, ...who.get(email) };
  });
  // Not in touch for 60+ days: no Snowball email, recorded call or date you set.
  const quiet = known.filter((x) => !x.last || x.last < now - QUIET_DAYS * 86400).sort((a, b) => (a.last ?? 0) - (b.last ?? 0)).slice(0, 20);
  const names = Object.fromEntries(campaigns.map(({ spec }) => [spec.id, spec.name]));
  return {
    onboarded: true,
    profile,
    days,
    totals: {
      people: reached.size, replied, champions: known.filter((x) => x.relationship === 'champion').length,
      campaigns: days ? active.size : campaigns.length,
    },
    coverage,
    replies: recentReplies.map((r) => ({ ...r, ...who.get(r.email), campaign: names[r.campaign ?? ''] ?? null })),
    quiet,
    working: recent.filter((j) => j.state === 'PENDING' || j.state === 'CLAIMED' || j.state === 'WAITING'),
    campaigns: campaigns.map(({ spec, updated_at }) => ({
      id: spec.id, name: spec.name, type: spec.type, event: spec.event ?? null, updated_at,
      versions: Object.keys(spec.variants ?? {}).length, followups: spec.followups?.length ?? 0,
      stats: campaignStats(h, spec.id, since),
      status: campaignStatus(campaignStats(h, spec.id), approved.has(spec.id)),
    })),
  };
});

const PEOPLE = 'SALES.RAVEN.DIM_PERSON_LATEST_VIEW';

/** Accounts in your book, and how many got a Snowball email in the last `days` days (0: ever). */
async function accountCoverage(email: string, book: string[], days: number) {
  if (!book.length) return { accounts: 0, emailed: 0 };
  const [r] = await q<{ ACCOUNTS: number; EMAILED: number }>(
    `SELECT COUNT(DISTINCT p.ACCOUNT_ID) AS ACCOUNTS, COUNT(DISTINCT IFF(m.R IS NOT NULL, p.ACCOUNT_ID, NULL)) AS EMAILED
       FROM ${PEOPLE} p
       LEFT JOIN (SELECT DISTINCT LOWER(RECIPIENT) AS R FROM ${STATE}.SC_MESSAGE
                   WHERE OWNER_EMAIL = ? AND STATE IN ('ACCEPTED', 'UNKNOWN', 'IN_FLIGHT')
                     AND LAST_ATTEMPT_AT > DATE_PART(EPOCH_SECOND, DATEADD(day, -?, CURRENT_TIMESTAMP()))) m ON m.R = LOWER(p.EMAIL)
      WHERE p.ACCOUNT_OWNER IN (${book.map(() => '?').join(', ')}) AND p.EMAIL IS NOT NULL`,
    [email, days || 36500, ...book]);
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
    name: personName(r.FIRST_NAME, r.LAST_NAME), title: String(r.TITLE ?? ''), account: String(r.ACCOUNT_NAME ?? ''),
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
