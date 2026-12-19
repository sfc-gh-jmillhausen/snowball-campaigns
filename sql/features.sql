-- New Snowflake features for the Ideas tab. Run in the app's SC_STATE_SCHEMA as the app's owner role,
-- after schema.sql. Needs an external access integration that reaches docs.snowflake.com
-- (HELP_SNOWFLAKE_DOCS_EXT_ACCESS on Snowhouse) and a warehouse for the weekly task.

CREATE TABLE IF NOT EXISTS SC_FEATURES (
  URL STRING PRIMARY KEY, TITLE STRING, RELEASED DATE,
  STATUS STRING,            -- GA, Public preview, Private preview, Update
  CATEGORY STRING, SUMMARY STRING, BODY STRING,
  FETCHED_AT TIMESTAMP_NTZ, SUMMARIZED_AT TIMESTAMP_NTZ,
  TELEMETRY ARRAY,          -- FEATURE values in FCT_SALESFORCE_ACCOUNT_PRODUCT_CATEGORY_CONSUMPTION a customer would already use
  TAGGED_AT TIMESTAMP_NTZ
);
ALTER TABLE SC_FEATURES ADD COLUMN IF NOT EXISTS TELEMETRY ARRAY;
ALTER TABLE SC_FEATURES ADD COLUMN IF NOT EXISTS TAGGED_AT TIMESTAMP_NTZ;

-- Reads the release notes list, stores new entries with their article text and status,
-- then has Cortex write a one-line summary and category for anything not yet summarized,
-- and tag each feature (not plain updates) with the usage telemetry features it builds on.
CREATE OR REPLACE PROCEDURE SC_REFRESH_FEATURES()
RETURNS VARIANT
LANGUAGE PYTHON RUNTIME_VERSION = '3.11' HANDLER = 'run'
PACKAGES = ('snowflake-snowpark-python', 'requests', 'beautifulsoup4')
EXTERNAL_ACCESS_INTEGRATIONS = (HELP_SNOWFLAKE_DOCS_EXT_ACCESS)
EXECUTE AS OWNER
AS $$
import re, requests
from datetime import datetime
from bs4 import BeautifulSoup

BASE = "https://docs.snowflake.com"
LIST = BASE + "/en/release-notes/new-features"
ITEM = re.compile(r"^([A-Z][a-z]{2,8}\.? \d{1,2}, \d{4})\s*-\s*(.+)$")
GA = re.compile(r"general availability|generally available")
PREVIEW = re.compile(r"\(\s*preview\s*\)|public preview|\bin preview\b|\bpreview feature")
HEADERS = {"User-Agent": "snowball-campaigns"}
# Telemetry features customers used in the last 30 days, minus ones nearly every account has (plain queries, the Cortex Code CLI).
TAXONOMY = """
  SELECT LISTAGG(DISTINCT FEATURE || ' (' || PRODUCT_CATEGORY || ' / ' || USE_CASE || ')', '; ') AS LIST,
         ARRAY_AGG(DISTINCT FEATURE) AS NAMES
    FROM SNOW_CERTIFIED.SALESFORCE_ACCOUNT.FCT_SALESFORCE_ACCOUNT_PRODUCT_CATEGORY_CONSUMPTION
   WHERE DATE_AT >= DATEADD(day, -30, CURRENT_DATE()) AND CREDITS_TOTAL > 0
     AND FEATURE NOT IN ('SELECT', 'DML', 'CALL', 'Other Business Intelligence', 'Javascript SPROC child', 'Cortex Code')
"""

def released(text):
    text = text.replace(".", "").replace("Sept ", "Sep ")
    for fmt in ("%b %d, %Y", "%B %d, %Y"):
        try:
            return datetime.strptime(text, fmt).date().isoformat()
        except ValueError:
            pass
    return None

def status(title, body):
    t, b = title.lower(), (body or "").lower()[:600]
    if "private preview" in t:
        return "Private preview"
    if GA.search(t):
        return "GA"
    if re.search(r"\bpreview\b", t):
        return "Public preview"
    if GA.search(b):
        return "GA"
    if "private preview" in b:
        return "Private preview"
    if PREVIEW.search(b):
        return "Public preview"
    return "Update"

def article(url):
    try:
        soup = BeautifulSoup(requests.get(url, timeout=25, headers=HEADERS).text, "html.parser")
        node = soup.find("article")
        return node.get_text(" ", strip=True).replace("\u00b6", "")[:4000] if node else None
    except Exception:
        return None

def run(session):
    soup = BeautifulSoup(requests.get(LIST, timeout=25, headers=HEADERS).text, "html.parser")
    items, seen = [], set()
    for a in soup.find_all("a"):
        m = ITEM.match(a.get_text(" ", strip=True))
        href = a.get("href") or ""
        if m and "/release-notes/" in href and href not in seen:
            seen.add(href)
            items.append((BASE + href if href.startswith("/") else href, m.group(2), released(m.group(1))))
    known = {r[0] for r in session.sql("SELECT URL FROM SC_FEATURES").collect()}
    added = 0
    for url, title, day in items:
        if url in known:
            continue
        body = article(url)
        session.sql(
            "INSERT INTO SC_FEATURES (URL, TITLE, RELEASED, STATUS, BODY, FETCHED_AT) "
            "SELECT ?, ?, TRY_TO_DATE(?), ?, ?, CURRENT_TIMESTAMP()",
            params=[url, title, day, status(title, body), body],
        ).collect()
        added += 1
    summarized = session.sql("""
        UPDATE SC_FEATURES t SET SUMMARY = s.R:summary::STRING, CATEGORY = s.R:category::STRING, SUMMARIZED_AT = CURRENT_TIMESTAMP()
        FROM (
          SELECT URL, AI_COMPLETE(
            model => 'claude-haiku-4-5',
            prompt => 'Summarize this Snowflake release note for a sales rep in one plain sentence: what it does and why a customer would care. Pick one category. Release note: ' || TITLE || '. ' || COALESCE(BODY, ''),
            model_parameters => {'temperature': 0},
            response_format => {'type': 'json', 'schema': {'type': 'object', 'properties': {
              'summary': {'type': 'string'},
              'category': {'type': 'string', 'enum': ['AI', 'Apps', 'Data engineering', 'Governance and security', 'Analytics', 'Performance and cost', 'Developer tools', 'Platform']}},
              'required': ['summary', 'category']}}
          ) AS R
          FROM SC_FEATURES WHERE SUMMARY IS NULL
        ) s
        WHERE t.URL = s.URL
    """).collect()[0][0]
    tagged = session.sql(f"""
        UPDATE SC_FEATURES t SET TELEMETRY = s.R:features::ARRAY, TAGGED_AT = CURRENT_TIMESTAMP()
        FROM (
          SELECT f.URL, AI_COMPLETE(
            model => 'claude-sonnet-4-5',
            prompt => 'You match Snowflake release notes to usage telemetry. A customer is a good fit for this release if their telemetry shows they already use the thing the release improves, extends, or is built on. Pick at most 2 telemetry features that are a direct fit, best first. Do not pick loosely related or generic ones (for example governance tooling for an analytics feature). Return an empty list if none is a direct fit.\nTelemetry features: ' || tax.LIST || '\nRelease note: ' || f.TITLE || '\n' || LEFT(COALESCE(f.BODY, f.SUMMARY, ''), 2500),
            model_parameters => {{'temperature': 0}},
            response_format => {{'type': 'json', 'schema': {{'type': 'object', 'properties': {{
              'features': {{'type': 'array', 'items': {{'type': 'string', 'enum': tax.NAMES}}}}}}, 'required': ['features']}}}}
          ) AS R
          FROM SC_FEATURES f, ({TAXONOMY}) tax
          WHERE f.TAGGED_AT IS NULL AND f.STATUS <> 'Update'
        ) s
        WHERE t.URL = s.URL
    """).collect()[0][0]
    return {"listed": len(items), "added": added, "summarized": summarized, "tagged": tagged}
$$;

-- Mondays 7am Pacific. Set WAREHOUSE to one the owner role can use.
CREATE OR REPLACE TASK SC_REFRESH_FEATURES_WEEKLY
  WAREHOUSE = SNOWHOUSE
  SCHEDULE = 'USING CRON 0 7 * * 1 America/Los_Angeles'
AS CALL SC_REFRESH_FEATURES();
ALTER TASK SC_REFRESH_FEATURES_WEEKLY RESUME;
