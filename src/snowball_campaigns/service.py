"""Everything the CLI and the app can do. Each function returns plain data; nothing prints.

The CLI (cli.py) and the local app (app/server.py) both call these, so every gate
lives in one place and the app can't do anything the CLI wouldn't allow.
"""
import json
import re
import subprocess
import time
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

from . import __version__, audience, deliverability, guardrails, launch, pages, people, sequence, verify
from . import board as boards
from . import spec as specs
from .batch import send_batch, test_batch
from .config import APP_STATE_SCHEMA, LIMITS, KitError, config_dir, data_dir, limits, load_profile, save_profile, write_private
from .copy_lint import lint_campaign
from .history import History, add_dne, add_rules, sender
from .render import render

PROFILE_FIELDS = ("name", "email", "role", "timezone", "intro", "mail_tester_user", "glockapps_project_id",
                  "snowflake_connection", "footer_address", "sender_cmd", "state_schema",
                  "snowflake_warehouse", "app_url")


def _audience(cid):
    data = specs.read_json(cid, "audience.json")
    if not data:
        raise KitError("No audience yet. Load it first (audience-sql, then audience-load).")
    return data


# profile ---------------------------------------------------------------------

def connections():
    """Snowflake connections saved on this Mac (names and accounts only; no sign-in, no secrets)."""
    try:
        from snowflake.connector.config_manager import CONFIG_MANAGER
        saved = CONFIG_MANAGER["connections"] or {}
        default = CONFIG_MANAGER["default_connection_name"]
    except Exception as e:
        raise KitError(f"Couldn't read the Snowflake connection settings in ~/.snowflake ({e.__class__.__name__})") from None
    out = [{"name": n, "account": c.get("account"), "user": c.get("user"), "authenticator": c.get("authenticator")}
           for n, c in saved.items() if isinstance(c, dict)]
    snowhouse = [c["name"] for c in out if "SNOWHOUSE" in str(c["account"] or "").upper()]
    files = [str(f) for f in (Path.home() / ".snowflake" / "connections.toml", Path.home() / ".snowflake" / "config.toml")
             if f.exists()]
    return {"connections": out, "snowhouse": snowhouse[0] if snowhouse else None, "default": default, "files": files}

def init(book=None, first_name=None, tests=None, verification_cache=None, signature_html=None, signature_text=None,
         campaign_gap_days=None, max_followups=None, daily_cap=None, never_accounts=None, **fields):
    p = load_profile(required=False)
    for field in PROFILE_FIELDS:
        if fields.get(field) is not None:
            p[field] = fields[field]
    # A Snowhouse connection means this Mac works with the app: the app's schema comes with the kit.
    if p.get("snowflake_connection") and not p.get("state_schema"):
        p["state_schema"] = APP_STATE_SCHEMA
    if book is not None:
        p["book"] = [b.strip() for b in book.split(";") if b.strip()]
    if never_accounts is not None:
        # Accounts the user (or their AE) never wants emailed: left out of every campaign from this Mac.
        p["never_accounts"] = [a.strip() for a in never_accounts.split(";") if a.strip()]
    if first_name:
        p["first_name"] = first_name
    elif p.get("name") and not p.get("first_name"):
        p["first_name"] = p["name"].split(" ")[0]
    if tests is not None:
        p["required_tests"] = ["lint", *[t for t in tests.split(",") if t and t != "lint"]]
    for key, value in (("campaign_gap_days", campaign_gap_days), ("max_followups", max_followups), ("daily_cap", daily_cap)):
        if value is not None:
            p["limits"][key] = value
    p["limits"] = limits(p)
    if verification_cache:
        p["verification_cache"] = str(Path(verification_cache).expanduser())
    missing = [k for k in ("name", "email", "book") if not p.get(k)]
    if p.get("email") and not p["email"].endswith("@snowflake.com"):
        raise KitError("Use your @snowflake.com address")
    save_profile(p)
    env = None
    if p.get("email") and not (signature_html and signature_text) and not (config_dir() / "mail.env").exists():
        signature_html, signature_text = _placeholder_signature(p)
    if p.get("email") and signature_html and signature_text:
        env = config_dir() / "mail.env"
        write_private(env, "\n".join([
            f"SAFE_EMAIL_ADDRESS={p['email']}", f"SAFE_EMAIL_DISPLAY_NAME={p['name']}", "SAFE_EMAIL_PROVIDER=gmail",
            f"SAFE_EMAIL_TIMEZONE={p['timezone']}",
            f"SAFE_EMAIL_SIGNATURE_TEXT_PATH={Path(signature_text).expanduser().resolve()}",
            f"SAFE_EMAIL_SIGNATURE_HTML_PATH={Path(signature_html).expanduser().resolve()}",
            "SAFE_EMAIL_CREDENTIAL_BACKEND=keychain",
            # A random 2 to 5 seconds between emails, the same for everyone.
            "SAFE_EMAIL_MIN_INTERVAL_SECONDS=2", "SAFE_EMAIL_MAX_INTERVAL_SECONDS=5",
            f"SAFE_EMAIL_MAX_MESSAGES_24H={p['limits']['daily_cap']}",
            f"SAFE_EMAIL_MAX_RECIPIENTS_24H={p['limits']['daily_cap']}",
            "SAFE_EMAIL_SEND_START_HOUR=9", "SAFE_EMAIL_SEND_END_HOUR=17", "SAFE_EMAIL_WEEKDAYS_ONLY=true",
            "SAFE_EMAIL_LIST_UNSUBSCRIBE_MAILTO=true",
            f"SAFE_EMAIL_VERIFICATION_CACHE_PATH={p['verification_cache']}",
            "SAFE_EMAIL_VERIFICATION_MAX_AGE_DAYS=90", ""]))
    return {"profile": str(config_dir() / "profile.json"), "missing": missing, "sender_env_file": str(env) if env else None,
            "limits": p["limits"], "required_tests": p["required_tests"]}


def _placeholder_signature(p):
    """First setup on a Mac: name and email until `signature import` copies the real one from Gmail.
    Written owner-only here, so setup never needs chmod (some managed Macs block it)."""
    import html
    paths = config_dir() / "signature.html", config_dir() / "signature.txt"
    if not paths[0].exists():
        write_private(paths[0], f"<div>{html.escape(p.get('name') or '')}<br>{html.escape(p['email'])}</div>\n")
    if not paths[1].exists():
        write_private(paths[1], f"{p.get('name') or ''}\n{p['email']}\n")
    return paths


def set_daily_cap(value):
    try:
        value = int(value)
    except (TypeError, ValueError):
        raise KitError("Daily cap must be a whole number") from None
    ceiling = LIMITS["daily_cap"][2]
    if not 1 <= value <= ceiling:
        raise KitError(f"Daily cap must be between 1 and {ceiling}")
    p = load_profile()
    p["limits"]["daily_cap"] = value
    save_profile(p)
    cfg = Path.home() / ".config" / "safe-email-send" / "config.json"
    if cfg.exists():
        sc = json.loads(cfg.read_text())
        sc["max_messages_24h"] = sc["max_recipients_24h"] = value
        write_private(cfg, json.dumps(sc, indent=1))
    return {"daily_cap": value}


def doctor():
    p = load_profile()
    checks = []

    def check(name, ok, fix=""):
        checks.append({"check": name, "ok": bool(ok), **({"fix": fix} if not ok else {})})

    check("profile has name, email, book", p.get("name") and p.get("email") and p.get("book"), "snowball-campaigns init ...")
    try:
        st = sender(p, "status")
        check("safe-email-send installed and configured", True)
        cfg = Path.home() / ".config" / "safe-email-send" / "config.json"
        sc = json.loads(cfg.read_text()) if cfg.exists() else {}
        check("sender address matches profile", sc.get("address") == p.get("email"),
              "safe-email-send setup --env-file ~/.config/snowball-campaigns/mail.env")
        check("sender ZeroBounce gate uses the kit cache", sc.get("verification_cache_path") == p["verification_cache"],
              "re-run safe-email-send setup with the kit's mail.env")
        check("sender daily cap within kit limit", int(sc.get("max_messages_24h", 10**6)) <= p["limits"]["daily_cap"],
              "re-run safe-email-send setup with the kit's mail.env")
        check("sender not stopped for safety", not st.get("stopped"),
              f"{st.get('stopped')}: fix it, then safe-email-send clear-stop --confirm CLEAR")
    except KitError as err:
        check("safe-email-send installed and configured", False, str(err))
    if p.get("state_schema"):
        # With the Snowball app, approved sends only go out if the app connection is running on this Mac.
        bridge = launch.status()
        check("connected to the Snowball app (runs in the background)", bridge["installed"] and bridge["running"],
              "snowball-campaigns sender once, then snowball-campaigns sender install")
    for name, service in p["keychain"].items():
        if name == "glockapps" and "glockapps" not in p["required_tests"]:
            continue
        if name == "zerobounce" and p.get("state_schema"):
            continue  # the Snowball app supplies the team's key
        found = subprocess.run(["security", "find-generic-password", "-s", service], capture_output=True).returncode == 0
        check(f"Keychain item {service}", found, f"snowball-campaigns keys set {name}  (opens a window to paste the key)")
    if "mail_tester" in p["required_tests"] and not p.get("mail_tester_user"):
        checks.append({"check": "mail-tester", "ok": True, "detail": "free addresses (3 tests a day); set mail_tester_user for a paid account"})
    if "glockapps" in p["required_tests"]:
        check("glockapps_project_id set", p.get("glockapps_project_id"), "snowball-campaigns init --glockapps-project-id ID")
    return {"ok": all(c["ok"] for c in checks), "checks": checks, "version": __version__}


# campaigns -------------------------------------------------------------------

def new(name, kind):
    s = specs.new(name, kind, load_profile())
    return {"id": s["id"], "file": str(specs.campaign_dir(s["id"]) / "campaign.json")}


def list_campaigns():
    rows = []
    for cid in specs.all_ids():
        s = specs.load(cid)
        aud = specs.read_json(cid, "audience.json") or {}
        rows.append({"id": cid, "name": s["name"], "type": s["type"], "people": len(aud.get("included", [])),
                     "created_at": s.get("created_at")})
    return rows


EDITABLE = {"name", "theme", "cta", "links", "event", "audience", "variants", "followups"}
AUDIENCE_KEYS = {"owners", "segments", "include_leads", "tiers", "sides", "accounts", "max_per_account"}


def save_campaign(cid, patch):
    """Apply an edit from the app. Only known fields; the result must still validate shape-wise.
    Copy for steps sent before an import stays exactly as imported."""
    s = specs.load(cid)
    old_variants = {k: v for k, v in (s.get("variants") or {}).items() if v.get("locked")}
    old_followups = [f for f in (s.get("followups") or []) if f.get("locked")]
    unknown = set(patch) - EDITABLE
    if unknown:
        raise KitError(f"Can't edit {sorted(unknown)}")
    for key, value in patch.items():
        if key == "audience":
            if not isinstance(value, dict) or set(value) - AUDIENCE_KEYS:
                raise KitError("Unknown audience field")
            s["audience"].update(value)
        elif key in {"variants"}:
            if not isinstance(value, dict) or not all(isinstance(v, dict) for v in value.values()):
                raise KitError("variants must be an object of versions")
            s[key] = value
        elif key in {"followups", "links"}:
            if not isinstance(value, list):
                raise KitError(f"{key} must be a list")
            s[key] = value
        else:
            s[key] = value
    if old_variants:
        s["variants"] = {**{k: v for k, v in s.get("variants", {}).items() if not v.get("locked")}, **old_variants}
    if old_followups:
        s["followups"] = old_followups + [f for f in s.get("followups", []) if not f.get("locked")]
    specs.save(s)
    p = load_profile()
    return {"saved": True, "problems": specs.validate(s, p, need_copy=False), "lint": _lint_items(s, p)}


# Invite-only hospitality, matched on the (often truncated) name and the registration link.
HOSPITALITY = "'%suite%', '%tailgate%', '%dinner%', '%lunch%', '%happy hour%', '%happy-hour%', '%retreat%', '%wine%', '%tasting%', '%shopping%', '%skiing%', '%cat-ski%', '%executive experience%', '%executive-experience%', '%executive event%', '%executive-event%', '% vs %', '%-vs-%', '% v %', '%-v-%', '%invite only%', '%invite-only%'"


def ideas_sql(days=60, geo="NoAM"):
    p = load_profile()
    owners = ", ".join(audience.lit(o) for o in p["book"])
    out = {"events_sql": f"""SELECT SALESFORCE_CAMPAIGN_START_DATE_AT AS START_DATE, SALESFORCE_CAMPAIGN_TYPE_CATEGORY AS KIND,
  SALESFORCE_CAMPAIGN_NAME AS NAME, SALESFORCE_CAMPAIGN_CITY AS CITY, SALESFORCE_CAMPAIGN_PERSONA AS PERSONA,
  SALESFORCE_CAMPAIGN_REGISTRATION_PAGE_URL AS REGISTRATION_URL
FROM SNOW_CERTIFIED.SALESFORCE_CAMPAIGN.DD_SALESFORCE_CAMPAIGN
WHERE IS_SALESFORCE_CAMPAIGN_EVENT_OR_WEBINAR AND NOT COALESCE(IS_SALESFORCE_CAMPAIGN_OPERATIONAL, FALSE)
  -- Same filters as the app's Ideas page: no single-customer (Enablement), partner or user-group sessions.
  AND COALESCE(SALESFORCE_CAMPAIGN_SUBTYPE, '') NOT ILIKE '%enablement%'
  AND NOT SALESFORCE_CAMPAIGN_NAME ILIKE ANY ('%SPN %', '%user group%', '%partner%')
  -- Invite-only hospitality (suites, games, dinners, retreats) is a personal invite, not a campaign.
  AND NOT SALESFORCE_CAMPAIGN_NAME ILIKE ANY ({HOSPITALITY})
  AND NOT SALESFORCE_CAMPAIGN_REGISTRATION_PAGE_URL ILIKE ANY ({HOSPITALITY})
  -- A LinkedIn post or a page dated before today isn't a registration page for this event.
  AND SALESFORCE_CAMPAIGN_REGISTRATION_PAGE_URL NOT ILIKE '%linkedin.com%'
  AND COALESCE(TRY_TO_DATE(REGEXP_SUBSTR(SALESFORCE_CAMPAIGN_REGISTRATION_PAGE_URL, '20[0-9]{{2}}-[0-9]{{2}}-[0-9]{{2}}')), CURRENT_DATE()) >= CURRENT_DATE()
  AND SALESFORCE_CAMPAIGN_GEO = {audience.lit(geo)}
  AND SALESFORCE_CAMPAIGN_START_DATE_AT BETWEEN DATEADD(day, 7, CURRENT_DATE()) AND DATEADD(day, {int(days)}, CURRENT_DATE())
  AND SALESFORCE_CAMPAIGN_REGISTRATION_PAGE_URL ILIKE 'https://%'
ORDER BY START_DATE LIMIT 40""",
            "book_sql": f"""SELECT ACCOUNT_OWNER, ACCOUNT_NAME, ACCOUNT_CLEAN_TYPE, COUNT(*) AS PEOPLE,
  COUNT_IF(TYPE = 'Lead') AS LEADS, COUNT_IF(IS_BUILDER) AS BUILDERS,
  COUNT_IF(SENIORITY IN ('Manager','Director / Head of','VP','CxO / Founder')) AS LEADERS,
  COUNT_IF(NOT COALESCE(HAS_OPTED_OUT_OF_EMAIL, FALSE) AND NOT COALESCE(SALES_EMAIL_OPT_OUT, FALSE)) AS EMAILABLE
FROM {audience.TABLE}
WHERE ACCOUNT_OWNER IN ({owners}) AND EMAIL IS NOT NULL AND NOT COALESCE(IS_DELETED, FALSE)
GROUP BY ALL ORDER BY PEOPLE DESC LIMIT 60""",
            # Customer accounts nobody has contacted (Salesforce Last Contacted) in 60+ days, quietest first:
            # the same signal as the app's Accounts to re-engage.
            # EMAILABLE leaves out opt-outs and personal addresses, so a pick isn't a 3-person campaign.
            "quiet_sql": f"""SELECT p.ACCOUNT_ID, ANY_VALUE(p.ACCOUNT_NAME) AS ACCOUNT_NAME,
  COUNT(DISTINCT IFF(NOT COALESCE(p.HAS_OPTED_OUT_OF_EMAIL, FALSE) AND NOT COALESCE(p.SALES_EMAIL_OPT_OUT, FALSE)
    AND NOT COALESCE(p.IS_FREE_EMAIL, FALSE) AND NOT COALESCE(p.IS_DISPOSABLE_EMAIL, FALSE), p.PERSON_ID, NULL)) AS EMAILABLE,
  COUNT(DISTINCT IFF(p.SENIORITY IN ('Manager', 'Director / Head of', 'VP', 'CxO / Founder'), p.PERSON_ID, NULL)) AS LEADERS,
  TO_CHAR(MAX(c.LAST_CONTACTED_DATE_C)::DATE, 'YYYY-MM-DD') AS LAST_CONTACTED
FROM {audience.TABLE} p
LEFT JOIN FIVETRAN.SALESFORCE.CONTACT c ON c.ID = p.PERSON_ID AND NOT COALESCE(c.IS_DELETED, FALSE)
WHERE p.ACCOUNT_OWNER IN ({owners}) AND p.EMAIL IS NOT NULL AND NOT COALESCE(p.IS_DELETED, FALSE)
  AND p.ACCOUNT_CLEAN_TYPE IN ({", ".join(audience.lit(x) for x in audience.SEGMENT_TYPES["customer"])})
GROUP BY 1
HAVING (MAX(c.LAST_CONTACTED_DATE_C) IS NULL OR MAX(c.LAST_CONTACTED_DATE_C) < DATEADD(day, -60, CURRENT_DATE()))
  AND EMAILABLE >= 3
ORDER BY MAX(c.LAST_CONTACTED_DATE_C) NULLS FIRST, EMAILABLE DESC LIMIT 40"""}
    if p.get("state_schema"):
        # The app's Ideas > New features in chat: release notes from the last 90 days (SC_FEATURES, refreshed
        # weekly), each with how many accounts in the book already run what it builds on. Usage only picks
        # who gets the idea; it never goes in an email.
        out["features_sql"] = f"""WITH a AS (
  SELECT SALESFORCE_ACCOUNT_ID AS ID, MAX(SALESFORCE_ACCOUNT_NAME) AS NAME FROM SALES.RAVEN.D_SALESFORCE_ACCOUNT_CUSTOMERS
   WHERE IS_REVENUE_ACCOUNT AND SALESFORCE_OWNER_NAME IN ({owners}) GROUP BY 1),
u AS (
  SELECT c.SALESFORCE_ACCOUNT_ID AS ID, ANY_VALUE(a.NAME) AS NAME, c.FEATURE
    FROM SNOW_CERTIFIED.SALESFORCE_ACCOUNT.FCT_SALESFORCE_ACCOUNT_PRODUCT_CATEGORY_CONSUMPTION c JOIN a ON a.ID = c.SALESFORCE_ACCOUNT_ID
   WHERE c.DATE_AT >= DATEADD(day, -30, CURRENT_DATE()) AND c.CREDITS_TOTAL > 0
   GROUP BY c.SALESFORCE_ACCOUNT_ID, c.FEATURE),
f AS (
  SELECT URL, TITLE, RELEASED, STATUS, CATEGORY, SUMMARY, t.value::STRING AS FEATURE
    FROM {p["state_schema"]}.SC_FEATURES, LATERAL FLATTEN(INPUT => TELEMETRY, OUTER => TRUE) t
   WHERE STATUS <> 'Update' AND RELEASED >= DATEADD(day, -90, CURRENT_DATE()))
SELECT f.TITLE, f.URL, TO_CHAR(f.RELEASED, 'YYYY-MM-DD') AS RELEASED, f.STATUS, f.CATEGORY, f.SUMMARY,
  COUNT(DISTINCT u.ID) AS ACCOUNTS, ARRAY_SLICE(ARRAY_AGG(DISTINCT u.NAME), 0, 8) AS SOME_ACCOUNTS
FROM f LEFT JOIN u ON u.FEATURE = f.FEATURE
GROUP BY ALL ORDER BY ACCOUNTS DESC, RELEASED DESC LIMIT 25"""
    return out


# audience --------------------------------------------------------------------

def audience_sql(cid, pad=False):
    return {"sql": audience.build_sql(specs.load(cid), pad=pad)}


def _load_audience(s, p, rows):
    h = History.load(p)
    inc, exc, warn = guardrails.evaluate(rows, s, p, h, time.time())
    specs.write_json(s["id"], "audience.json", {"fingerprint": guardrails.audience_fingerprint(s),
                                                 "loaded_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                                                 "source_rows": len(rows), "included": inc, "excluded": exc,
                                                 "warnings": warn})
    # With the app, addresses are checked when the user prepares the first email, so the next step is the copy check.
    nxt = f"snowball-campaigns lint {s['id']}" if p.get("state_schema") else f"snowball-campaigns verify {s['id']}"
    return {**guardrails.summary(inc, exc), "warnings": warn[:10], "next": nxt}


def audience_load(cid, file):
    return _load_audience(specs.load(cid), load_profile(), audience.load_rows(file))


def audience_snow(cid):
    p, s = load_profile(), specs.load(cid)
    if p.get("snowflake_connection") and p.get("state_schema"):
        # The kit's own Snowhouse connection: nothing else (like the snow CLI) has to be installed.
        from .agent import Snowhouse
        return _load_audience(s, p, audience.normalize_rows(Snowhouse(p).rows(audience.build_sql(s))))
    rows = audience.run_snow(audience.build_sql(s), p.get("snowflake_connection"))
    path = specs.campaign_dir(cid) / "audience.result.json"
    write_private(path, json.dumps(rows, default=str))
    return _load_audience(s, p, audience.load_rows(path))


def verify_audience(cid):
    p = load_profile()
    aud = _audience(cid)
    res = verify.verify([x["email"] for x in aud["included"]], p)
    keep, dropped = [], []
    for x in aud["included"]:
        r = res.get(x["email"], {})
        if verify.verdict(r) == "send":
            keep.append({**x, "zerobounce": r.get("status")})
        else:
            dropped.append({**x, "reason": f"ZeroBounce {r.get('status', 'unchecked')}"})
    aud["included"], aud["excluded"] = keep, aud["excluded"] + dropped
    specs.write_json(cid, "audience.json", aud)
    return {"verified": len(res), "kept": len(keep), "dropped": len(dropped),
            "dropped_by_status": dict(Counter(d["reason"] for d in dropped))}


def unverified_count(cid):
    """How many ZeroBounce credits verify would spend right now."""
    p = load_profile()
    cache = verify.load_cache(p)
    aud = specs.read_json(cid, "audience.json") or {"included": []}
    return sum(1 for x in aud["included"] if not verify.fresh(cache.get(x["email"])))


# copy ------------------------------------------------------------------------

def _steps(s):
    return range(1, 2 + len(s.get("followups") or []))


def _lint_items(s, p):
    return {k: [{"level": lvl, "message": msg} for lvl, msg in v] for k, v in lint_campaign(s, p).items()}


def lint(cid):
    p, s = load_profile(), specs.load(cid)
    problems = specs.validate(s, p)
    results = {}
    for step in list(_steps(s))[specs.locked_steps(s):]:
        for key in s.get("variants") or {}:
            ok, items = deliverability.run_lint(s, step, key, p)
            results[f"{step}:{key}"] = {"passed": ok, "items": items}
    return {"spec_problems": problems, "warnings": specs.type_warnings(s), "lint": results,
            "passed": not problems and all(r["passed"] for r in results.values())}


def readout(cid):
    p, s = load_profile(), specs.load(cid)
    aud = _audience(cid)
    page = pages.readout(s, p, aud["included"], aud["excluded"], aud.get("warnings", []),
                         specs.read_json(cid, "tests.json", {}), lint_campaign(s, p))
    path = specs.campaign_dir(cid) / "readout.html"
    write_private(path, page)
    return {"readout": str(path)}


# deliverability tests --------------------------------------------------------

def _batch_file(cid, name, batch):
    path = specs.campaign_dir(cid) / "batches" / f"{name}-{int(time.time())}.json"
    write_private(path, json.dumps(batch, indent=1))
    return path


def test_start(cid, step, variant, kind):
    p, s = load_profile(), specs.load(cid)
    if step <= specs.locked_steps(s):
        raise KitError(f"Step {step} was already sent before import; test a new follow-up instead")
    if variant not in (s.get("variants") or {}):
        raise KitError(f"No variant {variant}")
    ok, items = deliverability.run_lint(s, step, variant, p)
    if not ok:
        return {"lint_passed": False, "items": items, "next": "fix the copy, then rerun test"}
    now = time.time()
    pending = specs.read_json(cid, "tests-pending.json", {})
    key = f"{step}:{variant}:{kind}"
    if kind == "mail-tester":
        token, address = deliverability.mail_tester_address(p)
        recipients, extra = [address], None
        pending[key] = {"token": token, "address": address}
    elif kind == "glockapps":
        g = deliverability.glockapps_start(p, f"{s['name']} step {step} {variant}")
        recipients, extra = g["seeds"], g["insert_in_body"] or None
        pending[key] = {"test_id": g["test_id"], "seeds": len(g["seeds"])}
    else:
        raise KitError("kind must be mail-tester or glockapps")
    # GlockApps seeds are real mailboxes: same ZeroBounce gate as real recipients (1 credit each, cached 90 days).
    # mail-tester inboxes only score the email; ZeroBounce rates them do_not_mail and the sender exempts them.
    if kind == "mail-tester":
        usable = recipients
    else:
        res = verify.verify(recipients, p)
        usable = [r for r in recipients if verify.verdict(res.get(r)) == "send"]
    if not usable:
        raise KitError("ZeroBounce did not pass any test address; rerun later")
    batch = test_batch(s, step, variant, usable, p, now, kind, extra_line=extra)
    path = _batch_file(cid, f"test-{kind}-step{step}-{variant}", batch)
    pending[key]["batch"] = str(path)
    specs.write_json(cid, "tests-pending.json", pending)
    return {"test_batch": str(path), "recipients": len(usable), "skipped_by_zerobounce": len(recipients) - len(usable),
            "next": [f"safe-email-send prepare {path}", "safe-email-send preview BATCH_ID",
                     "approve after the user reviews it, then safe-email-send send-now --confirm SEND",
                     f"wait ~5-10 min, then snowball-campaigns test-result {cid} --step {step} --variant {variant} --kind {kind}"]}


def test_result(cid, step, variant, kind):
    p, s = load_profile(), specs.load(cid)
    pending = specs.read_json(cid, "tests-pending.json", {})
    info = pending.get(f"{step}:{variant}:{kind}")
    if not info:
        raise KitError("No pending test of that kind; start one first")
    if kind == "mail-tester":
        score, title = deliverability.mail_tester_fetch(p, info["token"])
        if score is None:
            return {"ready": False, "detail": title or "not received yet; wait a few minutes"}
        entry = deliverability.record(s, step, variant, p, "mail_tester",
                                      {"score": score, "title": title, "address": info["address"]})
        passed = score >= p["min_mail_tester_score"]
    else:
        r = deliverability.glockapps_fetch(p, info["test_id"])
        if not r["finished"]:
            return {"ready": False, "detail": "GlockApps test still running", **r}
        entry = deliverability.record(s, step, variant, p, "glockapps", {**r, "test_id": info["test_id"]})
        passed = (r["inbox_rate"] or 0) >= p["min_glockapps_inbox_rate"]
    return {"ready": True, "passed": passed, "result": entry}


# sending ---------------------------------------------------------------------

def build_batch(cid, step=1, max_=None):
    p, s = load_profile(), specs.load(cid)
    if step <= specs.locked_steps(s):
        raise KitError(f"Step {step} was sent before this campaign was imported; add a new follow-up instead")
    problems = specs.validate(s, p)
    if step == 1:
        problems += specs.type_problems(s)
    if problems:
        raise KitError("Campaign file problems: " + "; ".join(problems))
    aud = _audience(cid)
    if s.get("account_variants") and aud.get("fingerprint") != guardrails.audience_fingerprint(s):
        raise KitError("Account-aware copy or audience changed; rebuild the audience before sending")
    h = History.load(p)
    now = time.time()
    # The daily limit counts every send in the last 24 hours (from the app, so other Macs count too).
    sent_today = sum(1 for recs in h.by_email.values() for r in recs if r["sent"] and now - r["at"] < 86400)
    cap = max(0, min(max_ or p["limits"]["daily_cap"], p["limits"]["daily_cap"]) - sent_today)
    cache = verify.load_cache(p)
    if step == 1:
        loaded = datetime.fromisoformat(aud["loaded_at"]).timestamp()
        if now - loaded > 3 * 86400:
            raise KitError("Audience is more than 3 days old; reload it so Salesforce opt-outs are current")
        # Re-run the history checks: other sends may have happened since the audience was built.
        people, held = [], []
        for x in aud["included"]:
            if any(st["campaign"] == s["id"] for st in h.sends(x["email"])):
                continue  # already queued or sent in this campaign (an earlier wave)
            why = guardrails.history_block(x["email"], h, p["limits"]["campaign_gap_days"], now, s["id"])
            if not why and x.get("variant", "").startswith("account_"):
                from .account_evidence import verified
                if not verified(cid, x.get("account_id"), (s.get("links") or [{}])[0].get("url")):
                    why = "Account-specific email needs verified local evidence"
            if why:
                held.append({**x, "reason": why})
            else:
                people.append(x)
    else:
        people, held = sequence.followup_candidates(s, step, h, p, now, aud["included"])
    ready = []
    for x in people:
        if not verify.fresh(cache.get(x["email"])) or verify.verdict(cache.get(x["email"])) != "send":
            held.append({**x, "reason": "ZeroBounce result missing or stale; run verify"})
        else:
            ready.append(x)
    keys = sorted({x["variant"] for x in ready})
    gate = deliverability.gate(s, step, keys, p) if ready else []
    held_by = dict(Counter(x["reason"] for x in held))
    if gate:
        return {"blocked": True, "problems": gate, "ready": len(ready), "held": len(held), "held_by_reason": held_by}
    if not ready:
        return {"blocked": False, "ready": 0, "held": len(held), "held_by_reason": held_by}
    wave, later = ready[:cap], len(ready) - min(cap, len(ready))
    path = _batch_file(cid, f"step{step}", send_batch(s, step, wave, p, now))
    return {"batch": str(path), "messages": len(wave), "left_for_next_wave": later, "held": len(held),
            "held_by_reason": held_by,
            "next": [f"safe-email-send prepare {path}", "safe-email-send preview BATCH_ID",
                     "show the user the preview; approve only on their explicit OK (approving sends it, weekdays 9 to 5)"]}


def _batch_path(cid, path):
    """Only batch files this kit wrote for this campaign can be handed to the sender."""
    root = (specs.campaign_dir(cid) / "batches").resolve()
    target = Path(path).resolve()
    if root not in target.parents or target.suffix != ".json" or not target.is_file():
        raise KitError("Not a batch file of this campaign")
    return target


def prepare(cid, path):
    return sender(load_profile(), "prepare", str(_batch_path(cid, path)))


def preview(batch_id):
    return sender(load_profile(), "preview", batch_id)


def approve(batch_id, digest):
    from .agent import ensure_worker  # approving sends it, so the worker must be running first
    p = load_profile()
    ensure_worker(p)
    return sender(p, "approve", batch_id, "--digest", digest, "--confirm", "APPROVE")


def cancel(batch_id):
    return sender(load_profile(), "cancel", batch_id)


def send_now():
    return sender(load_profile(), "send-now", "--confirm", "SEND")


def sync():
    return sender(load_profile(), "sync")


def sender_status():
    return sender(load_profile(), "status")


def status(cid):
    p, s = load_profile(), specs.load(cid)
    return _status(s, p, History.load(p))


def _status(s, p, h):
    steps = h.campaign_steps(s["id"])
    aud = specs.read_json(s["id"], "audience.json") or {"included": []}
    by_step = {n: {"sent": 0, "queued": 0} for n in _steps(s)}
    for recs in steps.values():
        for n, r in recs.items():
            if n in by_step:
                by_step[n]["sent" if r["sent"] else "queued"] += 1
    nxt = {}
    for n in list(_steps(s))[max(1, specs.locked_steps(s)):]:
        el, held = sequence.followup_candidates(s, n, h, p, time.time(), aud["included"])
        nxt[n] = {"ready_now": len(el), "held": dict(Counter(
            "Waiting on business days" if x["reason"].startswith("Only ") else x["reason"].split(";")[0].split(" (")[0]
            for x in held))}
    people = set(steps)
    return {"campaign": s["name"], "audience": len(aud["included"]), "steps": by_step,
            "replied": sum(h.replied(m, campaign=s["id"]) for m in people), "bounced": sum(h.bounced(m) for m in people),
            "auto_replies": sum(h.auto_replied(m, campaign=s["id"]) for m in people), "followups": nxt}


def replies(cid):
    p, s = load_profile(), specs.load(cid)
    h = History.load(p)
    people = {x["email"]: x for x in (specs.read_json(cid, "audience.json") or {}).get("included", [])}
    rows = []
    for email, recs in h.campaign_steps(s["id"]).items():
        times = {}  # this campaign's emails only; a reply to another campaign is listed there
        for r in recs.values():
            for kind, at in r.get("event_at", {}).items():
                times[kind] = max(times.get(kind, 0), at)
        for kind in sorted(set(times) & {"REPLY_CANDIDATE", "REPLY_REVIEW", "AUTO_REPLY", "BOUNCE_CANDIDATE"}):
            x = people.get(email, {})
            rows.append({"email": email, "name": f"{x.get('first', '')} {x.get('last') or ''}".strip(),
                         "account": x.get("account"), "event": kind,
                         "at": datetime.fromtimestamp(times.get(kind, 0), timezone.utc).isoformat(timespec="minutes"),
                         "do_not_email": email in h.dne})
    return sorted(rows, key=lambda r: r["at"], reverse=True)


def unsubscribe(email, reason="Replied unsubscribe"):
    p = load_profile()
    email = email.strip().lower()
    add_dne(email, reason)
    sender(p, "suppress", email, "--reason", reason)
    if p.get("state_schema"):
        # The app's do-not-email list is the record every Mac checks.
        from . import agent
        from .history import forget_app
        agent.Snowhouse(p).push({"dne": [{"email": email, "reason": reason}]})
        forget_app()
    return {"do_not_email": email, "sender_suppressed": True}


def outcome(cid, email, kind, note=""):
    if kind not in {"meeting", "registered", "opportunity"}:
        raise KitError("kind must be meeting, registered or opportunity")
    specs.load(cid)
    rows = specs.read_json(cid, "outcomes.json", [])
    rows.append({"email": email.lower(), "kind": kind, "note": note or "",
                 "at": datetime.now(timezone.utc).isoformat(timespec="seconds")})
    specs.write_json(cid, "outcomes.json", rows)
    return {"recorded": rows[-1]}


# results ---------------------------------------------------------------------

def _campaign_data(ids, h):
    rows = []
    for cid in ids:
        steps = h.campaign_steps(cid)
        if not steps:
            continue
        rows.append({"spec": specs.load(cid), "steps": steps, "history": h,
                     "audience": (specs.read_json(cid, "audience.json") or {}).get("included", []),
                     "outcomes": specs.read_json(cid, "outcomes.json", [])})
    return rows


def opps_sql(ids=None):
    h = History.load(load_profile())
    data = _campaign_data(ids or specs.all_ids(), h)
    accts, first = set(), None
    for c in data:
        emails = set(c["steps"])
        accts |= {x["account_id"] for x in c["audience"] if x["email"] in emails}
        t = min(r["at"] for recs in c["steps"].values() for r in recs.values())
        first = t if first is None else min(first, t)
    if not accts:
        raise KitError("No sent campaigns yet")
    start = datetime.fromtimestamp(first, timezone.utc).date().isoformat()
    in_list = ", ".join(audience.lit(x) for x in sorted(accts))
    return {"window": f"since {start}", "sql": f"""SELECT COUNT(DISTINCT SALESFORCE_OPPORTUNITY_ID) AS OPPS,
  COUNT(DISTINCT SALESFORCE_ACCOUNT_ID) AS ACCOUNTS
FROM SNOW_CERTIFIED.SALESFORCE_OPPORTUNITY.DD_SALESFORCE_OPPORTUNITY
WHERE NOT COALESCE(IS_SALESFORCE_OPPORTUNITY_DELETED, FALSE)
  AND SALESFORCE_OPPORTUNITY_CREATED_AT >= '{start}'
  AND SALESFORCE_ACCOUNT_ID IN ({in_list})"""}


def report(ids=None, opps_file=None, window=None):
    p = load_profile()
    h = History.load(p)
    data = _campaign_data(ids or specs.all_ids(), h)
    opps = None
    if opps_file:
        r = audience.first_row(opps_file)
        opps = {"opps": int(r.get("OPPS", 0)), "accounts": int(r.get("ACCOUNTS", 0)), "window": window or ""}
        specs_dir = data_dir()
        write_private(specs_dir / "opps.json", json.dumps(opps))
    elif (data_dir() / "opps.json").exists():
        opps = json.loads((data_dir() / "opps.json").read_text())
    page, rows, total = pages.results(data, p, opps)
    path = data_dir() / "results.html"
    write_private(path, page)
    return {"report": str(path), "totals": total, "campaigns": rows, "opps": opps}


# import existing campaigns ----------------------------------------------------

def _parse_sources(sources, followup_suffix):
    rules = []
    for src in sources:
        prefix, _, step = src.partition("@")
        if not prefix:
            raise KitError("Empty --source")
        rules.append({"prefix": prefix, "step": int(step or 1), **({"followup_suffix": followup_suffix} if followup_suffix else {})})
    return rules


def import_preview(sources, followup_suffix=None):
    """What an import would pick up from the sender ledger, without writing anything."""
    p = load_profile()
    rules = [{**r, "campaign": "__probe__"} for r in _parse_sources(sources, followup_suffix)]
    h = History(sender(p, "messages").get("messages", []), [], {}, rules=rules)
    steps = h.campaign_steps("__probe__")
    sent = [r for recs in steps.values() for r in recs.values() if r["sent"]]
    if not sent:
        raise KitError("No sent emails match those sources")
    by_step = Counter(n for recs in steps.values() for n, r in recs.items() if r["sent"])
    return steps, sent, dict(sorted(by_step.items()))


def import_campaign(name, kind, sources, followup_suffix=None):
    """Turn emails already sent (before this kit) into a campaign you can continue.

    Sent steps are locked: never re-sent, never edited, not re-tested. New follow-ups thread
    under what each person actually got and go through the same gates as any campaign.
    """
    p = load_profile()
    steps, sent, by_step = import_preview(sources, followup_suffix)
    steps_sent = max(by_step)
    if steps_sent - 1 > p["limits"]["max_followups"]:
        raise KitError(f"{steps_sent - 1} follow-ups already sent; the limit is {p['limits']['max_followups']}")
    first = min(r["at"] for r in sent)
    month = datetime.fromtimestamp(first, timezone.utc).strftime("%Y-%m")
    s = specs.new(name, kind, p, month=month)
    subjects = Counter(r["subject"] for recs in steps.values() for n, r in recs.items() if n == 1 and r["subject"])
    if not subjects:
        subjects = Counter(re.sub(r"^(re:\s*)+", "", r["subject"] or "", flags=re.I) for r in sent if r["subject"])
    s["variants"] = {"default": {"subject": subjects.most_common(1)[0][0] if subjects else name,
                                 "paragraphs": ["(Sent before import. The exact emails are in your Gmail Sent folder.)"],
                                 "why": "Everyone who got the original emails", "locked": True}}
    s["followups"] = [{"after_business_days": p["limits"]["followup_gap_business_days"], "locked": True,
                       "variants": {"default": {"paragraphs": ["(Sent before import.)"]}}} for _ in range(steps_sent - 1)]
    s["imported"] = {"sources": _parse_sources(sources, followup_suffix), "steps_sent": steps_sent, "sent_by_step": by_step,
                     "people": len(steps), "subjects": [k for k, _ in subjects.most_common(5)],
                     "first_sent": datetime.fromtimestamp(first, timezone.utc).isoformat(timespec="minutes"),
                     "imported_at": datetime.now(timezone.utc).isoformat(timespec="seconds")}
    if kind == "event":
        s["event"] = {"name": name, "date": "", "url": ""}
    specs.save(s)
    add_rules(s["id"], s["imported"]["sources"])
    people = [{"email": email, "contact_id": next((r["person"] for r in recs.values() if r["person"]), None)}
              for email, recs in steps.items()]
    specs.write_json(s["id"], "import-people.json", people)
    return {"id": s["id"], "people": len(people), "sent_by_step": by_step, "subjects": s["imported"]["subjects"],
            "sql": _people_sql(people), "next": f"Run the SQL with the Snowflake SQL tool, then snowball-campaigns import-load {s['id']} <result file>"}


def import_sql(cid):
    people = specs.read_json(cid, "import-people.json") or []
    if not people:
        raise KitError("Not an imported campaign")
    return {"sql": _people_sql(people)}


def _people_sql(people):
    """Look up by contact id; by email only for people sent without one."""
    return audience.enrich_sql([x["contact_id"] for x in people if x["contact_id"]],
                               [x["email"] for x in people if not x["contact_id"]], pad=True)


def import_load(cid, file):
    """Fill imported people from Snowhouse and re-check Salesforce opt-outs before any follow-up."""
    s = specs.load(cid)
    people = specs.read_json(cid, "import-people.json") or []
    if not people:
        raise KitError("Not an imported campaign")
    rows = audience.load_rows(file)
    by_id = {r["PERSON_ID"]: r for r in rows}
    by_email = {r["EMAIL"]: r for r in rows}
    included, excluded = [], []
    for x in people:
        r = by_id.get(x["contact_id"]) or by_email.get(x["email"])
        if r is None:
            excluded.append({"email": x["email"], "person_id": x["contact_id"], "first": "", "account": "",
                             "reason": "Not found in Salesforce now"})
            continue
        person = guardrails.person_from_row(r, email=x["email"])
        why = guardrails.salesforce_block(r, x["email"]) or (
            "Shared, system or placeholder contact" if audience.looks_like_system(r) else None) or (
            None if person["first"] else "No first name for the greeting")
        if why:
            excluded.append({**person, "reason": why})
        else:
            included.append({**person, "variant": "default"})
    specs.write_json(cid, "audience.json", {"loaded_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                                             "source_rows": len(rows), "included": included, "excluded": excluded,
                                             "warnings": [], "imported": True})
    return {**guardrails.summary(included, excluded),
            "next": "Add the next follow-up on the Emails tab, test it, then build the batch"}


# people and LinkedIn -------------------------------------------------------

def people_sql():
    return {"sql": people.book_sql(load_profile()["book"]),
            "next": "Run it with the Snowflake SQL tool, then snowball-campaigns people-load <result file>"}


def people_load(file):
    p = load_profile()
    return {**people.load_book(file, p["book"]), "next": "Open People in the app to see each account's people and LinkedIn status"}


def _history(p):
    try:
        return History.load(p)
    except KitError:
        return None


def _touches(h):
    """email -> [{campaign, name, step, at}] for kit (and imported) campaigns, newest first."""
    names = {}
    out = {}
    if h is None:
        return out
    for email, recs in h.by_email.items():
        for r in recs:
            if not r["sent"] or not r["campaign"]:
                continue
            if r["campaign"] not in names:
                try:
                    names[r["campaign"]] = specs.load(r["campaign"])["name"]
                except KitError:
                    names[r["campaign"]] = r["campaign"]
            out.setdefault(email, []).append({"campaign": r["campaign"], "name": names[r["campaign"]],
                                              "step": r["step"], "at": r["at"]})
    for rows in out.values():
        rows.sort(key=lambda x: x["at"], reverse=True)
    return out


def people_accounts():
    b = people.book()
    if not b:
        return {"loaded": False, "accounts": []}
    h = _history(load_profile())
    li = people.linkedin()
    sent = {e for e, recs in h.by_email.items() if any(r["sent"] for r in recs)} if h else set()
    accounts = {}
    for x in b["people"]:
        a = accounts.setdefault(x["account_id"], {"account_id": x["account_id"], "account": x["account"],
                                                   "segment": x["segment"], "owner": x["owner"], "people": 0,
                                                   "connected": 0, "pending": 0, "emailed": 0, "replied": 0})
        a["people"] += 1
        status = li.get(x["id"], {}).get("status")
        a["connected"] += status == "CONNECTED"
        a["pending"] += status == "PENDING"
        a["emailed"] += x["email"] in sent
        a["replied"] += bool(h and x["email"] and h.replied(x["email"]))
    return {"loaded": True, "loaded_at": b["loaded_at"], "owners": b.get("owners", []),
            "accounts": sorted(accounts.values(), key=lambda a: a["account"].lower())}


def people_account(account_id):
    people.check_account(account_id)
    members = people.account_people(account_id)
    if not members:
        raise KitError("No one from that account in your book. Refresh the book (people-sql, people-load).")
    h = _history(load_profile())
    touches = _touches(h)
    li = people.linkedin()
    rows = []
    for x in members:
        status = li.get(x["id"], {})
        rows.append({**x, "linkedin": status.get("status", "NONE"), "linkedin_url": status.get("url"),
                     "touches": touches.get(x["email"], [])[:10],
                     "replied": bool(h and x["email"] and h.replied(x["email"])),
                     "bounced": bool(h and x["email"] and h.bounced(x["email"])),
                     "do_not_email": bool(h and x["email"] in h.dne)})
    return {"account_id": account_id, "account": members[0]["account"], "segment": members[0]["segment"],
            "owner": members[0]["owner"], "people": rows,
            "levels": people.LEVEL_NAMES, "loaded_at": (people.book() or {}).get("loaded_at")}


def linkedin_set(person_id, status, url=None):
    return {"person_id": person_id, **people.set_linkedin(person_id, status, url)}


# pipeline board --------------------------------------------------------------

def _board_state(cid):
    return specs.read_json(cid, "board.json", {}) or {}


def _compute_board(s, h, li):
    cid = s["id"]
    return boards.compute(s, _board_state(cid), specs.read_json(cid, "audience.json"), h.campaign_steps(cid), h,
                          specs.read_json(cid, "outcomes.json", []), li, time.time())


def board(cid):
    p, s = load_profile(), specs.load(cid)
    data = _compute_board(s, History.load(p), people.linkedin())
    return {**data, "id": cid, "campaign": s["name"], "stopped_label": "Stopped"}


def board_card(cid, email):
    p, s = load_profile(), specs.load(cid)
    h = History.load(p)
    email = (email or "").strip().lower()
    return {"email": email, "timeline": boards.timeline(email, h.campaign_steps(cid), h, specs.read_json(cid, "outcomes.json", []),
                                                          _board_state(cid).get("log", []))}


def board_move(cid, emails, stage_id):
    p, s = load_profile(), specs.load(cid)
    if not isinstance(emails, list) or not emails:
        raise KitError("Pick at least one card")
    state = _board_state(cid)
    stages = boards.DEFAULT_STAGES
    stage = next((x for x in stages if x["id"] == stage_id), None)
    if stage is None:
        raise KitError("That stage isn't on this board")
    current = {c["email"]: c for c in _compute_board(s, History.load(p), {})["cards"]}
    outcomes = specs.read_json(cid, "outcomes.json", [])
    manual, log = state.setdefault("manual", {}), state.setdefault("log", [])
    now, moved, logged = time.time(), 0, 0
    for email in {str(e).strip().lower() for e in emails}:
        card = current.get(email)
        if card is None or card["stopped"]:
            continue
        manual[email] = {"stage": stage_id, "at": now}
        log.append({"email": email, "stage": stage_id, "stage_name": stage["name"], "at": now})
        moved += 1
        kind = boards.OUTCOME_FOR.get(stage_id)
        same = {"meeting", "registered"} if kind == "meeting" else {kind}
        if kind and not any(o["email"] == email and o["kind"] in same for o in outcomes):
            outcomes.append({"email": email, "kind": kind, "note": "Moved on the board",
                             "at": datetime.now(timezone.utc).isoformat(timespec="seconds")})
            logged += 1
    state["log"] = log[-5000:]
    specs.write_json(cid, "board.json", state)
    if logged:
        specs.write_json(cid, "outcomes.json", outcomes)
    return {"moved": moved, "outcomes_logged": logged}


def _next_action(s, p, aud, status_, problems):
    locked = specs.locked_steps(s)
    if locked:
        if not aud:
            return "Load the people from Snowhouse (Audience tab) to re-check opt-outs"
        if len(s.get("followups") or []) <= locked - 1:
            room = p["limits"]["max_followups"] - (locked - 1)
            return (f"Imported with {locked} step(s) sent. Add follow-up {locked} on the Emails tab to continue"
                    if room > 0 else "All follow-ups are used for this campaign")
    if not s.get("variants"):
        return "Write the email versions (Emails tab or Ask Cortex Code)"
    if not aud:
        return "Load the audience (Ask Cortex Code to run the audience SQL)"
    if problems:
        return "Fix: " + problems[0]
    if status_["steps"].get(1, {}).get("sent", 0) == 0 and status_["steps"].get(1, {}).get("queued", 0) == 0:
        return "Run deliverability tests, then build and approve step 1"
    for n, f in status_["followups"].items():
        if f["ready_now"]:
            return f"Follow-up {n - 1} is ready for {f['ready_now']} people"
    return "Watch replies; follow-ups unlock after the business-day gap"


def home():
    p = load_profile(required=False)
    out = {"profile": {k: p.get(k) for k in ("name", "email", "role", "book", "limits", "required_tests")},
           "has_profile": bool(p.get("email")), "campaigns": []}
    if not out["has_profile"]:
        return out
    try:
        h = History.load(p)
        out["sender"] = {k: v for k, v in sender(p, "status").items() if k in ("stopped", "messages")}
        day_ago = time.time() - 86400
        out["sent_24h"] = sum(1 for recs in h.by_email.values() for r in recs if r["sent"] and r["at"] >= day_ago)
    except KitError as err:
        h, out["sender_error"] = None, str(err)
    for row in list_campaigns():
        s = specs.load(row["id"])
        if h is not None:
            st = _status(s, p, h)
            row.update({"steps": st["steps"], "replied": st["replied"], "bounced": st["bounced"]})
            try:
                b = _compute_board(s, h, people.linkedin())
                row["funnel"] = [{"name": x["name"], "count": b["counts"].get(x["id"], 0)} for x in b["stages"]]
            except (KitError, KeyError, ValueError):
                pass  # a funnel is a nice-to-have on the list; the board tab shows the real error
        out["campaigns"].append(row)
    return out


def campaign_detail(cid):
    p, s = load_profile(), specs.load(cid)
    aud = specs.read_json(cid, "audience.json")
    problems = specs.validate(s, p)
    try:
        st = _status(s, p, History.load(p))
    except KitError as err:
        st = {"steps": {n: {"sent": 0, "queued": 0} for n in _steps(s)}, "followups": {}, "replied": 0,
              "bounced": 0, "auto_replies": 0, "error": str(err)}
    lint_all = _lint_items(s, p)
    samples = {}
    for x in (aud or {}).get("included", []):
        samples.setdefault(x.get("variant"), x)
    emails = []
    locked = specs.locked_steps(s)
    for step in _steps(s):
        for key in s.get("variants") or {}:
            if step <= locked:
                n_sent = st["steps"].get(step, {}).get("sent", 0)
                emails.append({"step": step, "variant": key, "locked": True, "people": n_sent,
                               "subject": "; ".join((s.get("imported") or {}).get("subjects", [])[:3]) if step == 1
                               else f"Re: (each person's original subject)", "text": "", "html": "", "lint": [],
                               "tests": {}, "gate": []})
                continue
            person = samples.get(key) or {"first": "Alex", "account": "Example Co"}
            subject, text, html_ = render(s, step, key, person["first"], p, account=person.get("account"))
            t = deliverability.status(s, step, key, p)
            emails.append({"step": step, "variant": key, "subject": subject, "text": text, "html": html_,
                           "sample": person.get("first"), "people": sum(1 for x in (aud or {}).get("included", [])
                                                                       if x.get("variant") == key),
                           "lint": lint_all.get(f"{step}:{key}", []),
                           "tests": {"lint": (t.get("lint") or {}).get("passed"),
                                     "mail_tester": (t.get("mail_tester") or {}).get("score"),
                                     "glockapps": (t.get("glockapps") or {}).get("inbox_rate")},
                           "gate": deliverability.gate(s, step, [key], p)})
    batches = []
    bdir = specs.campaign_dir(cid) / "batches"
    if bdir.exists():
        for f in sorted(bdir.glob("*.json"), key=lambda x: x.stat().st_mtime, reverse=True)[:20]:
            b = json.loads(f.read_text())
            batches.append({"path": str(f), "name": f.stem, "messages": len(b.get("messages", [])),
                            "created": datetime.fromtimestamp(f.stat().st_mtime, timezone.utc).isoformat(timespec="minutes")})
    excluded = Counter(x["reason"] for x in (aud or {}).get("excluded", []))
    return {"spec": s, "problems": problems, "limits": p["limits"], "required_tests": p["required_tests"],
            "locked_steps": locked, "imported": s.get("imported"),
            "thresholds": {"mail_tester": p["min_mail_tester_score"], "glockapps": p["min_glockapps_inbox_rate"]},
            "audience": None if not aud else {
                "loaded_at": aud["loaded_at"], "source_rows": aud.get("source_rows"), "included": aud["included"],
                "excluded_by_reason": dict(excluded.most_common()), "excluded": len(aud["excluded"]),
                "warnings": aud.get("warnings", []), "unverified": unverified_count(cid)},
            "status": st, "emails": emails, "batches": batches,
            "pending_tests": specs.read_json(cid, "tests-pending.json", {}),
            "next": _next_action(s, p, aud, st, problems)}


KEYS = {"zerobounce": ("ZeroBounce", "Paste your ZeroBounce API key (zerobounce.net > API > API Keys). "
                                     "It goes straight into your Mac's Keychain; nobody else sees it."),
        "glockapps": ("GlockApps", "Paste your GlockApps API key. "
                                   "It goes straight into your Mac's Keychain; nobody else sees it.")}


def set_key(name, ask=None, call=None, store=None):
    """Ask for an API key in a macOS window, check it, and keep it in the Keychain. Never returns the key."""
    from . import config

    label, prompt = KEYS[name]
    value = (ask or config.ask_in_window)(prompt).strip()
    if not re.fullmatch(r"[A-Za-z0-9_-]{8,200}", value):
        raise KitError(f"That doesn't look like a {label} key; nothing was saved")
    out = {"saved": f"{label} key", "where": "macOS Keychain"}
    if name == "zerobounce":
        credits = int((call or verify._call)("getcredits", {"api_key": value}).get("Credits", -1))
        if credits < 0:
            raise KitError("ZeroBounce didn't accept that key; nothing was saved")
        out["credits"] = credits
    (store or config.store_keychain)(load_profile(required=False)["keychain"][name], value)
    return out
