import { needProfile, route, UserError } from '@/lib/api';
import { q } from '@/lib/db';

export const dynamic = 'force-dynamic';

const GEOS = ['NoAM', 'EMEA', 'APAC', 'LATAM'];
const PEOPLE = 'SALES.RAVEN.DIM_PERSON_LATEST_VIEW';
const ACCOUNTS = 'SALES.RAVEN.D_SALESFORCE_ACCOUNT_CUSTOMERS';

/**
 * Snowflake events and webinars 7 to 60 days out, only where they fit your book: in-person events in
 * a city where people in your book work, and webinars (open to anyone). An event aimed at one
 * industry shows only if you have accounts in it. Each comes with the reason it fits.
 */
const HOSPITALITY = "'%suite%', '%tailgate%', '%dinner%', '%lunch%', '%happy hour%', '%happy-hour%', '%retreat%', '%wine%', '%tasting%', '%shopping%', '%skiing%', '%cat-ski%', '%executive experience%', '%executive-experience%', '%executive event%', '%executive-event%', '% vs %', '%-vs-%', '% v %', '%-v-%', '%invite only%', '%invite-only%'";

export const GET = route(async ({ profile, req }) => {
  const p = needProfile(profile);
  const geo = new URL(req.url).searchParams.get('geo') ?? 'NoAM';
  if (!GEOS.includes(geo)) throw new UserError('Pick a region');
  if (!p.book.length) return { geo, events: [] };
  const book = p.book.map(() => '?').join(', ');
  const rows = await q(
    `WITH ev AS (
       SELECT SALESFORCE_CAMPAIGN_START_DATE_AT AS START_DATE, SALESFORCE_CAMPAIGN_TYPE_CATEGORY AS KIND,
              SALESFORCE_CAMPAIGN_NAME AS NAME, SALESFORCE_CAMPAIGN_CITY AS CITY, SALESFORCE_CAMPAIGN_PERSONA AS PERSONA,
              SALESFORCE_CAMPAIGN_TARGET_INDUSTRY AS INDUSTRY, SALESFORCE_CAMPAIGN_REGISTRATION_PAGE_URL AS URL,
              SALESFORCE_CAMPAIGN_TYPE_CATEGORY ILIKE '%webinar%' OR SALESFORCE_CAMPAIGN_NAME ILIKE ANY ('%webinar%', '%virtual%', '%live demo%', '%on-demand%') AS ONLINE
         FROM SNOW_CERTIFIED.SALESFORCE_CAMPAIGN.DD_SALESFORCE_CAMPAIGN
        WHERE IS_SALESFORCE_CAMPAIGN_EVENT_OR_WEBINAR AND NOT COALESCE(IS_SALESFORCE_CAMPAIGN_OPERATIONAL, FALSE)
          -- Enablement sessions are run for one customer (a customer's Lunch & Learn or Snowcamp): not to invite others to.
          AND COALESCE(SALESFORCE_CAMPAIGN_SUBTYPE, '') NOT ILIKE '%enablement%'
          AND SALESFORCE_CAMPAIGN_GEO = ?
          AND SALESFORCE_CAMPAIGN_START_DATE_AT BETWEEN DATEADD(day, 7, CURRENT_DATE()) AND DATEADD(day, 60, CURRENT_DATE())
          AND SALESFORCE_CAMPAIGN_REGISTRATION_PAGE_URL ILIKE 'https://%'
          -- Partner-only and single-customer sessions aren't for a seller's book.
          AND NOT SALESFORCE_CAMPAIGN_NAME ILIKE ANY ('%SPN %', '%user group%', '%partner%')
          -- Invite-only hospitality (suites, games, dinners, retreats) is a personal invite, not a campaign.
          -- Same list as the kit's ideas-sql, on the (often truncated) name and the link.
          AND NOT SALESFORCE_CAMPAIGN_NAME ILIKE ANY (${HOSPITALITY})
          AND NOT SALESFORCE_CAMPAIGN_REGISTRATION_PAGE_URL ILIKE ANY (${HOSPITALITY})
          AND SALESFORCE_CAMPAIGN_REGISTRATION_PAGE_URL NOT ILIKE '%linkedin.com%'
          AND COALESCE(TRY_TO_DATE(REGEXP_SUBSTR(SALESFORCE_CAMPAIGN_REGISTRATION_PAGE_URL, '20[0-9]{2}-[0-9]{2}-[0-9]{2}')), CURRENT_DATE()) >= CURRENT_DATE()),
     cities AS (
       SELECT LOWER(CITY) AS CITY, ANY_VALUE(CITY) AS LABEL, COUNT(*) AS PEOPLE, COUNT(DISTINCT ACCOUNT_ID) AS ACCTS
         FROM ${PEOPLE} WHERE ACCOUNT_OWNER IN (${book}) AND EMAIL IS NOT NULL AND LENGTH(CITY) >= 4
        GROUP BY 1),
     industries AS (
       SELECT INDUSTRY, COUNT(DISTINCT SALESFORCE_ACCOUNT_ID) AS ACCTS FROM ${ACCOUNTS}
        WHERE SALESFORCE_OWNER_NAME IN (${book}) GROUP BY 1),
     -- In-person events often leave the city blank and name it instead ("Kansas City Holidata").
     near AS (
       -- With two cities in the name ("Denver Nuggets vs Atlanta Hawks"), the first is usually where it is.
       SELECT e.URL, e.START_DATE, MIN_BY(c.LABEL, POSITION(c.CITY, LOWER(COALESCE(e.CITY, e.NAME)))) AS CITY_LABEL,
              MIN_BY(c.PEOPLE, POSITION(c.CITY, LOWER(COALESCE(e.CITY, e.NAME)))) AS PEOPLE,
              MIN_BY(c.ACCTS, POSITION(c.CITY, LOWER(COALESCE(e.CITY, e.NAME)))) AS ACCTS
         FROM ev e JOIN cities c ON c.CITY = LOWER(e.CITY) OR (e.CITY IS NULL AND CONTAINS(LOWER(e.NAME), c.CITY) AND c.PEOPLE >= 3)
        GROUP BY 1, 2)
     SELECT e.*, n.CITY_LABEL, n.PEOPLE AS NEAR_PEOPLE, n.ACCTS AS NEAR_ACCOUNTS, i.ACCTS AS INDUSTRY_ACCOUNTS
       FROM ev e LEFT JOIN near n ON n.URL = e.URL AND n.START_DATE = e.START_DATE
       LEFT JOIN industries i ON i.INDUSTRY = e.INDUSTRY
      WHERE (e.INDUSTRY IS NULL OR i.ACCTS IS NOT NULL) AND (e.ONLINE OR n.PEOPLE IS NOT NULL)
      ORDER BY e.START_DATE, e.NAME LIMIT 200`, [geo, ...p.book, ...p.book]);
  return {
    geo,
    events: rows.map((r) => {
      const why = [
        r.ONLINE ? 'Online, open to anyone in your book' : `${Number(r.NEAR_PEOPLE).toLocaleString()} people at ${Number(r.NEAR_ACCOUNTS)} of your accounts in ${r.CITY_LABEL}`,
        r.INDUSTRY ? `for ${r.INDUSTRY} (${Number(r.INDUSTRY_ACCOUNTS)} of your accounts)` : '',
      ].filter(Boolean).join(', ');
      return { date: String(r.START_DATE ?? '').slice(0, 10), kind: r.KIND ?? '', name: r.NAME ?? '', city: (r.CITY as string) ?? (r.CITY_LABEL as string) ?? '',
        persona: r.PERSONA ?? '', url: String(r.URL ?? ''), online: r.ONLINE === true || r.ONLINE === 'true', why };
    }),
  };
});
