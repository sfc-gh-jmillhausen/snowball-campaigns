"""Audience from Snowhouse MARKETING.CORE.DIM_PERSON_LATEST (Salesforce contacts and leads).

The query returns everyone in the chosen books with their Salesforce flags, and the
guardrails decide who is in or out, so every exclusion has a visible reason.

Two ways to run it:
- Cortex Code SQL tool (works for everyone): `snowball-campaigns audience-sql ID --pad`, run the
  printed SQL with the SQL tool, then `snowball-campaigns audience-load ID <result file>`.
  The pad column makes the tool save the full result to a file instead of the chat.
- snow CLI: `snowball-campaigns audience ID --snow` if your `snow` connection signs in non-interactively.
"""
import json
import re
import subprocess

from .config import KitError

TABLE = "MARKETING.CORE.DIM_PERSON_LATEST"
SEGMENT_TYPES = {
    "customer": ["Capacity", "On Demand", "Technical Services"],
    "prospect": ["Churned", "Inactive", "Suspect"],
}
COLUMNS = ["PERSON_ID", "TYPE", "FIRST_NAME", "LAST_NAME", "TITLE", "SENIORITY", "DEPARTMENT", "IS_BUILDER",
           "EMAIL", "ACCOUNT_ID", "ACCOUNT_NAME", "ACCOUNT_OWNER", "ACCOUNT_CLEAN_TYPE", "ACCOUNT_SDR_NAME",
           "HAS_OPTED_OUT_OF_EMAIL", "SALES_EMAIL_OPT_OUT", "IS_DELETED", "IS_SNOWFLAKE_EMPLOYEE",
           "IS_FREE_EMAIL", "IS_DISPOSABLE_EMAIL", "CURRENT_OUTREACH_SEQUENCE_STATUS"]
LEADER = {"Manager", "Director / Head of", "VP", "CxO / Founder"}
TECH_DEPTS = {"Engineer", "Data Science", "Data Science/Analytics", "IT", "Security", "Product",
              "Product Management", "Research and Development"}
PAD = 200_000


def lit(value):
    return "'" + str(value).replace("\\", "\\\\").replace("'", "''") + "'"


def build_sql(spec, pad=False):
    a = spec["audience"]
    owners = a.get("owners") or []
    if not owners:
        raise KitError("audience.owners is empty")
    types = [t for seg in a.get("segments") or ["customer"] for t in SEGMENT_TYPES[seg]]
    person_types = ["Contact", "Lead"] if a.get("include_leads") else ["Contact"]
    where = [
        f"ACCOUNT_OWNER IN ({', '.join(lit(o) for o in owners)})",
        f"ACCOUNT_CLEAN_TYPE IN ({', '.join(lit(t) for t in types)})",
        f"TYPE IN ({', '.join(lit(t) for t in person_types)})",
        "EMAIL IS NOT NULL",
    ]
    if a.get("accounts"):
        where.append(f"ACCOUNT_ID IN ({', '.join(lit(x) for x in a['accounts'])})")
    if a.get("exclude_accounts"):
        # Ids or exact account names; the guardrails check the same list again when the rows load.
        out = [x.strip() for x in a["exclude_accounts"] if x.strip()]
        where.append(f"NOT (ACCOUNT_ID IN ({', '.join(lit(x) for x in out)}) "
                     f"OR LOWER(ACCOUNT_NAME) IN ({', '.join(lit(x.lower()) for x in out)}))")
    body = (f"SELECT {', '.join(COLUMNS)}\nFROM {TABLE}\nWHERE " + "\n  AND ".join(where) +
            "\nQUALIFY ROW_NUMBER() OVER (PARTITION BY LOWER(EMAIL) ORDER BY IFF(TYPE = 'Contact', 0, 1), PERSON_ID) = 1")
    if not pad:
        return body
    return (f"SELECT q.*, IFF(ROW_NUMBER() OVER (ORDER BY q.PERSON_ID) = 1, REPEAT('x', {PAD}), NULL) AS _PAD\n"
            f"FROM (\n{body}\n) q")


def enrich_sql(contact_ids, emails, pad=False):
    """Current Salesforce data for people from an imported campaign, by contact id or email."""
    ids = sorted({c for c in contact_ids if c})
    addrs = sorted({e.lower() for e in emails if e})
    def in_list(values):  # 8 per line keeps the SQL readable
        return ",\n  ".join(", ".join(lit(x) for x in values[i:i + 8]) for i in range(0, len(values), 8))
    where = []
    if ids:
        where.append(f"PERSON_ID IN (\n  {in_list(ids)})")
    if addrs:
        where.append(f"LOWER(EMAIL) IN (\n  {in_list(addrs)})")
    if not where:
        raise KitError("Nobody to look up")
    body = (f"SELECT {', '.join(COLUMNS)}\nFROM {TABLE}\nWHERE " + "\n   OR ".join(where) +
            "\nQUALIFY ROW_NUMBER() OVER (PARTITION BY PERSON_ID ORDER BY IFF(TYPE = 'Contact', 0, 1)) = 1")
    if not pad:
        return body
    return (f"SELECT q.*, IFF(ROW_NUMBER() OVER (ORDER BY q.PERSON_ID) = 1, REPEAT('x', {PAD}), NULL) AS _PAD\n"
            f"FROM (\n{body}\n) q")


def _bool(v):
    if isinstance(v, bool):
        return v
    if v is None:
        return False
    return str(v).strip().lower() in {"true", "1", "yes", "t"}


def load_rows(path):
    """Accept the Cortex Code SQL tool file ({columns, rows}), a list of row objects, or snow --format json."""
    try:
        data = json.loads(open(path).read())
    except (OSError, ValueError) as e:
        raise KitError(f"Can't read result file {path}: {e.__class__.__name__}") from None
    if isinstance(data, dict) and "rows" in data:
        cols = [c["name"] if isinstance(c, dict) else c for c in data.get("columns") or []]
        rows = [r if isinstance(r, dict) else dict(zip(cols, r)) for r in data["rows"]]
    elif isinstance(data, list):
        rows = data
    else:
        raise KitError("Result file must be the SQL tool output or a list of rows")
    return normalize_rows(rows)


def normalize_rows(rows):
    """Upper-case keys, real booleans and lower-case emails, whichever way the rows arrived."""
    out = []
    for r in rows:
        r = {str(k).upper(): v for k, v in r.items() if str(k).upper() != "_PAD"}
        missing = [c for c in ("PERSON_ID", "EMAIL", "ACCOUNT_ID") if c not in r]
        if missing:
            raise KitError(f"Result rows are missing {missing}; rerun the exact audience SQL")
        for flag in ("IS_BUILDER", "HAS_OPTED_OUT_OF_EMAIL", "SALES_EMAIL_OPT_OUT", "IS_DELETED",
                     "IS_SNOWFLAKE_EMPLOYEE", "IS_FREE_EMAIL", "IS_DISPOSABLE_EMAIL"):
            r[flag] = _bool(r.get(flag))
        r["EMAIL"] = (r.get("EMAIL") or "").strip().lower()
        out.append(r)
    return out


def first_row(path):
    """First row of a small SQL result file (e.g. the opps count), keys upper-cased."""
    data = json.loads(open(path).read())
    if isinstance(data, dict) and "rows" in data:
        cols = [c["name"] if isinstance(c, dict) else c for c in data.get("columns") or []]
        rows = [r if isinstance(r, dict) else dict(zip(cols, r)) for r in data["rows"]]
    else:
        rows = data if isinstance(data, list) else [data]
    if not rows:
        raise KitError("Result file has no rows")
    return {str(k).upper(): v for k, v in rows[0].items()}


def run_snow(sql, connection):
    cmd = ["snow", "sql", "--format", "json", "-q", sql] + (["-c", connection] if connection else [])
    try:
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=300)
    except subprocess.TimeoutExpired:
        raise KitError("snow sql timed out (sign-in may be waiting on a browser). Use --pad with the SQL tool instead.") from None
    if res.returncode:
        raise KitError("snow sql failed; use the SQL tool path instead")
    return json.loads(res.stdout)


def persona(row):
    """(tier, side) from Salesforce seniority, department and the builder flag."""
    tier = "leader" if (row.get("SENIORITY") or "") in LEADER else "ic"
    side = "technical" if row.get("IS_BUILDER") or (row.get("DEPARTMENT") or "") in TECH_DEPTS else "business"
    return tier, side


def variant_key(tier, side, variants):
    for key in (f"{tier}_{side}", tier, side, "default"):
        if key in variants:
            return key
    return None


def first_name(row):
    first = (row.get("FIRST_NAME") or "").strip()
    first = re.sub(r"\s+", " ", first).split(" ")[0] if first else ""
    return first.capitalize() if first.islower() or first.isupper() else first


LEGAL = re.compile(r",?\s+(inc|incorporated|llc|l\.l\.c|ltd|limited|corp|corporation|gmbh|plc|co\.?\s*,?\s*ltd)\.?$", re.I)


def company(name):
    """Account name as people say it: 'Klickly, Inc.' -> 'Klickly'."""
    name = (name or "").strip()
    while LEGAL.search(name):
        name = LEGAL.sub("", name).strip().rstrip(",")
    return name


ROLE_LOCAL = {"admin", "administrator", "info", "support", "sales", "hello", "contact", "team", "noreply", "no-reply",
              "billing", "accounts", "accounting", "it", "data", "analytics", "engineering", "dev", "devops", "ops",
              "security", "marketing", "hr", "jobs", "careers", "help", "service", "services", "notifications",
              "snowflake", "dba", "test", "api", "bot", "system", "office", "finance", "legal", "privacy"}
TOOL_NAMES = {"metabase", "sigma", "tableau", "looker", "dbt", "fivetran", "airflow", "snowflake", "admin", "service",
              "test", "api", "bot", "system", "powerbi", "hightouch", "census", "segment", "stitch", "matillion"}
PLACEHOLDER = {"unspecified", "unknown", "n/a", "na", "none", "admin", "user", "test", "[not provided]"}


def looks_like_system(row):
    """Shared mailboxes, tool service accounts and placeholder records."""
    local = (row.get("EMAIL") or "").split("@")[0].lower()
    first = (row.get("FIRST_NAME") or "").strip().lower()
    last = (row.get("LAST_NAME") or "").strip().lower()
    acct = company(row.get("ACCOUNT_NAME")).lower()
    return (re.sub(r"[._+-]?\d*$", "", local) in ROLE_LOCAL or first in TOOL_NAMES
            or (last in PLACEHOLDER and first in PLACEHOLDER)  # "UNSPECIFIED" last names are common on real leads
            or first in PLACEHOLDER or (first and first == last) or (acct and first == acct.split(" ")[0])
            or "admin" in (first, last))
