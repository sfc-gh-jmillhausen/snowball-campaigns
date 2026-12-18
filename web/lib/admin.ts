/** People who run the app (SC_ADMINS in the deploy manifest, comma-separated emails). They can see who
 *  has signed up and reset someone's onboarding. Server only. */
import { q, STATE } from '@/lib/db';

const ADMINS = new Set((process.env.SC_ADMINS ?? '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean));

export const isAdmin = (email: string) => ADMINS.has(email.toLowerCase());

export type AppUser = {
  email: string; name: string; role: string | null; books: number; onboarded_at: string | null; updated_at: string | null;
  test_onboarding: boolean; sender_seen_at: string | null; campaigns: number; last_seen_at: string | null;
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

/** Everyone with a Snowball profile (they got as far as confirming their accounts), most recently active first. */
export async function listUsers(): Promise<AppUser[]> {
  const rows = await q(
    `SELECT p.OWNER_EMAIL, p.NAME, p.ROLE, ARRAY_SIZE(p.BOOK) AS BOOKS, p.ONBOARDED_AT::STRING AS ONBOARDED_AT,
            p.UPDATED_AT::STRING AS UPDATED_AT, p.LAST_SEEN_AT::STRING AS LAST_SEEN_AT, p.TEST_ONBOARDING, h.SEEN_AT::STRING AS SEEN_AT, COALESCE(c.N, 0) AS CAMPAIGNS
       FROM ${STATE}.SC_PROFILE p
       LEFT JOIN ${STATE}.SC_HEARTBEAT h ON h.OWNER_EMAIL = p.OWNER_EMAIL
       LEFT JOIN (SELECT OWNER_EMAIL, COUNT(*) AS N FROM ${STATE}.SC_CAMPAIGN GROUP BY 1) c ON c.OWNER_EMAIL = p.OWNER_EMAIL
      ORDER BY COALESCE(p.LAST_SEEN_AT, p.UPDATED_AT) DESC NULLS LAST`);
  return rows.map((r) => ({
    email: String(r.OWNER_EMAIL), name: String(r.NAME ?? ''), role: r.ROLE ? String(r.ROLE) : null, books: Number(r.BOOKS ?? 0),
    onboarded_at: r.ONBOARDED_AT ? String(r.ONBOARDED_AT) : null, updated_at: r.UPDATED_AT ? String(r.UPDATED_AT) : null,
    test_onboarding: r.TEST_ONBOARDING === true || String(r.TEST_ONBOARDING).toLowerCase() === 'true',
    sender_seen_at: r.SEEN_AT ? String(r.SEEN_AT) : null, campaigns: Number(r.CAMPAIGNS ?? 0),
    last_seen_at: r.LAST_SEEN_AT ? String(r.LAST_SEEN_AT) : null,
  }));
}

/** 'onboarding': they see the welcome flow again next time, keeping their books and everything else.
 *  'fresh': their profile is removed, so books, role and settings are detected again from Salesforce on
 *  their next sign-in. Campaigns, notes and send history are never touched. */
export async function resetUser(email: string, how: 'onboarding' | 'fresh'): Promise<void> {
  if (how === 'fresh') await q(`DELETE FROM ${STATE}.SC_PROFILE WHERE OWNER_EMAIL = ?`, [email]);
  else await q(`UPDATE ${STATE}.SC_PROFILE SET ONBOARDED_AT = NULL, UPDATED_AT = CURRENT_TIMESTAMP() WHERE OWNER_EMAIL = ?`, [email]);
}
