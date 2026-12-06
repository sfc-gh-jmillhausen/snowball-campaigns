"""Everything the CLI and the app can do. Each function returns plain data; nothing prints.

The CLI (cli.py) and the local app (app/server.py) both call these, so every gate
lives in one place and the app can't do anything the CLI wouldn't allow.
"""
import json
import subprocess
import time
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

from . import __version__, audience, deliverability, guardrails, pages, sequence, verify
from . import spec as specs
from .batch import send_batch, test_batch
from .config import KitError, config_dir, data_dir, limits, load_profile, save_profile, write_private
from .copy_lint import lint_campaign
from .history import History, add_dne, sender
from .render import render

PROFILE_FIELDS = ("name", "email", "role", "timezone", "intro", "mail_tester_user", "glockapps_project_id",
                  "snowflake_connection", "footer_address", "sender_cmd")


def _audience(cid):
    data = specs.read_json(cid, "audience.json")
    if not data:
        raise KitError("No audience yet. Load it first (audience-sql, then audience-load).")
    return data


# profile ---------------------------------------------------------------------

def init(book=None, first_name=None, tests=None, verification_cache=None, signature_html=None, signature_text=None,
         campaign_gap_days=None, max_followups=None, daily_cap=None, **fields):
    p = load_profile(required=False)
    for field in PROFILE_FIELDS:
        if fields.get(field) is not None:
            p[field] = fields[field]
    if book is not None:
        p["book"] = [b.strip() for b in book.split(";") if b.strip()]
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
    if p.get("email") and signature_html and signature_text:
        env = config_dir() / "mail.env"
        write_private(env, "\n".join([
            f"SAFE_EMAIL_ADDRESS={p['email']}", f"SAFE_EMAIL_DISPLAY_NAME={p['name']}", "SAFE_EMAIL_PROVIDER=gmail",
            f"SAFE_EMAIL_TIMEZONE={p['timezone']}",
            f"SAFE_EMAIL_SIGNATURE_TEXT_PATH={Path(signature_text).expanduser().resolve()}",
            f"SAFE_EMAIL_SIGNATURE_HTML_PATH={Path(signature_html).expanduser().resolve()}",
            "SAFE_EMAIL_CREDENTIAL_BACKEND=keychain", "SAFE_EMAIL_MIN_INTERVAL_SECONDS=20",
            f"SAFE_EMAIL_MAX_MESSAGES_24H={p['limits']['daily_cap']}",
            f"SAFE_EMAIL_MAX_RECIPIENTS_24H={p['limits']['daily_cap']}",
            "SAFE_EMAIL_SEND_START_HOUR=9", "SAFE_EMAIL_SEND_END_HOUR=17", "SAFE_EMAIL_WEEKDAYS_ONLY=true",
            "SAFE_EMAIL_LIST_UNSUBSCRIBE_MAILTO=true",
            f"SAFE_EMAIL_VERIFICATION_CACHE_PATH={p['verification_cache']}",
            "SAFE_EMAIL_VERIFICATION_MAX_AGE_DAYS=90", ""]))
    return {"profile": str(config_dir() / "profile.json"), "missing": missing, "sender_env_file": str(env) if env else None,
            "limits": p["limits"], "required_tests": p["required_tests"]}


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
        checks.append({"check": "sender status", "ok": True,
                       "detail": {k: st.get(k) for k in ("enabled", "pause_reason") if k in st}})
    except KitError as err:
        check("safe-email-send installed and configured", False, str(err))
    for name, service in p["keychain"].items():
        if name == "glockapps" and "glockapps" not in p["required_tests"]:
            continue
        found = subprocess.run(["security", "find-generic-password", "-s", service], capture_output=True).returncode == 0
        check(f"Keychain item {service}", found, f'security add-generic-password -s {service} -a "$USER" -w')
    if "mail_tester" in p["required_tests"]:
        check("mail_tester_user set", p.get("mail_tester_user"), "snowball-campaigns init --mail-tester-user YOURPREFIX")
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
    """Apply an edit from the app. Only known fields; the result must still validate shape-wise."""
    s = specs.load(cid)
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
    specs.save(s)
    p = load_profile()
    return {"saved": True, "problems": specs.validate(s, p, need_copy=False), "lint": _lint_items(s, p)}


def ideas_sql(days=60, geo="NoAM"):
    p = load_profile()
    owners = ", ".join(audience.lit(o) for o in p["book"])
    return {"events_sql": f"""SELECT SALESFORCE_CAMPAIGN_START_DATE_AT AS START_DATE, SALESFORCE_CAMPAIGN_TYPE_CATEGORY AS KIND,
  SALESFORCE_CAMPAIGN_NAME AS NAME, SALESFORCE_CAMPAIGN_CITY AS CITY, SALESFORCE_CAMPAIGN_PERSONA AS PERSONA,
  SALESFORCE_CAMPAIGN_REGISTRATION_PAGE_URL AS REGISTRATION_URL
FROM SNOW_CERTIFIED.SALESFORCE_CAMPAIGN.DD_SALESFORCE_CAMPAIGN
WHERE IS_SALESFORCE_CAMPAIGN_EVENT_OR_WEBINAR AND NOT COALESCE(IS_SALESFORCE_CAMPAIGN_OPERATIONAL, FALSE)
  AND SALESFORCE_CAMPAIGN_GEO = {audience.lit(geo)}
  AND SALESFORCE_CAMPAIGN_START_DATE_AT BETWEEN DATEADD(day, 7, CURRENT_DATE()) AND DATEADD(day, {int(days)}, CURRENT_DATE())
  AND SALESFORCE_CAMPAIGN_REGISTRATION_PAGE_URL IS NOT NULL
ORDER BY START_DATE LIMIT 40""",
            "book_sql": f"""SELECT ACCOUNT_OWNER, ACCOUNT_NAME, ACCOUNT_CLEAN_TYPE, COUNT(*) AS PEOPLE,
  COUNT_IF(TYPE = 'Lead') AS LEADS, COUNT_IF(IS_BUILDER) AS BUILDERS,
  COUNT_IF(SENIORITY IN ('Manager','Director / Head of','VP','CxO / Founder')) AS LEADERS,
  COUNT_IF(NOT COALESCE(HAS_OPTED_OUT_OF_EMAIL, FALSE) AND NOT COALESCE(SALES_EMAIL_OPT_OUT, FALSE)) AS EMAILABLE
FROM {audience.TABLE}
WHERE ACCOUNT_OWNER IN ({owners}) AND EMAIL IS NOT NULL AND NOT COALESCE(IS_DELETED, FALSE)
GROUP BY ALL ORDER BY PEOPLE DESC LIMIT 60"""}


# audience --------------------------------------------------------------------

def audience_sql(cid, pad=False):
    return {"sql": audience.build_sql(specs.load(cid), pad=pad)}


def _load_audience(s, p, rows):
    h = History.load(p)
    inc, exc, warn = guardrails.evaluate(rows, s, p, h, time.time())
    specs.write_json(s["id"], "audience.json", {"loaded_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                                                 "source_rows": len(rows), "included": inc, "excluded": exc,
                                                 "warnings": warn})
    return {**guardrails.summary(inc, exc), "warnings": warn[:10], "next": "snowball-campaigns verify " + s["id"]}


def audience_load(cid, file):
    return _load_audience(specs.load(cid), load_profile(), audience.load_rows(file))


def audience_snow(cid):
    p, s = load_profile(), specs.load(cid)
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
    for step in _steps(s):
        for key in s.get("variants") or {}:
            ok, items = deliverability.run_lint(s, step, key, p)
            results[f"{step}:{key}"] = {"passed": ok, "items": items}
    return {"spec_problems": problems, "lint": results,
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
    # Test inboxes go through the same ZeroBounce gate as real recipients (1 credit each, cached 90 days).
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
    problems = specs.validate(s, p)
    if problems:
        raise KitError("Campaign file problems: " + "; ".join(problems))
    aud = _audience(cid)
    h = History.load(p)
    now = time.time()
    cap = min(max_ or p["limits"]["daily_cap"], p["limits"]["daily_cap"])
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
                     "show the user the preview; approve only on their explicit OK",
                     "safe-email-send resume --confirm RESUME (sends 9-5 weekdays via the worker)"]}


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
    return sender(load_profile(), "approve", batch_id, "--digest", digest, "--confirm", "APPROVE")


def cancel(batch_id):
    return sender(load_profile(), "cancel", batch_id)


def send_now():
    return sender(load_profile(), "send-now", "--confirm", "SEND")


def resume():
    return sender(load_profile(), "resume", "--confirm", "RESUME")


def pause():
    return sender(load_profile(), "pause")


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
    for n in list(_steps(s))[1:]:
        el, held = sequence.followup_candidates(s, n, h, p, time.time(), aud["included"])
        nxt[n] = {"ready_now": len(el), "held": dict(Counter(
            "Waiting on business days" if x["reason"].startswith("Only ") else x["reason"].split(";")[0].split(" (")[0]
            for x in held))}
    people = set(steps)
    return {"campaign": s["name"], "audience": len(aud["included"]), "steps": by_step,
            "replied": sum(h.replied(m) for m in people), "bounced": sum(h.bounced(m) for m in people),
            "auto_replies": sum(h.auto_replied(m) for m in people), "followups": nxt}


def replies(cid):
    p, s = load_profile(), specs.load(cid)
    h = History.load(p)
    people = {x["email"]: x for x in (specs.read_json(cid, "audience.json") or {}).get("included", [])}
    rows = []
    for email in h.campaign_steps(s["id"]):
        kinds = h.events.get(email, set())
        times = h.event_at.get(email, {})
        for kind in sorted(kinds & {"REPLY_CANDIDATE", "REPLY_REVIEW", "AUTO_REPLY", "BOUNCE_CANDIDATE"}):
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


# app views -------------------------------------------------------------------

def _next_action(s, p, aud, status_, problems):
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
        out["sender"] = {k: v for k, v in sender(p, "status").items() if k in ("enabled", "pause_reason", "messages")}
        day_ago = time.time() - 86400
        out["sent_24h"] = sum(1 for recs in h.by_email.values() for r in recs if r["sent"] and r["at"] >= day_ago)
    except KitError as err:
        h, out["sender_error"] = None, str(err)
    for row in list_campaigns():
        s = specs.load(row["id"])
        if h is not None:
            st = _status(s, p, h)
            row.update({"steps": st["steps"], "replied": st["replied"], "bounced": st["bounced"]})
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
    for step in _steps(s):
        for key in s.get("variants") or {}:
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
            "thresholds": {"mail_tester": p["min_mail_tester_score"], "glockapps": p["min_glockapps_inbox_rate"]},
            "audience": None if not aud else {
                "loaded_at": aud["loaded_at"], "source_rows": aud.get("source_rows"), "included": aud["included"],
                "excluded_by_reason": dict(excluded.most_common()), "excluded": len(aud["excluded"]),
                "warnings": aud.get("warnings", []), "unverified": unverified_count(cid)},
            "status": st, "emails": emails, "batches": batches,
            "pending_tests": specs.read_json(cid, "tests-pending.json", {}),
            "next": _next_action(s, p, aud, st, problems)}
