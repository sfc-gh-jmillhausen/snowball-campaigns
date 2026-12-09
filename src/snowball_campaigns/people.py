"""Your book's people: who's at each account, the lines you set on the org chart, and your
LinkedIn statuses. All local (data_dir()/people/), one copy per person running the kit.

  book.json      Manager and up at every account in your book, from Snowhouse (people-sql / people-load)
  org.json       {account_id: {person_id: manager_id | null}}  reporting lines set by hand (null = top)
  linkedin.json  {person_id: {status, url, at}}                your LinkedIn status, set by hand

Nothing here calls LinkedIn or any other outside service.
"""
import json
import re
from datetime import datetime, timezone

from . import audience
from .config import KitError, data_dir, write_private

LEVELS = {"CxO / Founder": 0, "VP": 1, "Director / Head of": 2, "Manager": 3}
LEVEL_NAMES = ["C-suite", "VP", "Director", "Manager"]
COLUMNS = ["PERSON_ID", "TYPE", "FIRST_NAME", "LAST_NAME", "TITLE", "SENIORITY", "JOB_FUNCTION", "DEPARTMENT",
           "IS_BUILDER", "EMAIL", "ACCOUNT_ID", "ACCOUNT_NAME", "ACCOUNT_OWNER", "ACCOUNT_CLEAN_TYPE",
           "HAS_OPTED_OUT_OF_EMAIL", "SALES_EMAIL_OPT_OUT", "IS_DELETED", "IS_SNOWFLAKE_EMPLOYEE", "LAST_ACTIVITY_DATE"]
STATUSES = ("NONE", "PENDING", "CONNECTED")
ACCOUNT_ID = re.compile(r"^001[A-Za-z0-9]{12,15}$")
PERSON_ID = re.compile(r"^00[3Q][A-Za-z0-9]{12,15}$")
LINKEDIN_URL = re.compile(r"^https://([a-z]{2,3}\.)?linkedin\.com/[^\s\"'<>]{1,300}$")


def _dir():
    return data_dir() / "people"


def _read(name, default):
    p = _dir() / name
    return json.loads(p.read_text()) if p.exists() else default


def _write(name, value):
    write_private(_dir() / name, json.dumps(value, indent=1, sort_keys=True))


def check_account(account_id):
    if not ACCOUNT_ID.match(account_id or ""):
        raise KitError("Not a Salesforce account id")
    return account_id


def check_person(person_id):
    if not PERSON_ID.match(person_id or ""):
        raise KitError("Not a Salesforce contact or lead id")
    return person_id


# book ------------------------------------------------------------------------

def book_sql(owners, pad=True):
    if not owners:
        raise KitError("Your profile has no book (account owners)")
    lit = audience.lit
    body = (f"SELECT {', '.join(COLUMNS)}\nFROM {audience.TABLE}\n"
            f"WHERE ACCOUNT_OWNER IN ({', '.join(lit(o) for o in owners)})\n"
            f"  AND SENIORITY IN ({', '.join(lit(s) for s in LEVELS)})\n"
            "  AND ACCOUNT_ID IS NOT NULL AND NOT COALESCE(IS_DELETED, FALSE) AND NOT COALESCE(IS_SNOWFLAKE_EMPLOYEE, FALSE)\n"
            "QUALIFY ROW_NUMBER() OVER (PARTITION BY COALESCE(LOWER(EMAIL), PERSON_ID) "
            "ORDER BY IFF(TYPE = 'Contact', 0, 1), PERSON_ID) = 1")
    if not pad:
        return body
    return (f"SELECT q.*, IFF(ROW_NUMBER() OVER (ORDER BY q.PERSON_ID) = 1, REPEAT('x', {audience.PAD}), NULL) AS _PAD\n"
            f"FROM (\n{body}\n) q")


def person(r):
    _, side = audience.persona(r)
    last = (r.get("LAST_NAME") or "").strip()
    if last.lower() in audience.PLACEHOLDER:
        last = ""
    first = audience.first_name(r)
    return {"id": r["PERSON_ID"], "type": r.get("TYPE"), "first": first, "last": last,
            "name": f"{first} {last}".strip() or (r.get("EMAIL") or r["PERSON_ID"]),
            "title": (r.get("TITLE") or "").strip(), "seniority": r.get("SENIORITY"),
            "level": LEVELS[r["SENIORITY"]], "function": (r.get("JOB_FUNCTION") or "").strip(),
            "department": (r.get("DEPARTMENT") or "").strip(), "side": side, "email": r.get("EMAIL") or "",
            "account_id": r["ACCOUNT_ID"], "account": audience.company(r.get("ACCOUNT_NAME")),
            "owner": r.get("ACCOUNT_OWNER"), "segment": r.get("ACCOUNT_CLEAN_TYPE"),
            "opted_out": bool(r.get("HAS_OPTED_OUT_OF_EMAIL") or r.get("SALES_EMAIL_OPT_OUT")),
            "last_activity": str(r.get("LAST_ACTIVITY_DATE") or "")[:10] or None}


def load_book(path, owners):
    rows = audience.load_rows(path)
    people, skipped = [], 0
    for r in rows:
        if r.get("SENIORITY") not in LEVELS or not r.get("ACCOUNT_ID") or audience.looks_like_system(r):
            skipped += 1
            continue
        people.append(person(r))
    people.sort(key=lambda p: (p["account"].lower(), p["level"], p["name"].lower()))
    _write("book.json", {"loaded_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                         "owners": list(owners), "people": people})
    return {"people": len(people), "accounts": len({p["account_id"] for p in people}), "skipped": skipped}


def book():
    return _read("book.json", None)


def account_people(account_id):
    b = book() or {"people": []}
    return [p for p in b["people"] if p["account_id"] == account_id]


# org lines -------------------------------------------------------------------

def org_lines(account_id):
    return _read("org.json", {}).get(account_id, {})


def save_org_lines(account_id, lines):
    allv = _read("org.json", {})
    if lines:
        allv[account_id] = lines
    else:
        allv.pop(account_id, None)
    _write("org.json", allv)


# LinkedIn --------------------------------------------------------------------

def linkedin():
    return _read("linkedin.json", {})


def set_linkedin(person_id, status, url=None):
    """url=None keeps the saved link; "" clears it."""
    check_person(person_id)
    if status not in STATUSES:
        raise KitError("status must be NONE, PENDING or CONNECTED")
    allv = linkedin()
    old = allv.get(person_id, {})
    url = old.get("url") if url is None else (url.strip() or None)
    if url and not LINKEDIN_URL.match(url):
        raise KitError("Profile link must be a https://www.linkedin.com/... address")
    if status == "NONE" and not url:
        allv.pop(person_id, None)
    else:
        allv[person_id] = {"status": status, "url": url,
                           "at": datetime.now(timezone.utc).isoformat(timespec="seconds")}
    _write("linkedin.json", allv)
    return allv.get(person_id, {"status": "NONE", "url": None})
