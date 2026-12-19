import { needProfile, route } from '@/lib/api';
import { json, q, STATE } from '@/lib/db';
import { memo } from '@/lib/memo';
import { usage } from '@/lib/signals';

export const dynamic = 'force-dynamic';

type Row = { URL: string; TITLE: string; RELEASED: string | null; STATUS: string; CATEGORY: string | null; SUMMARY: string | null; TELEMETRY: unknown };
type Match = { account_id: string; account: string; credits: number; uses: { feature: string; credits: number }[] };

const USAGE_DAYS = 30;

/** New Snowflake features from the release notes (refreshed weekly by SC_REFRESH_FEATURES_WEEKLY in sql/features.sql),
 *  each with the accounts in your book already using what it builds on, most credits first. Plain updates are left out. */
export const GET = route(async ({ profile }) => {
  const p = needProfile(profile);
  const [rows, used] = await Promise.all([
    memo('features', 60 * 60 * 1000, () => q<Row>(
      `SELECT URL, TITLE, TO_CHAR(RELEASED, 'YYYY-MM-DD') AS RELEASED, STATUS, CATEGORY, SUMMARY, TELEMETRY::VARIANT AS TELEMETRY
       FROM ${STATE}.SC_FEATURES WHERE STATUS <> 'Update' AND RELEASED >= DATEADD(day, -90, CURRENT_DATE()) ORDER BY RELEASED DESC, TITLE`,
    )),
    usage(p.book, USAGE_DAYS),
  ]);
  const byFeature = new Map<string, typeof used>();
  for (const u of used) byFeature.set(u.feature, [...(byFeature.get(u.feature) ?? []), u]);
  return {
    days: USAGE_DAYS,
    features: rows.map((r) => {
      const telemetry = json<string[]>(r.TELEMETRY, []);
      const accounts = new Map<string, Match>();
      for (const t of telemetry) {
        for (const u of byFeature.get(t) ?? []) {
          const m = accounts.get(u.account_id) ?? { account_id: u.account_id, account: u.account, credits: 0, uses: [] };
          m.credits += u.credits;
          m.uses.push({ feature: u.feature, credits: u.credits });
          accounts.set(u.account_id, m);
        }
      }
      return {
        url: r.URL, title: r.TITLE.replace(/\s*\((preview|public preview|private preview|general availability)\)\s*$/i, ''),
        released: r.RELEASED, status: r.STATUS, category: r.CATEGORY ?? '', summary: r.SUMMARY ?? '', telemetry,
        accounts: [...accounts.values()].sort((a, b) => b.credits - a.credits),
      };
    }),
  };
});
