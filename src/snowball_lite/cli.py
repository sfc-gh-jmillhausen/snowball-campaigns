"""snowball-lite command line. Every command prints JSON (or a file path) for the skills to read.

Order for a campaign:
  new -> (write copy in campaign.json) -> audience-sql/audience-load -> verify -> lint
  -> test (mail-tester, glockapps) -> readout -> batch --step 1 -> safe-email-send prepare/preview/approve
  -> status / batch --step 2..4 for follow-ups -> report
"""
import argparse
import json
import subprocess
import sys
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


def out(value):
    print(json.dumps(value, indent=1, default=str))


def _audience(cid):
    data = specs.read_json(cid, "audience.json")
    if not data:
        raise KitError("No audience yet. Run audience-sql then audience-load.")
    return data


def cmd_init(a):
    p = load_profile(required=False)
    for field in ("name", "email", "role", "timezone", "intro", "mail_tester_user", "glockapps_project_id",
                  "snowflake_connection", "footer_address", "sender_cmd"):
        if getattr(a, field, None) is not None:
            p[field] = getattr(a, field)
    if a.book is not None:
        p["book"] = [b.strip() for b in a.book.split(";") if b.strip()]
    if a.first_name:
        p["first_name"] = a.first_name
    elif p.get("name") and not p.get("first_name"):
        p["first_name"] = p["name"].split(" ")[0]
    if a.tests is not None:
        p["required_tests"] = ["lint", *[t for t in a.tests.split(",") if t and t != "lint"]]
    for key in ("campaign_gap_days", "max_followups", "daily_cap"):
        if getattr(a, key, None) is not None:
            p["limits"][key] = getattr(a, key)
    p["limits"] = limits(p)
    if a.verification_cache:
        p["verification_cache"] = str(Path(a.verification_cache).expanduser())
    missing = [k for k in ("name", "email", "book") if not p.get(k)]
    if p.get("email") and not p["email"].endswith("@snowflake.com"):
        raise KitError("Use your @snowflake.com address")
    save_profile(p)
    env = None
    if p.get("email") and a.signature_html and a.signature_text:
        env = config_dir() / "mail.env"
        write_private(env, "\n".join([
            f"SAFE_EMAIL_ADDRESS={p['email']}", f"SAFE_EMAIL_DISPLAY_NAME={p['name']}", "SAFE_EMAIL_PROVIDER=gmail",
            f"SAFE_EMAIL_TIMEZONE={p['timezone']}",
            f"SAFE_EMAIL_SIGNATURE_TEXT_PATH={Path(a.signature_text).expanduser().resolve()}",
            f"SAFE_EMAIL_SIGNATURE_HTML_PATH={Path(a.signature_html).expanduser().resolve()}",
            "SAFE_EMAIL_CREDENTIAL_BACKEND=keychain", "SAFE_EMAIL_MIN_INTERVAL_SECONDS=20",
            f"SAFE_EMAIL_MAX_MESSAGES_24H={p['limits']['daily_cap']}",
            f"SAFE_EMAIL_MAX_RECIPIENTS_24H={p['limits']['daily_cap']}",
            "SAFE_EMAIL_SEND_START_HOUR=9", "SAFE_EMAIL_SEND_END_HOUR=17", "SAFE_EMAIL_WEEKDAYS_ONLY=true",
            "SAFE_EMAIL_LIST_UNSUBSCRIBE_MAILTO=true",
            f"SAFE_EMAIL_VERIFICATION_CACHE_PATH={p['verification_cache']}",
            "SAFE_EMAIL_VERIFICATION_MAX_AGE_DAYS=90", ""]))
    out({"profile": str(config_dir() / "profile.json"), "missing": missing, "sender_env_file": str(env) if env else None,
         "limits": p["limits"], "required_tests": p["required_tests"]})


def cmd_doctor(a):
    p = load_profile()
    checks = []

    def check(name, ok, fix=""):
        checks.append({"check": name, "ok": bool(ok), **({"fix": fix} if not ok else {})})

    check("profile has name, email, book", p.get("name") and p.get("email") and p.get("book"), "snowball-lite init ...")
    try:
        st = sender(p, "status")
        check("safe-email-send installed and configured", True)
        cfg = Path.home() / ".config" / "safe-email-send" / "config.json"
        sc = json.loads(cfg.read_text()) if cfg.exists() else {}
        check("sender address matches profile", sc.get("address") == p.get("email"),
              "safe-email-send setup --env-file ~/.config/snowball-lite/mail.env")
        check("sender ZeroBounce gate uses the kit cache", sc.get("verification_cache_path") == p["verification_cache"],
              "re-run safe-email-send setup with the kit's mail.env")
        check("sender daily cap within kit limit", int(sc.get("max_messages_24h", 10**6)) <= p["limits"]["daily_cap"],
              "re-run safe-email-send setup with the kit's mail.env")
        checks.append({"check": "sender status", "ok": True, "detail": {k: st.get(k) for k in ("enabled", "paused", "pause_reason") if k in st}})
    except KitError as err:
        check("safe-email-send installed and configured", False, str(err))
    for name, service in p["keychain"].items():
        if name == "glockapps" and "glockapps" not in p["required_tests"]:
            continue
        found = subprocess.run(["security", "find-generic-password", "-s", service], capture_output=True).returncode == 0
        check(f"Keychain item {service}", found, f'security add-generic-password -s {service} -a "$USER" -w')
    if "mail_tester" in p["required_tests"]:
        check("mail_tester_user set", p.get("mail_tester_user"), "snowball-lite init --mail-tester-user YOURPREFIX")
    if "glockapps" in p["required_tests"]:
        check("glockapps_project_id set", p.get("glockapps_project_id"), "snowball-lite init --glockapps-project-id ID")
    out({"ok": all(c["ok"] for c in checks), "checks": checks, "version": __version__})


def cmd_new(a):
    s = specs.new(a.name, a.type, load_profile())
    out({"id": s["id"], "file": str(specs.campaign_dir(s["id"]) / "campaign.json")})


def cmd_list(a):
    rows = []
    for cid in specs.all_ids():
        s = specs.load(cid)
        aud = specs.read_json(cid, "audience.json") or {}
        rows.append({"id": cid, "name": s["name"], "type": s["type"], "people": len(aud.get("included", []))})
    out(rows)


def cmd_ideas_sql(a):
    p = load_profile()
    owners = ", ".join(audience.lit(o) for o in p["book"])
    out({"events_sql": f"""SELECT SALESFORCE_CAMPAIGN_START_DATE_AT AS START_DATE, SALESFORCE_CAMPAIGN_TYPE_CATEGORY AS KIND,
  SALESFORCE_CAMPAIGN_NAME AS NAME, SALESFORCE_CAMPAIGN_CITY AS CITY, SALESFORCE_CAMPAIGN_PERSONA AS PERSONA,
  SALESFORCE_CAMPAIGN_REGISTRATION_PAGE_URL AS REGISTRATION_URL
FROM SNOW_CERTIFIED.SALESFORCE_CAMPAIGN.DD_SALESFORCE_CAMPAIGN
WHERE IS_SALESFORCE_CAMPAIGN_EVENT_OR_WEBINAR AND NOT COALESCE(IS_SALESFORCE_CAMPAIGN_OPERATIONAL, FALSE)
  AND SALESFORCE_CAMPAIGN_GEO = {audience.lit(a.geo)}
  AND SALESFORCE_CAMPAIGN_START_DATE_AT BETWEEN DATEADD(day, 7, CURRENT_DATE()) AND DATEADD(day, {int(a.days)}, CURRENT_DATE())
  AND SALESFORCE_CAMPAIGN_REGISTRATION_PAGE_URL IS NOT NULL
ORDER BY START_DATE LIMIT 40""",
         "book_sql": f"""SELECT ACCOUNT_OWNER, ACCOUNT_NAME, ACCOUNT_CLEAN_TYPE, COUNT(*) AS PEOPLE,
  COUNT_IF(TYPE = 'Lead') AS LEADS, COUNT_IF(IS_BUILDER) AS BUILDERS,
  COUNT_IF(SENIORITY IN ('Manager','Director / Head of','VP','CxO / Founder')) AS LEADERS,
  COUNT_IF(NOT COALESCE(HAS_OPTED_OUT_OF_EMAIL, FALSE) AND NOT COALESCE(SALES_EMAIL_OPT_OUT, FALSE)) AS EMAILABLE
FROM {audience.TABLE}
WHERE ACCOUNT_OWNER IN ({owners}) AND EMAIL IS NOT NULL AND NOT COALESCE(IS_DELETED, FALSE)
GROUP BY ALL ORDER BY PEOPLE DESC LIMIT 60"""})


def cmd_audience_sql(a):
    s = specs.load(a.id)
    out({"sql": audience.build_sql(s, pad=a.pad)})


def _load_audience(s, p, rows):
    h = History.load(p)
    inc, exc, warn = guardrails.evaluate(rows, s, p, h, time.time())
    specs.write_json(s["id"], "audience.json", {"loaded_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                                                 "source_rows": len(rows), "included": inc, "excluded": exc,
                                                 "warnings": warn})
    out({**guardrails.summary(inc, exc), "warnings": warn[:10], "next": "snowball-lite verify " + s["id"]})


def cmd_audience_load(a):
    p, s = load_profile(), specs.load(a.id)
    _load_audience(s, p, audience.load_rows(a.file))


def cmd_audience(a):
    p, s = load_profile(), specs.load(a.id)
    rows = audience.run_snow(audience.build_sql(s), p.get("snowflake_connection"))
    path = specs.campaign_dir(a.id) / "audience.result.json"
    write_private(path, json.dumps(rows, default=str))
    _load_audience(s, p, audience.load_rows(path))


def cmd_verify(a):
    p, s = load_profile(), specs.load(a.id)
    aud = _audience(a.id)
    res = verify.verify([x["email"] for x in aud["included"]], p)
    keep, dropped = [], []
    for x in aud["included"]:
        r = res.get(x["email"], {})
        if verify.verdict(r) == "send":
            keep.append({**x, "zerobounce": r.get("status")})
        else:
            dropped.append({**x, "reason": f"ZeroBounce {r.get('status', 'unchecked')}"})
    aud["included"], aud["excluded"] = keep, aud["excluded"] + dropped
    specs.write_json(a.id, "audience.json", aud)
    out({"verified": len(res), "kept": len(keep), "dropped": len(dropped),
         "dropped_by_status": dict(Counter(d["reason"] for d in dropped))})


def cmd_lint(a):
    p, s = load_profile(), specs.load(a.id)
    problems = specs.validate(s, p)
    results = {}
    for step in range(1, 2 + len(s.get("followups") or [])):
        for key in s.get("variants") or {}:
            ok, items = deliverability.run_lint(s, step, key, p)
            results[f"{step}:{key}"] = {"passed": ok, "items": items}
    out({"spec_problems": problems, "lint": results,
         "passed": not problems and all(r["passed"] for r in results.values())})


def cmd_readout(a):
    p, s = load_profile(), specs.load(a.id)
    aud = _audience(a.id)
    lint = lint_campaign(s, p)
    page = pages.readout(s, p, aud["included"], aud["excluded"], aud.get("warnings", []),
                         specs.read_json(a.id, "tests.json", {}), lint)
    path = specs.campaign_dir(a.id) / "readout.html"
    write_private(path, page)
    out({"readout": str(path)})


def _batch_file(cid, name, batch):
    path = specs.campaign_dir(cid) / "batches" / f"{name}-{int(time.time())}.json"
    write_private(path, json.dumps(batch, indent=1))
    return path


def cmd_test(a):
    p, s = load_profile(), specs.load(a.id)
    if a.variant not in (s.get("variants") or {}):
        raise KitError(f"No variant {a.variant}")
    ok, items = deliverability.run_lint(s, a.step, a.variant, p)
    if not ok:
        out({"lint_passed": False, "items": items, "next": "fix the copy, then rerun test"})
        return
    now = time.time()
    pending = specs.read_json(a.id, "tests-pending.json", {})
    key = f"{a.step}:{a.variant}:{a.kind}"
    if a.kind == "mail-tester":
        token, address = deliverability.mail_tester_address(p)
        recipients, extra = [address], None
        pending[key] = {"token": token, "address": address}
    else:
        g = deliverability.glockapps_start(p, f"{s['name']} step {a.step} {a.variant}")
        recipients, extra = g["seeds"], g["insert_in_body"] or None
        pending[key] = {"test_id": g["test_id"], "seeds": len(g["seeds"])}
    # Test inboxes go through the same ZeroBounce gate as real recipients (1 credit each, cached 90 days).
    res = verify.verify(recipients, p)
    usable = [r for r in recipients if verify.verdict(res.get(r)) == "send"]
    if not usable:
        raise KitError("ZeroBounce did not pass any test address; rerun later")
    batch = test_batch(s, a.step, a.variant, usable, p, now, a.kind, extra_line=extra)
    path = _batch_file(a.id, f"test-{a.kind}-step{a.step}-{a.variant}", batch)
    specs.write_json(a.id, "tests-pending.json", pending)
    out({"test_batch": str(path), "recipients": len(usable), "skipped_by_zerobounce": len(recipients) - len(usable),
         "next": [f"safe-email-send prepare {path}", "safe-email-send preview BATCH_ID",
                  "approve after the user reviews it, then safe-email-send send-now --confirm SEND",
                  f"wait ~5-10 min, then snowball-lite test-result {a.id} --step {a.step} --variant {a.variant} --kind {a.kind}"]})


def cmd_test_result(a):
    p, s = load_profile(), specs.load(a.id)
    pending = specs.read_json(a.id, "tests-pending.json", {})
    info = pending.get(f"{a.step}:{a.variant}:{a.kind}")
    if not info:
        raise KitError("No pending test of that kind; run `snowball-lite test` first")
    if a.kind == "mail-tester":
        score, title = deliverability.mail_tester_fetch(p, info["token"])
        if score is None:
            out({"ready": False, "detail": title or "not received yet; wait a few minutes"})
            return
        entry = deliverability.record(s, a.step, a.variant, p, "mail_tester",
                                      {"score": score, "title": title, "address": info["address"]})
        passed = score >= p["min_mail_tester_score"]
    else:
        r = deliverability.glockapps_fetch(p, info["test_id"])
        if not r["finished"]:
            out({"ready": False, "detail": "GlockApps test still running", **r})
            return
        entry = deliverability.record(s, a.step, a.variant, p, "glockapps", {**r, "test_id": info["test_id"]})
        passed = (r["inbox_rate"] or 0) >= p["min_glockapps_inbox_rate"]
    out({"ready": True, "passed": passed, "result": entry})


def cmd_batch(a):
    p, s = load_profile(), specs.load(a.id)
    problems = specs.validate(s, p)
    if problems:
        raise KitError("Campaign file problems: " + "; ".join(problems))
    aud = _audience(a.id)
    h = History.load(p)
    now = time.time()
    cap = min(a.max or p["limits"]["daily_cap"], p["limits"]["daily_cap"])
    cache = verify.load_cache(p)
    if a.step == 1:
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
        people, held = sequence.followup_candidates(s, a.step, h, p, now, aud["included"])
    ready = []
    for x in people:
        if not verify.fresh(cache.get(x["email"])) or verify.verdict(cache.get(x["email"])) != "send":
            held.append({**x, "reason": "ZeroBounce result missing or stale; run verify"})
        else:
            ready.append(x)
    keys = sorted({x["variant"] for x in ready})
    gate = deliverability.gate(s, a.step, keys, p) if ready else []
    if gate:
        out({"blocked": True, "problems": gate, "ready": len(ready)})
        return
    if not ready:
        out({"blocked": False, "ready": 0, "held": len(held),
             "held_by_reason": dict(Counter(x["reason"] for x in held))})
        return
    wave, later = ready[:cap], len(ready) - min(cap, len(ready))
    path = _batch_file(a.id, f"step{a.step}", send_batch(s, a.step, wave, p, now))
    out({"batch": str(path), "messages": len(wave), "left_for_next_wave": later, "held": len(held),
         "held_by_reason": dict(Counter(x["reason"] for x in held)),
         "next": [f"safe-email-send prepare {path}", "safe-email-send preview BATCH_ID",
                  "show the user the preview; approve only on their explicit OK",
                  "safe-email-send resume --confirm RESUME (sends 9-5 weekdays via the worker)"]})


def cmd_status(a):
    p, s = load_profile(), specs.load(a.id)
    h = History.load(p)
    steps = h.campaign_steps(s["id"])
    aud = specs.read_json(a.id, "audience.json") or {"included": []}
    by_step = {n: {"sent": 0, "queued": 0} for n in range(1, 2 + len(s.get("followups") or []))}
    for recs in steps.values():
        for n, r in recs.items():
            if n in by_step:
                by_step[n]["sent" if r["sent"] else "queued"] += 1
    nxt = {}
    for n in range(2, 2 + len(s.get("followups") or [])):
        el, held = sequence.followup_candidates(s, n, h, p, time.time(), aud["included"])
        nxt[n] = {"ready_now": len(el), "held": dict(Counter(x["reason"].split(" of ")[0] for x in held))}
    people = set(steps)
    out({"campaign": s["name"], "audience": len(aud["included"]), "steps": by_step,
         "replied": sum(h.replied(m) for m in people), "bounced": sum(h.bounced(m) for m in people),
         "auto_replies": sum(h.auto_replied(m) for m in people), "followups": nxt})


def cmd_replies(a):
    """Replies, auto-replies and bounces for a campaign, for the user to read and act on."""
    p, s = load_profile(), specs.load(a.id)
    h = History.load(p)
    people = {x["email"]: x for x in (specs.read_json(a.id, "audience.json") or {}).get("included", [])}
    rows = []
    for email, steps in h.campaign_steps(s["id"]).items():
        kinds = h.events.get(email, set())
        times = h.event_at.get(email, {})
        for kind in sorted(kinds & {"REPLY_CANDIDATE", "REPLY_REVIEW", "AUTO_REPLY", "BOUNCE_CANDIDATE"}):
            x = people.get(email, {})
            rows.append({"email": email, "name": f"{x.get('first', '')} {x.get('last') or ''}".strip(),
                         "account": x.get("account"), "event": kind,
                         "at": datetime.fromtimestamp(times.get(kind, 0), timezone.utc).isoformat(timespec="minutes"),
                         "do_not_email": email in h.dne})
    out(sorted(rows, key=lambda r: r["at"], reverse=True))


def cmd_unsubscribe(a):
    p = load_profile()
    email = a.email.strip().lower()
    add_dne(email, a.reason)
    sender(p, "suppress", email, "--reason", a.reason)
    out({"do_not_email": email, "sender_suppressed": True})


def cmd_outcome(a):
    specs.load(a.id)
    rows = specs.read_json(a.id, "outcomes.json", [])
    rows.append({"email": a.email.lower(), "kind": a.kind, "note": a.note or "",
                 "at": datetime.now(timezone.utc).isoformat(timespec="seconds")})
    specs.write_json(a.id, "outcomes.json", rows)
    out({"recorded": rows[-1]})


def _campaign_data(ids, p, h):
    rows = []
    for cid in ids:
        s = specs.load(cid)
        steps = h.campaign_steps(cid)
        if not steps:
            continue
        rows.append({"spec": s, "steps": steps, "history": h,
                     "audience": (specs.read_json(cid, "audience.json") or {}).get("included", []),
                     "outcomes": specs.read_json(cid, "outcomes.json", [])})
    return rows


def cmd_opps_sql(a):
    p = load_profile()
    h = History.load(p)
    data = _campaign_data(a.ids or specs.all_ids(), p, h)
    accts, first = set(), None
    for c in data:
        emails = set(c["steps"])
        accts |= {x["account_id"] for x in c["audience"] if x["email"] in emails}
        t = min(r["at"] for recs in c["steps"].values() for r in recs.values())
        first = t if first is None else min(first, t)
    if not accts:
        raise KitError("No sent campaigns yet")
    start = datetime.fromtimestamp(first, timezone.utc).date().isoformat()
    ids = ", ".join(audience.lit(x) for x in sorted(accts))
    out({"window": f"since {start}", "sql": f"""SELECT COUNT(DISTINCT SALESFORCE_OPPORTUNITY_ID) AS OPPS,
  COUNT(DISTINCT SALESFORCE_ACCOUNT_ID) AS ACCOUNTS
FROM SNOW_CERTIFIED.SALESFORCE_OPPORTUNITY.DD_SALESFORCE_OPPORTUNITY
WHERE NOT COALESCE(IS_SALESFORCE_OPPORTUNITY_DELETED, FALSE)
  AND SALESFORCE_OPPORTUNITY_CREATED_AT >= '{start}'
  AND SALESFORCE_ACCOUNT_ID IN ({ids})"""})


def cmd_report(a):
    p = load_profile()
    h = History.load(p)
    data = _campaign_data(a.ids or specs.all_ids(), p, h)
    opps = None
    if a.opps:
        r = audience.first_row(a.opps)
        opps = {"opps": int(r.get("OPPS", 0)), "accounts": int(r.get("ACCOUNTS", 0)), "window": a.window or ""}
    page, rows, total = pages.results(data, p, opps)
    path = data_dir() / "results.html"
    write_private(path, page)
    out({"report": str(path), "totals": total, "campaigns": rows})


def parser():
    root = argparse.ArgumentParser(prog="snowball-lite", description=__doc__,
                                   formatter_class=argparse.RawDescriptionHelpFormatter)
    root.add_argument("--version", action="version", version=__version__)
    sub = root.add_subparsers(dest="command", required=True)
    i = sub.add_parser("init", help="Create or update your profile (no network)")
    for flag in ("name", "first-name", "email", "role", "book", "timezone", "intro", "signature-html", "signature-text",
                 "mail-tester-user", "glockapps-project-id", "tests", "snowflake-connection", "footer-address",
                 "verification-cache", "sender-cmd"):
        i.add_argument(f"--{flag}")
    for flag in ("campaign-gap-days", "max-followups", "daily-cap"):
        i.add_argument(f"--{flag}", type=int)
    sub.add_parser("doctor", help="Check profile, sender, keys")
    n = sub.add_parser("new", help="Start a campaign file")
    n.add_argument("name")
    n.add_argument("--type", required=True, choices=sorted(specs.TYPES))
    sub.add_parser("list")
    ideas = sub.add_parser("ideas-sql", help="SQL for upcoming events and a snapshot of your book")
    ideas.add_argument("--days", type=int, default=60)
    ideas.add_argument("--geo", default="NoAM")
    for name, help_ in (("audience-sql", "Print the audience SQL"), ("verify", "ZeroBounce the included people"),
                        ("lint", "Copy and spam checks on every step/version"), ("readout", "HTML: who gets what, why, exact email"),
                        ("status", "Sent, replies, follow-ups due"), ("audience", "Run the audience via snow CLI"),
                        ("replies", "Replies, auto-replies and bounces to review")):
        c = sub.add_parser(name, help=help_)
        c.add_argument("id")
        if name == "audience-sql":
            c.add_argument("--pad", action="store_true", help="add a pad column so the SQL tool saves the result to a file")
    al = sub.add_parser("audience-load", help="Apply guardrails to an audience result file")
    al.add_argument("id")
    al.add_argument("file")
    for name in ("test", "test-result"):
        t = sub.add_parser(name)
        t.add_argument("id")
        t.add_argument("--step", type=int, default=1)
        t.add_argument("--variant", required=True)
        t.add_argument("--kind", required=True, choices=["mail-tester", "glockapps"])
    b = sub.add_parser("batch", help="Build the send batch for a step (gated)")
    b.add_argument("id")
    b.add_argument("--step", type=int, default=1)
    b.add_argument("--max", type=int)
    u = sub.add_parser("unsubscribe", help="Add to do-not-email and suppress in the sender")
    u.add_argument("email")
    u.add_argument("--reason", default="Replied unsubscribe")
    o = sub.add_parser("outcome", help="Record a meeting, registration or opportunity")
    o.add_argument("id")
    o.add_argument("email")
    o.add_argument("kind", choices=["meeting", "registered", "opportunity"])
    o.add_argument("--note")
    os_ = sub.add_parser("opps-sql", help="SQL: opps created at touched accounts since the first send")
    os_.add_argument("ids", nargs="*")
    r = sub.add_parser("report", help="HTML results across campaigns")
    r.add_argument("ids", nargs="*")
    r.add_argument("--opps", help="result file of the opps-sql query")
    r.add_argument("--window")
    return root


COMMANDS = {"init": cmd_init, "doctor": cmd_doctor, "new": cmd_new, "list": cmd_list, "ideas-sql": cmd_ideas_sql,
            "audience-sql": cmd_audience_sql, "audience-load": cmd_audience_load, "audience": cmd_audience,
            "verify": cmd_verify, "lint": cmd_lint, "readout": cmd_readout, "test": cmd_test,
            "test-result": cmd_test_result, "batch": cmd_batch, "status": cmd_status, "unsubscribe": cmd_unsubscribe,
            "replies": cmd_replies,
            "outcome": cmd_outcome, "opps-sql": cmd_opps_sql, "report": cmd_report}


def main(argv=None):
    args = parser().parse_args(argv)
    try:
        COMMANDS[args.command](args)
    except KitError as err:
        print(json.dumps({"error": str(err)}), file=sys.stderr)
        raise SystemExit(2)


if __name__ == "__main__":
    main()
