import { route, UserError } from '@/lib/api';
import { q } from '@/lib/db';

export const dynamic = 'force-dynamic';

const GEOS = ['NoAM', 'EMEA', 'APAC', 'LATAM'];

/** Snowflake events and webinars 7 to 60 days out that have a registration page, from Salesforce. */
export const GET = route(async ({ req }) => {
  const geo = new URL(req.url).searchParams.get('geo') ?? 'NoAM';
  if (!GEOS.includes(geo)) throw new UserError('Pick a region');
  const rows = await q(
    `SELECT SALESFORCE_CAMPAIGN_START_DATE_AT AS START_DATE, SALESFORCE_CAMPAIGN_TYPE_CATEGORY AS KIND,
            SALESFORCE_CAMPAIGN_NAME AS NAME, SALESFORCE_CAMPAIGN_CITY AS CITY, SALESFORCE_CAMPAIGN_PERSONA AS PERSONA,
            SALESFORCE_CAMPAIGN_REGISTRATION_PAGE_URL AS URL
       FROM SNOW_CERTIFIED.SALESFORCE_CAMPAIGN.DD_SALESFORCE_CAMPAIGN
      WHERE IS_SALESFORCE_CAMPAIGN_EVENT_OR_WEBINAR AND NOT COALESCE(IS_SALESFORCE_CAMPAIGN_OPERATIONAL, FALSE)
        AND SALESFORCE_CAMPAIGN_GEO = ?
        AND SALESFORCE_CAMPAIGN_START_DATE_AT BETWEEN DATEADD(day, 7, CURRENT_DATE()) AND DATEADD(day, 60, CURRENT_DATE())
        AND SALESFORCE_CAMPAIGN_REGISTRATION_PAGE_URL ILIKE 'https://%'
      ORDER BY START_DATE, NAME LIMIT 60`, [geo]);
  return {
    geo, events: rows.map((r) => ({ date: String(r.START_DATE ?? '').slice(0, 10), kind: r.KIND ?? '', name: r.NAME ?? '',
      city: r.CITY ?? '', persona: r.PERSONA ?? '', url: String(r.URL ?? '') })),
  };
});
