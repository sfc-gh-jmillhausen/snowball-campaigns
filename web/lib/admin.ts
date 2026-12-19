/** People who run the app (SC_ADMINS in the deploy manifest, comma-separated emails). They can see who
 *  has signed up and reset someone's onboarding. Server only. */
import { json, q, STATE } from '@/lib/db';

const ADMINS = new Set((process.env.SC_ADMINS ?? '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean));

export const isAdmin = (email: string) => ADMINS.has(email.toLowerCase());

export type AppUser = {
  email: string; name: string; role: string | null; books: number; onboarded_at: string | null; updated_at: string | null;
  test_onboarding: boolean; sender_seen_at: string | null; campaigns: number; last_seen_at: string | null;
  /** The kit commit their Mac runs ('a1b2c3d 2026-12-19'), and why it isn't updating itself, if it isn't. */
  sender_version: string | null; sender_not_updating: string | null;
  /** False for people who only used Snowball through Cortex Code and never finished onboarding in the app. */
  has_profile: boolean;
};

const seen = new Map<string, number>();

/** Note that someone opened the app, at most every 10 minutes per person (only people with a profile). */
export function markSeen(email: string): void {
  const now = Date.now();
  if (now - (seen.get(email) ?? 0) < 10 * 60_000) return;
  seen.set(email, now);
  q(`UPDATE ${STATE}.SC_PROFILE SET LAST_SEEN_AT = CURRENT_TIMESTAMP() WHERE OWNER_EMAIL = ?`, [email])
    .catch(() => seen.delete(email));
}

/** Everyone who has used Snowball: a profile (confirmed their accounts in the app), a connected sender,
 *  campaigns, notes or jobs from Cortex Code. Some people only ever use Snowball through Cortex Code and
 *  never finish onboarding in the app, so a profile alone misses them. Most recently active first. */
export async function listUsers(): Promise<AppUser[]> {
  const rows = await q(
    `WITH activity AS (
       SELECT OWNER_EMAIL E, COALESCE(LAST_SEEN_AT, UPDATED_AT) AT FROM ${STATE}.SC_PROFILE
       UNION ALL SELECT OWNER_EMAIL, SEEN_AT FROM ${STATE}.SC_HEARTBEAT
       UNION ALL SELECT OWNER_EMAIL, UPDATED_AT FROM ${STATE}.SC_CAMPAIGN
       UNION ALL SELECT OWNER_EMAIL, UPDATED_AT FROM ${STATE}.SC_ORG
       UNION ALL SELECT OWNER_EMAIL, UPDATED_AT FROM ${STATE}.SC_JOB
       UNION ALL SELECT REQUESTER_EMAIL, CREATED_AT FROM ${STATE}.SC_BOOK_REQUEST
     ), people AS (SELECT LOWER(E) E, MAX(AT) LAST_AT FROM activity WHERE E IS NOT NULL GROUP BY 1)
     SELECT x.E AS OWNER_EMAIL, p.NAME, p.ROLE, ARRAY_SIZE(p.BOOK) AS BOOKS, p.ONBOARDED_AT::STRING AS ONBOARDED_AT,
            p.UPDATED_AT::STRING AS UPDATED_AT, x.LAST_AT::STRING AS LAST_SEEN_AT, p.TEST_ONBOARDING, p.OWNER_EMAIL IS NOT NULL AS HAS_PROFILE,
            h.SEEN_AT::STRING AS SEEN_AT, h.VERSION, h.STATUS:update AS UPD, COALESCE(c.N, 0) AS CAMPAIGNS
       FROM people x
       LEFT JOIN ${STATE}.SC_PROFILE p ON LOWER(p.OWNER_EMAIL) = x.E
       LEFT JOIN ${STATE}.SC_HEARTBEAT h ON LOWER(h.OWNER_EMAIL) = x.E
       LEFT JOIN (SELECT LOWER(OWNER_EMAIL) E, COUNT(*) AS N FROM ${STATE}.SC_CAMPAIGN GROUP BY 1) c ON c.E = x.E
      ORDER BY x.LAST_AT DESC NULLS LAST`);
  return rows.map((r) => ({
    email: String(r.OWNER_EMAIL), name: String(r.NAME ?? ''), role: r.ROLE ? String(r.ROLE) : null, books: Number(r.BOOKS ?? 0),
    onboarded_at: r.ONBOARDED_AT ? String(r.ONBOARDED_AT) : null, updated_at: r.UPDATED_AT ? String(r.UPDATED_AT) : null,
    test_onboarding: r.TEST_ONBOARDING === true || String(r.TEST_ONBOARDING).toLowerCase() === 'true',
    sender_seen_at: r.SEEN_AT ? String(r.SEEN_AT) : null, campaigns: Number(r.CAMPAIGNS ?? 0),
    last_seen_at: r.LAST_SEEN_AT ? String(r.LAST_SEEN_AT) : null,
    sender_version: r.VERSION ? String(r.VERSION) : null,
    sender_not_updating: notUpdating(json<Record<string, string>>(r.UPD, {})),
    has_profile: r.HAS_PROFILE === true || String(r.HAS_PROFILE).toLowerCase() === 'true',
  }));
}

/** Why a Mac's kit isn't keeping itself current, from the last daily check it reported. Not reaching
 *  GitHub once is normal (offline); a copy with local work or a failed update stays put until someone looks. */
export function notUpdating(u: Record<string, string>): string | null {
  if (u.rolled_back) return `Update didn't start, kept the old version (${u.rolled_back})`;
  const why: Record<string, string> = {
    'local changes': 'Has local edits, so it won’t update itself',
    'local commits': 'Has local commits, so it won’t update itself',
    'not a git copy': 'Not installed from git, so it can’t update itself',
  };
  if (u.skipped?.startsWith('not on ')) return `Not on the ${u.skipped.slice(7)} branch, so it won’t update itself`;
  return why[u.skipped ?? ''] ?? null;
}

/** 'onboarding': they see the welcome flow again next time, keeping their books and everything else.
 *  'fresh': their profile is removed, so books, role and settings are detected again from Salesforce on
 *  their next sign-in. Campaigns, notes and send history are never touched. */
export async function resetUser(email: string, how: 'onboarding' | 'fresh'): Promise<void> {
  if (how === 'fresh') await q(`DELETE FROM ${STATE}.SC_PROFILE WHERE OWNER_EMAIL = ?`, [email]);
  else await q(`UPDATE ${STATE}.SC_PROFILE SET ONBOARDED_AT = NULL, UPDATED_AT = CURRENT_TIMESTAMP() WHERE OWNER_EMAIL = ?`, [email]);
}
