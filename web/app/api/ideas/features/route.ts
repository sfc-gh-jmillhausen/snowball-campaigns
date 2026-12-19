import { route } from '@/lib/api';
import { q, STATE } from '@/lib/db';
import { memo } from '@/lib/memo';

export const dynamic = 'force-dynamic';

type Row = { URL: string; TITLE: string; RELEASED: string | null; STATUS: string; CATEGORY: string | null; SUMMARY: string | null };

/** New Snowflake features from the release notes, refreshed weekly by SC_REFRESH_FEATURES_WEEKLY (sql/features.sql). */
export const GET = route(async () => {
  const rows = await memo('features', 60 * 60 * 1000, () => q<Row>(
    `SELECT URL, TITLE, TO_CHAR(RELEASED, 'YYYY-MM-DD') AS RELEASED, STATUS, CATEGORY, SUMMARY
     FROM ${STATE}.SC_FEATURES WHERE RELEASED >= DATEADD(day, -90, CURRENT_DATE()) ORDER BY RELEASED DESC, TITLE`,
  ));
  return {
    features: rows.map((r) => ({
      url: r.URL, title: r.TITLE.replace(/\s*\((preview|public preview|private preview|general availability)\)\s*$/i, ''), released: r.RELEASED, status: r.STATUS, category: r.CATEGORY ?? '', summary: r.SUMMARY ?? '',
    })),
  };
});
