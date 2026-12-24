"""The sender bridge: connects this Mac's sender to the Snowball app in Snowhouse.

The web app (Snowhouse SAR) is where you see and track campaigns; you build and approve them in Cortex
Code (see approvals.py). The app never sends. This process
runs on your laptop with your own Snowhouse login, Gmail and Keychain keys, and does everything
that needs them, using the same kit code the CLI uses:

  pull   approved batches (older app versions) and the work the app asked for (SC_AGENT_PULL, scoped to you)
  run    audience (Snowhouse query + guardrails + ZeroBounce), batch previews, deliverability tests
  send   approved batches go to safe-email-send after the guardrails are re-checked
  push   heartbeat, the sender ledger (no bodies), ZeroBounce results, outcomes (SC_AGENT_PUSH)

The procedures resolve you from CURRENT_USER(), so this process can only read and write your rows.
"""
import hashlib
import json
import os
import re
import socket
import subprocess
import threading
import time
import traceback
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

from . import __version__, audience, deliverability, guardrails, launch, service, update, verify
from . import spec as specs
from .config import KitError, data_dir, limits, load_profile, save_profile, write_private
from . import history
from .history import History, add_dne, imports_path, load_dne, load_rules, sender

WAREHOUSE = "SNOWHOUSE"  # IT data platform: DML and DDL go here, not SNOWADHOC
POLL_SECONDS = 15
WATCHDOG_SECONDS = 45 * 60  # longest a cycle may run (big audiences and ZeroBounce checks take a while)
SIGN_IN_LATER_SECONDS = 2 * 3600  # "Later" on the Snowhouse sign-in window
SIGN_IN_RETRY_SECONDS = 600  # after "Sign in", before asking again if the browser sign-in wasn't finished
LEDGER_SECONDS = 60
SYNC_SECONDS = 300
TEST_WAIT_SECONDS = 1800
CHUNK = 400
DISPLAY = ("name", "account", "variant", "account_id")


def now_iso():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def state_path():
    return data_dir() / "sender-bridge.json"


def load_state():
    p = state_path()
    return json.loads(p.read_text()) if p.exists() else {"messages": {}, "waiting": []}


def save_state(st):
    write_private(state_path(), json.dumps(st))


def digest(messages):
    """What the user approves: the exact sender-ready messages, nothing else."""
    clean = [{k: v for k, v in m.items() if k not in DISPLAY} for m in messages]
    return hashlib.sha256(json.dumps(clean, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def _private_sign_in_cache():
    """On a Mac the connector keeps the Snowhouse sign-in in the Keychain, and macOS asks "Python wants
    to use your confidential information" whenever a different Python reads it (another Snowflake tool,
    or a Python upgrade). Keep the kit's own copy in a private file instead: the connector's Linux
    behaviour, owner-only (0600) and checked by the connector before every read."""
    try:
        from snowflake.connector import token_cache as tc
    except Exception:
        return
    if getattr(tc.TokenCache, "_snowball_private", False) or not hasattr(tc, "FileTokenCache"):
        return
    folder = data_dir() / "snowflake-sign-in"
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    folder.chmod(0o700)
    os.environ["SF_TEMPORARY_CREDENTIAL_CACHE_DIR"] = str(folder)
    # Never fall back to the Keychain: without the file, the worst case is a browser sign-in, not a
    # macOS password prompt.
    noop, keychain = getattr(tc, "NoopTokenCache", None), tc.TokenCache.make

    def make(skip_file_permissions_check=False):
        return tc.FileTokenCache.make(skip_file_permissions_check) or (
            noop() if noop else keychain(skip_file_permissions_check))

    tc.TokenCache.make = staticmethod(make)
    tc.TokenCache._snowball_private = True


def _keep_signed_in(connection_name):
    """Browser sign-in (OAUTH_AUTHORIZATION_CODE) only lasts one 10-minute access token unless the
    connection asks for a refresh token, so without this every reconnect opens a new browser tab.
    Ask for one when the connection doesn't already."""
    try:
        from snowflake.connector.config_manager import CONFIG_MANAGER

        c = CONFIG_MANAGER["connections"].get(connection_name) or {}
    except Exception:
        return {}
    if str(c.get("authenticator", "")).lower() == "oauth_authorization_code" and not c.get("oauth_scope"):
        return {"oauth_scope": "refresh_token"}
    return {}


class Snowhouse:
    def __init__(self, profile, role=None, qmark=False):
        import snowflake.connector  # imported here so the CLI works without it
        self.schema = profile.get("state_schema") or ""
        if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_$]*\.[A-Za-z_][A-Za-z0-9_$]*", self.schema):
            raise KitError("No state_schema in your profile. Connect to the app: "
                           "snowball-campaigns init --snowflake-connection <Snowhouse connection name>")
        kwargs = {"client_store_temporary_credential": True, "session_parameters": {"QUERY_TAG": "snowball-sender"},
                  # socket_timeout catches a dropped VPN or Wi-Fi (a read that hears nothing for a minute).
                  # network_timeout caps a whole query: publishing a big audience can take minutes.
                  "login_timeout": 120, "network_timeout": 900, "socket_timeout": 60}
        if profile.get("snowflake_connection"):
            kwargs["connection_name"] = profile["snowflake_connection"]
            kwargs.update(_keep_signed_in(profile["snowflake_connection"]))
        # Writes must never land on an ad hoc (SELECT-only) warehouse such as SNOWADHOC.
        wh = (profile.get("snowflake_warehouse") or WAREHOUSE).upper()
        if "ADHOC" in wh:
            raise KitError(f"{wh} is for ad hoc SELECTs only. Set snowflake_warehouse to SNOWHOUSE or your team's warehouse.")
        kwargs["warehouse"] = wh
        if role:
            kwargs["role"] = role
        if qmark:
            kwargs["paramstyle"] = "qmark"
        _private_sign_in_cache()
        self.conn = snowflake.connector.connect(**kwargs)
        cur = self.conn.cursor()
        try:
            cur.execute(f'USE WAREHOUSE "{wh}"')
            cur.execute("SELECT CURRENT_WAREHOUSE()")
            if (cur.fetchone()[0] or "").upper() != wh:
                raise KitError(f"Couldn't use warehouse {wh}; ask for USAGE on it or set snowflake_warehouse")
        finally:
            cur.close()

    def call(self, proc, payload=None):
        cur = self.conn.cursor()
        try:
            if payload is None:
                cur.execute(f"CALL {self.schema}.{proc}()")
            else:
                cur.execute(f"CALL {self.schema}.{proc}(PARSE_JSON(%s))", (json.dumps(payload, default=str),))
            raw = cur.fetchone()[0]
        finally:
            cur.close()
        out = json.loads(raw) if isinstance(raw, str) else raw
        if isinstance(out, dict) and out.get("error"):
            raise KitError(out["error"])
        return out

    def rows(self, sql):
        from snowflake.connector import DictCursor
        cur = self.conn.cursor(DictCursor)
        try:
            cur.execute(sql)
            return cur.fetchall()
        finally:
            cur.close()

    def push(self, payload):
        """Send in chunks so a big first sync stays well under statement limits."""
        lists = {k: v for k, v in payload.items() if isinstance(v, list)}
        rest = {k: v for k, v in payload.items() if not isinstance(v, list)}
        if not any(len(v) > CHUNK for v in lists.values()):
            return self.call("SC_AGENT_PUSH", payload)
        self.call("SC_AGENT_PUSH", {**rest, **{k: v for k, v in lists.items() if len(v) <= CHUNK}})
        for k, v in lists.items():
            if len(v) > CHUNK:
                for i in range(0, len(v), CHUNK):
                    self.call("SC_AGENT_PUSH", {k: v[i:i + CHUNK]})
        return {"ok": True}


# profile and campaign mirrors -------------------------------------------------

def sync_profile(remote):
    """The app owns your settings; keep the local profile (keys, paths) and take the rest from it."""
    p = load_profile()
    for key in ("first_name", "timezone", "book", "required_tests", "footer_address"):
        if remote.get(key) is not None:
            p[key] = remote[key]
    if remote.get("limits"):
        p["limits"] = {**p["limits"], **remote["limits"]}
    p["limits"] = limits(p)
    if "lint" not in p["required_tests"]:
        p["required_tests"] = ["lint", *p["required_tests"]]
    save_profile(p)
    merge_import_rules(remote.get("import_rules"))
    apply_daily_cap(p["limits"]["daily_cap"])
    return load_profile()


def apply_daily_cap(cap):
    """The app's daily limit is the one the email tool enforces too (only rewritten when it differs)."""
    cfg = Path.home() / ".config" / "safe-email-send" / "config.json"
    if not cfg.exists():
        return
    sc = json.loads(cfg.read_text())
    if sc.get("max_messages_24h") != cap or sc.get("max_recipients_24h") != cap:
        service.set_daily_cap(cap)


def merge_import_rules(remote):
    """Which older sends belong to which campaign (from `import`). The app keeps them so a new Mac knows that
    the people in an imported campaign were already emailed. Rules already here win."""
    if not isinstance(remote, list):
        return
    local = load_rules()
    have = {r.get("prefix") for r in local}
    new = [r for r in remote if isinstance(r, dict) and r.get("prefix") and r.get("campaign") and r["prefix"] not in have]
    if new:
        write_private(imports_path(), json.dumps({"rules": local + new}, indent=1))


def mirror_spec(spec):
    if not specs.campaign_dir(spec["id"]).exists() or specs.load(spec["id"]) != spec:
        specs.save(spec)


# jobs ---------------------------------------------------------------------------

def job_audience(sh, job, p):
    s = job["payload"]["spec"]
    mirror_spec(s)
    if s.get("account_variants"):
        raise KitError("Account-aware audience must be reviewed and built locally with its private evidence")
    rows = audience.normalize_rows(sh.rows(audience.build_sql(s)))
    h = History.load(p)
    inc, exc, warn = guardrails.evaluate(rows, s, p, h, time.time())
    res = verify.verify([x["email"] for x in inc], p)
    keep, dropped = [], []
    for x in inc:
        r = res.get(x["email"], {})
        if verify.verdict(r) == "send":
            keep.append({**x, "zerobounce": r.get("status")})
        else:
            dropped.append({**x, "reason": f"ZeroBounce {r.get('status', 'unchecked')}"})
    aud = {"fingerprint": guardrails.audience_fingerprint(s), "loaded_at": now_iso(),
           "source_rows": len(rows), "included": keep, "excluded": exc + dropped, "warnings": warn}
    specs.write_json(s["id"], "audience.json", aud)
    summary = guardrails.summary(keep, exc + dropped)
    summary["verified"] = dict(sorted({st: sum(1 for x in keep if x.get("zerobounce") == st)
                                       for st in {x.get("zerobounce") for x in keep}}.items()))
    aud["summary"] = summary
    return {"audiences": [{"campaign_id": s["id"], "data": aud}],
            "verify": [{"email": e, **v} for e, v in res.items() if v.get("status") != "unchecked"]}, summary


def job_batch(sh, job, p):
    s, step = job["payload"]["spec"], int(job["payload"].get("step") or 1)
    mirror_spec(s)
    if s.get("account_variants") and step == 1:
        raise KitError("Account-aware sends require a reviewed preview in Cortex Code; the app cannot queue them")
    if not specs.read_json(s["id"], "audience.json"):
        raise KitError("Build the audience again on this Mac first")
    out = service.build_batch(s["id"], step)
    if out.get("blocked"):
        raise KitError("Not ready: " + "; ".join(out["problems"]))
    if not out.get("batch"):
        return {}, {"ready": 0, "held": out.get("held", 0), "held_by_reason": out.get("held_by_reason", {})}
    nb = app_batch(s, step, out)
    return {"new_batches": [nb]}, {"ready": len(nb["messages"]), "batch_id": nb["batch_id"], **nb["detail"]}


def job_examples(sh, job, p):
    """A few emails this campaign really sent, read from Gmail Sent (read-only) as plain text. The app
    picks the messages (a few per step); the result goes back to the app only as this job's result."""
    picks = [x for x in (job["payload"].get("picks") or []) if isinstance(x, dict) and x.get("message_id")][:12]
    if not picks:
        return {}, {"examples": []}
    got = {e["message_id"]: e for e in sender(p, "sent-examples", *[x["message_id"] for x in picks]).get("examples", [])}
    return {}, {"examples": [{**got.get(x["message_id"], {"found": False}), "step": int(x.get("step") or 1),
                               "message_id": x["message_id"]} for x in picks]}


def app_batch(s, step, out):
    """A built batch as the app shows it: sender-ready messages plus who each one is for."""
    batch = json.loads(Path(out["batch"]).read_text())
    people = {x["email"]: x for x in specs.read_json(s["id"], "audience.json")["included"]}
    messages = []
    for m in batch["messages"]:
        x = people.get(m["to"], {})
        messages.append({**m, "name": f"{x.get('first') or ''} {x.get('last') or ''}".strip(),
                         "account": x.get("account") or "", "variant": x.get("variant") or "",
                         "account_id": x.get("account_id")})
    batch_id = hashlib.sha256(f"{s['id']}:{step}:{out['batch']}".encode()).hexdigest()[:32]
    detail = {"held": out.get("held", 0), "held_by_reason": out.get("held_by_reason", {}),
              "left_for_next_wave": out.get("left_for_next_wave", 0)}
    return {"batch_id": batch_id, "campaign_id": s["id"], "step": step, "kind": "campaign",
            "messages": messages, "digest": digest(messages), "detail": detail}


# scheduled follow-ups -------------------------------------------------------------
# Approving a campaign email (in Cortex Code) approves the follow-ups after it, on their exact copy
# (spec.series.steps[step][version] = content hash). When one is due, the sender builds it with the
# usual guardrails (no reply, bounce, auto-reply or unsubscribe since; gap passed; addresses
# verified) and queues it, with no second click. Edited copy no longer matches its hash, so that
# step waits for a new approval (`snowball-campaigns approve-followups`).

SERIES_SECONDS = 900
SERIES_RETRY_SECONDS = 6 * 3600


def due_followups(s, p, today):
    """Follow-up steps of this campaign approved on their current copy, and why others aren't."""
    approved = ((s.get("series") or {}).get("steps") or {})
    if s.get("type") == "event" and (s.get("event") or {}).get("date", "") and s["event"]["date"] <= today:
        return [], {"event": "The event date has passed"}
    ready, skipped = [], {}
    for step in range(max(2, specs.locked_steps(s) + 1), 2 + len(s.get("followups") or [])):
        want = approved.get(str(step))
        if not want:
            continue
        have = {}
        for key in s.get("variants") or {}:
            try:
                have[key] = deliverability.content_hash(s, step, key, p)
            except Exception:  # incomplete copy can't match an approval
                pass
        if have and have == want:
            ready.append(step)
        else:
            skipped[step] = "Edited since it was approved"
    return ready, skipped


def send_followups(sh, p, st, campaigns, now=None):
    """Queue every approved follow-up that's due. Returns pushes for the app."""
    now = now or time.time()
    today = datetime.fromtimestamp(now, ZoneInfo(p.get("timezone") or "America/Los_Angeles")).date().isoformat()
    failed = st.setdefault("series_failed", {})
    out = []
    for s in campaigns or []:
        try:
            mirror_spec(s)
            if not specs.read_json(s["id"], "audience.json"):
                continue  # audience lives on another Mac
            steps, _ = due_followups(s, p, today)
        except Exception:
            traceback.print_exc()
            continue
        for step in steps:
            key = f"{s['id']}:{step}"
            if now - failed.get(key, 0) < SERIES_RETRY_SECONDS:
                continue
            nb = None
            try:
                built = service.build_batch(s["id"], step)
                if built.get("blocked"):
                    raise KitError("Not ready: " + "; ".join(built["problems"]))
                if not built.get("batch"):
                    continue  # nobody due yet
                nb = app_batch(s, step, built)
                res = send_approved(sh, nb, p)
                st.setdefault("sent_batches", {})[nb["batch_id"]] = res["sender_batch_id"]
                out.append({**nb, "state": "QUEUED", "detail": {**nb["detail"], **res, "scheduled": True}})
            except Exception as e:
                failed[key] = now
                if nb:
                    out.append({**nb, "state": "FAILED", "detail": {**nb["detail"], "error": _plain(e), "scheduled": True}})
                else:
                    traceback.print_exc()
    return out


def job_test(sh, job, p, st):
    pl = job["payload"]
    s, step, variant = pl["spec"], int(pl.get("step") or 1), pl["variant"]
    kind = {"mail_tester": "mail-tester", "glockapps": "glockapps"}[pl["test"]]
    mirror_spec(s)
    started = service.test_start(s["id"], step, variant, kind)
    if not started.get("test_batch"):
        raise KitError("Copy check failed: " + "; ".join(m for _, m in started.get("items", [])))
    ensure_worker(p)
    prepared = sender(p, "prepare", started["test_batch"])
    sender(p, "approve", prepared["batch_id"], "--digest", prepared["digest"], "--confirm", "APPROVE")
    status = sender(p, "status")
    queued = (status.get("messages") or {}).get("QUEUED", 0)
    if queued <= started["recipients"]:
        sender(p, "send-now", "--confirm", "SEND")  # only the test is queued; send it now
    st["waiting"].append({"job_id": job["job_id"], "campaign_id": s["id"], "step": step, "variant": variant,
                          "kind": kind, "test": pl["test"], "since": time.time()})
    return {}, {"started": True, "recipients": started["recipients"]}


def check_waiting(p, st):
    """Fetch finished deliverability results; give up after 30 minutes."""
    jobs, tests, keep = [], [], []
    for w in st["waiting"]:
        try:
            r = service.test_result(w["campaign_id"], w["step"], w["variant"], w["kind"])
        except KitError as e:
            jobs.append({"job_id": w["job_id"], "state": "FAILED", "result": {"error": str(e)}})
            continue
        if r.get("ready"):
            spec = specs.load(w["campaign_id"])
            h = deliverability.content_hash(spec, w["step"], w["variant"], p)
            res = r["result"].get(w["test"]) or {}
            tests.append({"campaign_id": w["campaign_id"], "step": w["step"], "copy_hash": h, "test": w["test"], "result": res})
            jobs.append({"job_id": w["job_id"], "state": "DONE", "result": {"ready": True, "passed": r.get("passed"), **res}})
        elif time.time() - w["since"] > TEST_WAIT_SECONDS:
            jobs.append({"job_id": w["job_id"], "state": "FAILED", "result": {"error": "No result after 30 minutes. Run the test again."}})
        else:
            keep.append(w)
            jobs.append({"job_id": w["job_id"], "state": "WAITING", "result": {"detail": r.get("detail")}})
    st["waiting"] = keep
    return {"jobs": jobs, "tests": tests} if jobs else {}


def send_approved(sh, b, p):
    """Re-check, then hand an approved batch to safe-email-send. Anything changed means no send."""
    if digest(b["messages"]) != b["digest"]:
        raise KitError("The approved emails don't match what was previewed")
    s = specs.load(b["campaign_id"])
    if s.get("account_variants") and b["step"] == 1:
        expected = specs.read_json(s["id"], "audience.json") or {}
        if expected.get("fingerprint") != guardrails.audience_fingerprint(s):
            raise KitError("Account-aware copy or audience changed; rebuild and preview before approving")
    h = History.load(p)
    now = time.time()
    blocked = []
    people = {x["email"]: x for x in (specs.read_json(s["id"], "audience.json") or {}).get("included", [])}
    for m in b["messages"]:
        if b["step"] == 1:
            why = guardrails.history_block(m["to"], h, p["limits"]["campaign_gap_days"], now, s["id"])
            person = people.get(m["to"], {})
            if s.get("account_variants") and (not person or person.get("variant") != m.get("variant")
                                              or person.get("account_id") != m.get("account_id")):
                why = "Account or recipient changed since the preview"
            if s.get("account_variants") and not why and m.get("variant", "").startswith("account_"):
                from .account_evidence import verified
                if not verified(s["id"], m.get("account_id"), (s.get("links") or [{}])[0].get("url")):
                    why = "Account-specific email needs verified local evidence"
            if why and why != "Already in this campaign":
                blocked.append(why)
            elif any(x["campaign"] == s["id"] for x in h.sends(m["to"])):
                blocked.append("Already sent in this campaign")
        elif m["to"] in h.dne or h.replied(m["to"]) or h.bounced(m["to"]) or h.warm_reason(m["to"]):
            blocked.append("Replied, bounced, unsubscribed or had a meeting logged since the preview")
    if blocked:
        raise KitError(f"{len(blocked)} people changed since you previewed ({blocked[0]}). Prepare a fresh batch.")
    if b["step"] == 1 and s.get("account_variants"):
        cfg = Path.home() / ".config" / "safe-email-send" / "config.json"
        try:
            configured = json.loads(cfg.read_text())
        except (OSError, ValueError):
            raise KitError("Sender configuration is missing; run the connection check before approving") from None
        if configured.get("address", "").lower() != (p.get("email") or "").lower():
            raise KitError("Sender email does not match this campaign owner; fix the sender before approving")
    ensure_worker(p)
    clean = [{k: v for k, v in m.items() if k not in DISPLAY} for m in b["messages"]]
    batch = {"scope": "campaign", "messages": clean,
             "eligibility": _eligibility(s, b["step"], clean, p, now)}
    path = specs.campaign_dir(s["id"]) / "batches" / f"approved-{b['batch_id']}.json"
    write_private(path, json.dumps(batch, indent=1))
    prepared = sender(p, "prepare", str(path))
    preview = sender(p, "preview", prepared["batch_id"])
    if sorted(x.get("to") for x in preview["messages"]) != sorted(m["to"] for m in clean):
        sender(p, "cancel", prepared["batch_id"])
        raise KitError("The sender's batch didn't match the approved recipients")
    sender(p, "approve", prepared["batch_id"], "--digest", preview["digest"], "--confirm", "APPROVE")
    return {"sender_batch_id": prepared["batch_id"]}


# sending ---------------------------------------------------------------------------
# Approving a batch is the go-ahead: approved mail sends within send hours. There is no on/off
# switch. Only safe-email-send's own safety stops (interrupted send, missing password, repeated
# connection failures) hold it; they're never cleared here, only reported to the app.

def safety_stop(p, status=None):
    why = (status or sender(p, "status")).get("stopped")
    if why:
        raise KitError(f"Sending stopped for safety: {why}. Ask Cortex Code to check your sender.")


def ensure_worker(p):
    """Before anything is approved: no safety stop, and the background worker that sends is running."""
    safety_stop(p)
    if not launch.worker_path().exists():
        sender(p, "service-install", "--confirm", "INSTALL")
    if not launch.worker_loaded():
        sender(p, "service-start", "--confirm", "START")


def _eligibility(s, step, messages, p, now):
    from .batch import _eligibility as evidence, campaign_source
    return evidence(campaign_source(s, step, p), [m["to"] for m in messages], now)



# history: the app keeps every send. A sender on a new Mac (or after a reinstall) loads it into its own
# ledger before it prepares or sends anything, so the 28-day gap, reply and bounce checks, the daily cap
# and follow-up threads all hold on any Mac. Restored rows are marked and never pushed back.

HISTORY_PAGE = 2000  # SC_AGENT_HISTORY's events page size
HISTORY_CHUNK = 300  # messages per import file (the sender reads files up to 2 MB)
RESTORED = "restored:"
MESSAGE_ID = re.compile(r"<[A-Za-z0-9.!#$%&'*+/=?^_`{|}~@-]+>")
ADDRESS = re.compile(r"[A-Za-z0-9!#$%&'*+/=?^_`{|}~.-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,63}")


def restore_history(sh, p, st):
    """Once per install: add what the app knows was sent from this address and this ledger lacks."""
    if st.get("history_restored") or not p.get("state_schema"):
        return None
    local = {m.get("message_id") or m.get("id") for m in sender(p, "messages").get("messages", [])}
    had_events = bool(sender(p, "events", "--after", "0").get("events"))
    page = sh.call("SC_AGENT_HISTORY", {"after": 0})
    if page.get("error"):
        raise KitError(page["error"])
    max_seq, messages, events = int(page.get("max_seq") or 0), page.get("messages") or [], list(page.get("events") or [])
    while len(page.get("events") or []) >= HISTORY_PAGE:
        page = sh.call("SC_AGENT_HISTORY", {"after": page["events"][-1]["seq"]})
        events += page.get("events") or []
    missing = [m for m in messages if m.get("message_id") not in local and m.get("state") in history.SENT_STATES
               and MESSAGE_ID.fullmatch(str(m.get("message_id") or "")) and ADDRESS.fullmatch(str(m.get("recipient") or ""))
               and 0 < len(str(m.get("source_id") or "")) <= 500]
    added = {"messages": 0, "events": 0}
    for i in range(0, len(missing), HISTORY_CHUNK):
        part = missing[i:i + HISTORY_CHUNK]
        ids = {m["message_id"] for m in part}
        body = {"source": "Snowball app",
                "messages": [{"message_id": m["message_id"], "recipient": m["recipient"].lower(), "source_id": m["source_id"],
                              "subject": (m.get("subject") or "")[:1000], "at": m.get("at")} for m in part],
                "events": [{"type": e.get("type"), "message_id": e.get("message_id"), "at": e.get("at"),
                            "data": e.get("data") if isinstance(e.get("data"), dict) else {}}
                           for e in events if e.get("message_id") in ids]}
        path = data_dir() / "history-import.json"
        write_private(path, json.dumps(body))
        try:
            res = sender(p, "history-import", str(path))
        finally:
            path.unlink(missing_ok=True)
        added = {k: added[k] + int(res.get(k, 0)) for k in added}
    # A fresh ledger numbers its events from 1; the app keys events by number, so start after its last one.
    st.setdefault("seq_base", 0 if had_events else max_seq)
    st["history_restored"] = now_iso()
    return added


# ledger -------------------------------------------------------------------------

def report(sh, p, st, last):
    """Read Gmail (if due), then push this Mac's new sends and events to the app, which every check reads."""
    if time.time() - last.get("sync", 0) >= SYNC_SECONDS:
        try:
            status = sender(p, "status")
            if time.time() - (status.get("last_sync") or 0) >= SYNC_SECONDS:
                sender(p, "sync")  # read-only; while mail is queued the worker syncs on its own
        except KitError:
            pass
        last["sync"] = time.time()
    msgs, events = ledger_delta(p, st)
    if msgs or events:
        sh.push({"messages": msgs, "events": events})
    history.forget_app()
    last["ledger"] = time.time()


def share_address_checks(sh, p, st):
    """Once: address checks made on this Mac before they lived in the app go up, so no Mac pays for them again."""
    if st.get("address_checks_shared"):
        return
    rows = [{"email": e, "status": v.get("status"), "sub_status": v.get("sub_status") or "", "checked_at": v.get("checked_at")}
            for e, v in verify.load_local(p).items() if v.get("checked_at") and v.get("provider") == "zerobounce"]
    for i in range(0, len(rows), CHUNK):
        sh.push({"verify": rows[i:i + CHUNK]})
    st["address_checks_shared"] = now_iso()


def ledger_delta(p, st, server_seq=None):
    msgs = sender(p, "messages").get("messages", [])
    changed = []
    for m in msgs:
        if str(m.get("reason") or "").startswith(RESTORED):
            continue  # came from the app
        mid = m.get("message_id") or m.get("id")
        fp = f"{m.get('state')}|{m.get('last_attempt_at')}|{m.get('reason')}"
        if st["messages"].get(mid) != fp:
            changed.append({"message_id": mid, "source_id": m.get("source_id"), "recipient": m.get("recipient"),
                            "subject": m.get("subject"), "state": m.get("state"), "reason": m.get("reason"),
                            "last_attempt_at": m.get("last_attempt_at"), "batch_id": m.get("batch_id")})
            st["messages"][mid] = fp
    # Local cursor: the server's max seq says nothing about gaps below it.
    events, after = [], int(st.get("event_seq", 0) if server_seq is None else server_seq)
    while True:
        page = sender(p, "events", "--after", str(after))
        events += [{"seq": e["seq"] + int(st.get("seq_base", 0)), "type": e.get("type"), "message_id": e.get("message_id"),
                    "at": e.get("at"), "data": e.get("data")} for e in page.get("events", [])
                   if not (e.get("data") or {}).get("restored_from")]
        nxt = page.get("next_after", after)
        if not page.get("events") or nxt == after:
            break
        after = nxt
    st["event_seq"] = after
    return changed, events


# Gmail connection and signature ---------------------------------------------------------
# The app's Settings shows whether Gmail sending and reading work. The signature that goes on every
# email is kept in step with Gmail in the background: copied after setup, then re-checked daily.
# Both happen here, on this Mac, with the user's own app password.

GMAIL_CHECK_SECONDS = 6 * 3600
SIGNATURE_RETRY_SECONDS = 1800
SIGNATURE_REFRESH_SECONDS = 24 * 3600


def _plain_gmail(err):
    e = str(err)
    if "credential" in e.lower() or "keychain" in e.lower():
        return "There's no Gmail app password on this Mac"
    if "diagnostic failed" in e or "login" in e.lower():
        return "Gmail didn't accept the app password. It may have been revoked; create a new one"
    return "Couldn't reach Gmail"


def check_gmail(p, st, now=None):
    """Login check for sending (SMTP) and reading (IMAP), about every 6 hours. Sends nothing."""
    now = now or time.time()
    g = st.get("gmail") or {}
    if now - g.get("checked_at", 0) >= GMAIL_CHECK_SECONDS:
        try:
            sender(p, "doctor", "--connect")
            g = {"address": p.get("email"), "sending_ok": True, "login_ok": True, "checked_at": now, "error": None}
        except KitError as e:
            g = {"address": p.get("email"), "sending_ok": False, "login_ok": False, "checked_at": now, "error": _plain_gmail(e)}
        st["gmail"] = g
    return g


def _signature_paths():
    cfg = Path.home() / ".config" / "safe-email-send" / "config.json"
    sc = json.loads(cfg.read_text()) if cfg.exists() else {}
    if not sc.get("signature_html_path") or not sc.get("signature_text_path"):
        raise KitError("The sender isn't set up yet; run the setup skill")
    return Path(sc["signature_html_path"]).expanduser(), Path(sc["signature_text_path"]).expanduser()


def import_signature(p, now=None):
    """Copy the signature from Gmail Sent mail into the sender. Only while nothing is waiting to go
    out: the signature is part of every approved email, and the sender refuses queued mail if it
    changes. Rolls back if the sender rejects the new files."""
    status = sender(p, "status")
    waiting = {k: v for k, v in (status.get("messages") or {}).items() if k in ("QUEUED", "PENDING_APPROVAL") and v}
    if waiting:
        return {"applied": False, "waiting": True, "note": "Updates after the current emails go out"}
    found = sender(p, "signature-from-sent")
    if not found.get("found"):
        return {"applied": False, "found": False, "note": found.get("reason") or "No signature found in recent Gmail Sent mail"}
    html_path, text_path = _signature_paths()
    old = (html_path.read_text() if html_path.exists() else None, text_path.read_text() if text_path.exists() else None)
    if old == (found["html"] + "\n", found["text"] + "\n"):
        return {"applied": False, "unchanged": True}
    write_private(html_path, found["html"] + "\n")
    write_private(text_path, found["text"] + "\n")
    try:
        sender(p, "doctor")  # offline config check, includes both signature files
    except KitError:
        for path, value in ((html_path, old[0]), (text_path, old[1])):
            if value is not None:
                write_private(path, value)
        raise KitError("The sender didn't accept the Gmail signature; your previous one is still in use")
    return {"applied": True, "html": found["html"], "text": found["text"], "imported_at": now_iso()}


def maybe_import_signature(p, st, force=False, now=None):
    """First check-in after setup, then once a day to pick up changes made in Gmail (only applied when
    the signature actually changed), or sooner when a try had to wait for queued mail to go out."""
    now = now or time.time()
    sig = st.get("signature") or {}
    settled = sig.get("applied") or sig.get("none_found")
    wait = SIGNATURE_REFRESH_SECONDS if settled else SIGNATURE_RETRY_SECONDS
    if not force and now - sig.get("tried_at", 0) < wait:
        return None
    try:
        res = import_signature(p)
    except KitError as e:
        res = {"applied": False, "note": str(e)}
    st["signature"] = {"applied": bool(res.get("applied") or sig.get("applied")), "tried_at": now,
                       "none_found": res.get("found") is False}
    return res


_COMMIT = []


def kit_version():
    """The git commit this sender runs (the app shows it in Admin), else the package version."""
    if not _COMMIT:
        _COMMIT.append(update.commit() or __version__)
    return _COMMIT[0]


def heartbeat(p, gmail=None, updated=None):
    try:
        status = sender(p, "status")
        queued = (status.get("messages") or {}).get("QUEUED", 0)
        g = dict(gmail or {})
        if g:
            g["reading_ok"] = bool(g.get("login_ok")) and not status.get("reader_error")
            g["last_read"] = status.get("last_sync")
        return {"host": socket.gethostname().split(".")[0], "version": kit_version(),
                "status": {"stopped": status.get("stopped"),
                           "queued": queued, "last_sync": status.get("last_sync"), "gmail": g or None,
                           "update": updated}}
    except KitError as e:
        return {"host": socket.gethostname().split(".")[0], "version": kit_version(),
                "status": {"error": str(e), "update": updated}}


def merge_dne(remote):
    local = load_dne()
    added = []
    for d in remote or []:
        e = (d.get("email") or "").lower()
        if e and e not in local:
            add_dne(e, d.get("reason") or "Do not email")
            added.append(e)
    return added


# loop ---------------------------------------------------------------------------

HANDLERS = {"audience": job_audience, "batch": job_batch, "examples": job_examples}


TEAM_KEY_SECONDS = 3600
_team_keys = {}
_team_key_problems = {}


def team_key(sh, name="zerobounce"):
    """The shared key the app owner stored in the Snowball app, held in memory only (an hour, so a
    rotated key is picked up). None when the app has none; the caller falls back to this Mac's key."""
    hit = _team_keys.get(name)
    if hit and time.time() - hit[1] < TEAM_KEY_SECONDS:
        return hit[0]
    try:
        key = (sh.call("SC_AGENT_KEY", {"name": name}) or {}).get("key")
        why = None if key else "the app has no team key yet"
    except Exception as e:  # e.g. "Open the Snowball app once to set up your profile"
        key, why = None, (str(e).splitlines() or ["no answer from Snowhouse"])[0][:200]
    _team_keys[name] = (key, time.time())
    _team_key_problems[name] = why
    return key


def team_key_problem(name="zerobounce"):
    return _team_key_problems.get(name)


def share_key(name, role=None, ask=None, connect=None):
    """App owner: copy this Mac's key (or one pasted into a window) into the Snowball app for the team."""
    from .config import ask_in_window, keychain

    p = load_profile()
    label, prompt = service.KEYS[name]
    try:
        value = keychain(p["keychain"][name])
    except KitError:
        value = (ask or ask_in_window)(prompt).strip()
    if name == "zerobounce" and int(verify._call("getcredits", {"api_key": value}).get("Credits", -1)) < 0:
        raise KitError("ZeroBounce didn't accept that key; nothing was shared")
    sh = (connect or Snowhouse)(p, role=role, qmark=True)
    cur = sh.conn.cursor()
    try:  # bound server-side, so the key isn't in the query text or query history
        cur.execute(f"MERGE INTO {sh.schema}.SC_TEAM_KEY t USING (SELECT ? N, ? V) s ON t.NAME = s.N "
                    "WHEN MATCHED THEN UPDATE SET VALUE = s.V, SET_BY = CURRENT_USER(), SET_AT = CURRENT_TIMESTAMP() "
                    "WHEN NOT MATCHED THEN INSERT (NAME, VALUE, SET_BY) VALUES (s.N, s.V, CURRENT_USER())",
                    [name, value])
    except Exception:
        raise KitError("Couldn't save it to the Snowball app. Only the app owner's role can; "
                       "pass --role with that role.") from None
    finally:
        cur.close()
    return {"shared": f"{label} key", "with": "everyone using the Snowball app", "stored_in": f"{sh.schema}.SC_TEAM_KEY"}


def once(sh, st, last):
    p = load_profile()
    verify.use_team_key(lambda: team_key(sh))
    pulled = sh.call("SC_AGENT_PULL")
    if pulled.get("profile"):
        p = sync_profile(pulled["profile"])
    # Before any job or batch: a new install learns what already went out. Until it can, it raises
    # and does nothing else.
    restored = restore_history(sh, p, st)
    if restored and any(restored.values()):
        print("sender: history restored", json.dumps(restored), flush=True)
    history.use_app(lambda after: sh.call("SC_AGENT_HISTORY", {"after": after}))
    verify.use_app(lambda rows: sh.push({"verify": rows}))
    share_address_checks(sh, p, st)
    for e in merge_dne(pulled.get("dne")):
        try:
            sender(p, "suppress", e, "--reason", "Do not email (Snowball app)")
        except KitError:
            pass
    # Gmail first, then the app: what this Mac just saw (replies, bounces, sends) is in the app before
    # any audience, batch or follow-up is decided from it.
    work = pulled.get("jobs") or pulled.get("batches") or (
        pulled.get("series") and time.time() - last.get("series", 0) >= SERIES_SECONDS)
    if work:
        report(sh, p, st, last)
    out = {"jobs": [], "batches": []}

    def merge(extra):
        for k, v in extra.items():
            out.setdefault(k, [])
            out[k] = out[k] + v if isinstance(v, list) else v

    for job in pulled.get("jobs") or []:
        try:
            if job["kind"] in HANDLERS:
                extra, result = HANDLERS[job["kind"]](sh, job, p)
            elif job["kind"] == "test":
                extra, result = job_test(sh, job, p, st)
                out["jobs"].append({"job_id": job["job_id"], "state": "WAITING", "result": result})
                merge(extra)
                continue
            elif job["kind"] == "test_result":
                extra, result = {}, {"checked": True}
            elif job["kind"] == "cancel":
                bid = job["payload"].get("sender_batch_id") or job["payload"].get("batch_id")
                extra, result = {"batches": [{"batch_id": job["payload"]["batch_id"], "state": "CANCELLED"}]}, {}
                local = st.get("sent_batches", {}).get(job["payload"]["batch_id"])
                if not local:  # approved in Cortex Code on this Mac
                    from .approvals import sender_batch_id
                    local = sender_batch_id(job["payload"]["batch_id"])
                if local:
                    sender(p, "cancel", local)
                result = {"cancelled": bid}
            elif job["kind"] == "signature":
                extra, result = {}, maybe_import_signature(p, st, force=True) or {}
                if result.get("applied"):
                    extra = {"signature": {k: result[k] for k in ("html", "text", "imported_at")}}
            else:
                raise KitError(f"Unknown job {job['kind']}")
            merge(extra)
            out["jobs"].append({"job_id": job["job_id"], "state": "DONE", "result": result})
        except Exception as e:  # report every failure to the app in plain words
            out["jobs"].append({"job_id": job["job_id"], "state": "FAILED", "result": {"error": _plain(e)}})

    for b in pulled.get("batches") or []:
        try:
            if b.get("kind") != "campaign":
                raise KitError("Only campaign batches are sent from the app")
            res = send_approved(sh, b, p)
            st.setdefault("sent_batches", {})[b["batch_id"]] = res["sender_batch_id"]
            report(sh, p, st, last)  # the next decision sees these as queued
            out["batches"].append({"batch_id": b["batch_id"], "state": "QUEUED", "detail": res})
        except Exception as e:
            out["batches"].append({"batch_id": b["batch_id"], "state": "FAILED", "detail": {"error": _plain(e)}})

    if pulled.get("series") and time.time() - last.get("series", 0) >= SERIES_SECONDS:
        out["auto_batches"] = send_followups(sh, p, st, pulled["series"])
        last["series"] = time.time()
        report(sh, p, st, last)

    merge(check_waiting(p, st))
    if time.time() - last.get("ledger", 0) >= LEDGER_SECONDS:
        report(sh, p, st, last)
    sig = maybe_import_signature(p, st)
    if sig and sig.get("applied"):
        out["signature"] = {k: sig[k] for k in ("html", "text", "imported_at")}
    # after jobs and batches, so the app sees the current state
    out["heartbeat"] = heartbeat(p, check_gmail(p, st), st.get("update"))
    sh.push(out)
    save_state(st)
    return out


def _plain(e):
    if isinstance(e, KitError):
        return str(e)
    traceback.print_exc()
    return f"Your sender hit an error ({e.__class__.__name__}). Check `snowball-campaigns sender status`."


def run(forever=True):
    gate_sign_in()
    st = load_state()
    last = {}
    sh = None
    while True:
        # Once a day, even while waiting to sign in: pull the latest kit, then exit so launchd starts us on it.
        done = update.maybe_update(st, time.time(), enabled=forever)
        if done:
            print("sender: update", json.dumps(done), flush=True)
            st["update"] = {k: v for k, v in done.items() if k != "restart"}
            save_state(st)
            if done.get("restart"):
                os._exit(0)
        if sign_in_waiting():
            if not forever:
                return
            time.sleep(60)
            continue
        # Backstop for anything the network timeouts miss: a stuck cycle exits and launchd restarts us.
        dog = threading.Timer(WATCHDOG_SECONDS, lambda: (print("sender: cycle stuck, restarting", flush=True), os._exit(3)))
        dog.daemon = True
        dog.start()
        try:
            sh = sh or Snowhouse(load_profile())
            once(sh, st, last)
            clear_sign_in()
        except Exception:
            traceback.print_exc()
            sh = None
            time.sleep(30)
        finally:
            dog.cancel()
        if not forever:
            return
        time.sleep(POLL_SECONDS)


# Snowhouse sign-in -------------------------------------------------------------
# When the saved Snowhouse sign-in runs out, the connector opens a browser tab on every retry. The
# background sender asks first in a Mac window instead, and waits quietly if the answer is Later.

def _sign_in_file():
    return data_dir() / "sign-in.json"


def sign_in_waiting(now=None):
    try:
        until = json.loads(_sign_in_file().read_text()).get("wait_until", 0)
    except (OSError, ValueError):
        return False
    return (now or time.time()) < until


def wait_to_sign_in(seconds):
    write_private(_sign_in_file(), json.dumps({"wait_until": time.time() + seconds}))


def clear_sign_in():
    _sign_in_file().unlink(missing_ok=True)


def ask_to_sign_in(run=None):
    script = ('display dialog "Snowhouse needs you to sign in again so your Snowball emails keep sending and '
              'replies keep syncing. It takes a few seconds in your browser." with title "Snowball" '
              'buttons {"Later", "Sign in"} default button "Sign in" giving up after 900')
    try:
        out = (run or subprocess.run)(["/usr/bin/osascript", "-e", script], capture_output=True, text=True, timeout=960)
    except Exception:
        return False
    return out.returncode == 0 and "Sign in" in out.stdout and "gave up:true" not in out.stdout


class SignInLater(KitError):
    pass


def gate_sign_in(ask=None):
    """Background sender only (CLI runs keep the normal browser sign-in)."""
    import webbrowser

    real = webbrowser.open

    def open_(url, *args, **kwargs):
        if sign_in_waiting() or not (ask or ask_to_sign_in)():
            wait_to_sign_in(SIGN_IN_LATER_SECONDS)
            # Raise rather than return False: on False the connector asks for the code on stdin.
            raise SignInLater("Waiting for you to sign in to Snowhouse")
        wait_to_sign_in(SIGN_IN_RETRY_SECONDS)  # this attempt continues; cleared once a cycle succeeds
        return real(url, *args, **kwargs)

    webbrowser.open = open_


def migrate():
    """One-time: copy this Mac's campaigns, audiences, do-not-email list, import rules and settings
    to the app, then the full sender ledger. Campaigns already in the app are left as they are."""
    from .history import load_rules
    p = load_profile()
    sh = Snowhouse(p)
    st = load_state()
    st["messages"] = {}  # resend the whole ledger once
    campaigns, audiences = [], []
    for cid in specs.all_ids():
        campaigns.append(specs.load(cid))
        aud = specs.read_json(cid, "audience.json")
        if aud:
            audiences.append({"campaign_id": cid, "data": {**aud, "summary": guardrails.summary(
                aud.get("included", []), aud.get("excluded", []))}})
    seed = {"name": p.get("name"), "first_name": p.get("first_name"), "intro": p.get("intro"), "timezone": p.get("timezone"),
            "role": p.get("role"), "book": p.get("book"), "limits": p.get("limits"), "required_tests": ["lint"],
            "import_rules": load_rules()}
    sh.push({"profile_seed": seed, "campaigns": campaigns, "audiences": audiences,
             "dne": [{"email": e, "reason": v.get("reason")} for e, v in load_dne().items()]})
    msgs, events = ledger_delta(p, st, 0)
    sh.push({"messages": msgs, "events": events, "heartbeat": heartbeat(p)})
    save_state(st)
    return {"campaigns": len(campaigns), "audiences": len(audiences), "messages": len(msgs), "events": len(events),
            "do_not_email": len(load_dne()), "import_rules": len(seed["import_rules"])}


# campaigns Cortex Code writes ------------------------------------------------------
# Campaigns are created and changed in Cortex Code (the build skill), not in the app. `pull` brings
# the app's copy to this Mac before an edit; `publish` sends the result back. Copy for a step that
# already went out can't change, and the app keeps its own approvals (series) and import record.

def _step_copy(spec, step):
    if step == 1:
        return {"versions": {k: {"subject": v.get("subject"), "paragraphs": v.get("paragraphs")}
                             for k, v in (spec.get("variants") or {}).items()},
                "account_variants": spec.get("account_variants") or {}, "links": spec.get("links") or [],
                "email_links": spec.get("email_links", True)}
    f = (spec.get("followups") or [])[step - 2] if len(spec.get("followups") or []) >= step - 1 else None
    return {"after": f and f.get("after_business_days"), "variants": f and f.get("variants")}


def pull_campaign(cid, sh=None):
    sh = sh or Snowhouse(load_profile())
    remote = sh.call("SC_AGENT_CAMPAIGN", {"id": cid}) or {}
    if not remote.get("spec"):
        raise KitError(f"{cid} isn't in the Snowball app yet. `snowball-campaigns publish {cid}` adds it.")
    specs.save(remote["spec"])
    return {"pulled": cid, "file": str(specs.campaign_dir(cid) / "campaign.json")}


def publish_campaign(cid, sh=None):
    p = load_profile()
    local = specs.load(cid)
    problems = specs.validate(local, p, need_copy=bool(local.get("account_variants")))
    if problems:
        raise KitError("Fix before publishing: " + "; ".join(problems))
    if local.get("account_variants"):
        from .account_evidence import verified
        source = (local.get("links") or [{}])[0].get("url")
        missing_evidence = [account_id for account_id in local["account_variants"] if not verified(cid, account_id, source)]
        if missing_evidence:
            raise KitError(f"Account-aware draft needs current evidence for {len(missing_evidence)} account(s); "
                           "review those accounts before publishing")
        aud = specs.read_json(cid, "audience.json") or {}
        if aud.get("fingerprint") != guardrails.audience_fingerprint(local):
            raise KitError("Build the account-aware audience under current guardrails before publishing")
    # A draft may still miss its link or date: the app shows what's missing and `prepare` won't build
    # a send until it's filled, so never invent a stand-in link to get past this.
    missing = specs.type_problems(local)
    sh = sh or Snowhouse(p)
    remote = (sh.call("SC_AGENT_CAMPAIGN", {"id": cid}) or {}).get("spec")
    if remote and float(remote.get("renamed_at") or 0) > float(local.get("renamed_at") or 0):
        # Renamed in the app since this copy was made: the app's name wins. To rename from chat,
        # set "name" and "renamed_at" (now, epoch seconds) together.
        local.update(name=remote.get("name") or local["name"], renamed_at=remote["renamed_at"])
        specs.save(local)
    if remote:
        sent = {r["step"] for recs in History.load(p).campaign_steps(cid).values() for r in recs.values() if r["sent"]}
        done = max([specs.locked_steps(remote), *sent], default=0)
        if done >= 1 and (local.get("account_variants") or {}) != (remote.get("account_variants") or {}):
            raise KitError("Account-specific routing cannot change after the first email went out")
        for step in range(1, done + 1):
            if _step_copy(local, step) != _step_copy(remote, step):
                name = "the first email" if step == 1 else f"follow-up {step - 1}"
                raise KitError(f"{name.capitalize()} already went out, so its copy can't change. "
                               f"Run `snowball-campaigns pull {cid}` and add a new follow-up instead.")
    clean = {k: v for k, v in local.items() if k not in ("series", "imported")}
    payload = {"campaign_updates": [clean]}
    if local.get("imported"):
        # Which older sends belong to this campaign: the app keeps the rules so every Mac's checks know.
        have = {r.get("prefix") for r in history.from_app(p)["import_rules"]}
        rules = history.from_app(p)["import_rules"] + [r for r in load_rules() if r.get("prefix") not in have]
        payload["profile_seed"] = {"import_rules": rules}
    # The audience built here goes up too, so the app's Recipients tab is ready without a second run.
    aud = specs.read_json(cid, "audience.json")
    if aud:
        payload["audiences"] = [{"campaign_id": cid, "data": {**aud, "summary": guardrails.summary(
            aud.get("included", []), aud.get("excluded", []))}}]
    sh.push(payload)
    out = {"published": cid, "new": not remote,
           "note": "Edited follow-ups wait for your yes in Cortex Code before they send." if remote else "Open it in the Snowball app."}
    if specs.type_warnings(local):
        out["worth_adding"] = specs.type_warnings(local)
    if missing:
        out["still_needed"] = missing
        out["note"] = "Published as a draft. It can't be sent until these are filled in: " + "; ".join(missing)
    return out
