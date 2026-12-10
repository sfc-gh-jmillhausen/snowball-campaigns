"""The sender bridge: connects this Mac's sender to the Snowball app in Snowhouse.

The web app (Snowhouse SAR) is where you build, review and approve. It never sends. This process
runs on your laptop with your own Snowhouse login, Gmail and Keychain keys, and does everything
that needs them, using the same kit code the CLI uses:

  pull   your approved batches and the work the app asked for (SC_AGENT_PULL, scoped to you)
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
import threading
import time
import traceback
from datetime import datetime, timezone
from pathlib import Path

from . import __version__, audience, deliverability, guardrails, launch, service, verify
from . import spec as specs
from .config import KitError, data_dir, limits, load_profile, save_profile, write_private
from .history import History, add_dne, load_dne, sender

WAREHOUSE = "SNOWHOUSE"  # IT data platform: DML and DDL go here, not SNOWADHOC
POLL_SECONDS = 15
WATCHDOG_SECONDS = 45 * 60  # longest a cycle may run (big audiences and ZeroBounce checks take a while)
LEDGER_SECONDS = 60
SYNC_SECONDS = 300
TEST_WAIT_SECONDS = 1800
CHUNK = 400
DISPLAY = ("name", "account", "variant")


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


class Snowhouse:
    def __init__(self, profile):
        import snowflake.connector  # imported here so the CLI works without it
        self.schema = profile.get("state_schema") or ""
        if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_$]*\.[A-Za-z_][A-Za-z0-9_$]*", self.schema):
            raise KitError("Set state_schema in your profile (the app shows it in Settings): "
                           "snowball-campaigns init --state-schema DB.SCHEMA")
        kwargs = {"client_store_temporary_credential": True, "session_parameters": {"QUERY_TAG": "snowball-sender"},
                  # Without these a dropped VPN or Wi-Fi leaves a call waiting forever and the app shows offline.
                  "login_timeout": 120, "network_timeout": 120, "socket_timeout": 60}
        if profile.get("snowflake_connection"):
            kwargs["connection_name"] = profile["snowflake_connection"]
        # Writes must never land on an ad hoc (SELECT-only) warehouse such as SNOWADHOC.
        wh = (profile.get("snowflake_warehouse") or WAREHOUSE).upper()
        if "ADHOC" in wh:
            raise KitError(f"{wh} is for ad hoc SELECTs only. Set snowflake_warehouse to SNOWHOUSE or your team's warehouse.")
        kwargs["warehouse"] = wh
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
    return load_profile()


def mirror_spec(spec):
    if not specs.campaign_dir(spec["id"]).exists() or specs.load(spec["id"]) != spec:
        specs.save(spec)


# jobs ---------------------------------------------------------------------------

def job_audience(sh, job, p):
    s = job["payload"]["spec"]
    mirror_spec(s)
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
    aud = {"loaded_at": now_iso(), "source_rows": len(rows), "included": keep, "excluded": exc + dropped, "warnings": warn}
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
    if not specs.read_json(s["id"], "audience.json"):
        raise KitError("Build the audience again on this Mac first")
    out = service.build_batch(s["id"], step)
    if out.get("blocked"):
        raise KitError("Not ready: " + "; ".join(out["problems"]))
    if not out.get("batch"):
        return {}, {"ready": 0, "held": out.get("held", 0), "held_by_reason": out.get("held_by_reason", {})}
    batch = json.loads(Path(out["batch"]).read_text())
    people = {x["email"]: x for x in specs.read_json(s["id"], "audience.json")["included"]}
    messages = []
    for m in batch["messages"]:
        x = people.get(m["to"], {})
        messages.append({**m, "name": f"{x.get('first') or ''} {x.get('last') or ''}".strip(),
                         "account": x.get("account") or "", "variant": x.get("variant") or ""})
    batch_id = hashlib.sha256(f"{s['id']}:{step}:{out['batch']}".encode()).hexdigest()[:32]
    detail = {"held": out.get("held", 0), "held_by_reason": out.get("held_by_reason", {}),
              "left_for_next_wave": out.get("left_for_next_wave", 0)}
    nb = {"batch_id": batch_id, "campaign_id": s["id"], "step": step, "kind": "campaign",
          "messages": messages, "digest": digest(messages), "detail": detail}
    return {"new_batches": [nb]}, {"ready": len(messages), "batch_id": batch_id, **detail}


def job_test(sh, job, p, st):
    pl = job["payload"]
    s, step, variant = pl["spec"], int(pl.get("step") or 1), pl["variant"]
    kind = {"mail_tester": "mail-tester", "glockapps": "glockapps"}[pl["test"]]
    mirror_spec(s)
    started = service.test_start(s["id"], step, variant, kind)
    if not started.get("test_batch"):
        raise KitError("Copy check failed: " + "; ".join(m for _, m in started.get("items", [])))
    prepared = sender(p, "prepare", started["test_batch"])
    sender(p, "approve", prepared["batch_id"], "--digest", prepared["digest"], "--confirm", "APPROVE")
    try:
        start_sending(p)
    except KitError:
        sender(p, "cancel", prepared["batch_id"])
        raise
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
    safety_stop(p)
    s = specs.load(b["campaign_id"])
    h = History.load(p)
    now = time.time()
    blocked = []
    for m in b["messages"]:
        if b["step"] == 1:
            why = guardrails.history_block(m["to"], h, p["limits"]["campaign_gap_days"], now, s["id"])
            if why and why != "Already in this campaign":
                blocked.append(why)
            elif any(x["campaign"] == s["id"] for x in h.sends(m["to"])):
                blocked.append("Already sent in this campaign")
        elif m["to"] in h.dne or h.replied(m["to"]) or h.bounced(m["to"]):
            blocked.append("Replied, bounced or unsubscribed since the preview")
    if blocked:
        raise KitError(f"{len(blocked)} people changed since you previewed ({blocked[0]}). Prepare a fresh batch.")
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
    start_sending(p)
    return {"sender_batch_id": prepared["batch_id"], "sending_enabled": True}


# sending on/off --------------------------------------------------------------------
# Approving a batch in the app is the go-ahead to send it, so people never manage a pause switch.
# Sending is on only while approved mail is queued. safe-email-send's own safety stops
# (interrupted send, missing password, mailbox change, repeated connection failures) are never
# cleared here; they're reported to the app instead.

ROUTINE_PAUSES = {None, "User paused sending", "Setup complete; disabled until explicit resume",
                  "Service installed disabled; explicit resume required", "Service stopped"}


def stop_reason(status):
    """Why sending can't go ahead, in words, or None if it's only routinely off."""
    if status.get("enabled") or status.get("pause_reason") in ROUTINE_PAUSES:
        return None
    return status.get("pause_reason") or "Stopped for review"


def safety_stop(p, status=None):
    why = stop_reason(status or sender(p, "status"))
    if why:
        raise KitError(f"Sending stopped for safety: {why}. Ask Cortex Code to check your sender.")


def start_sending(p):
    status = sender(p, "status")
    if status.get("enabled"):
        return
    safety_stop(p, status)
    if not launch.worker_path().exists():
        sender(p, "service-install", "--confirm", "INSTALL")
    if not launch.worker_loaded():
        sender(p, "service-start", "--confirm", "START")
    sender(p, "resume", "--confirm", "RESUME")


def settle(p):
    """Turn sending off once nothing approved is waiting."""
    try:
        status = sender(p, "status")
        if status.get("enabled") and not (status.get("messages") or {}).get("QUEUED"):
            sender(p, "pause")
    except KitError:
        pass


def _eligibility(s, step, messages, p, now):
    from .batch import _eligibility as evidence, campaign_source
    return evidence(campaign_source(s, step, p), [m["to"] for m in messages], now)


# ledger -------------------------------------------------------------------------

def ledger_delta(p, st, server_seq=None):
    msgs = sender(p, "messages").get("messages", [])
    changed = []
    for m in msgs:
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
        events += [{"seq": e["seq"], "type": e.get("type"), "message_id": e.get("message_id"), "at": e.get("at"),
                    "data": e.get("data")} for e in page.get("events", [])]
        nxt = page.get("next_after", after)
        if not page.get("events") or nxt == after:
            break
        after = nxt
    st["event_seq"] = after
    return changed, events


def heartbeat(p):
    try:
        status = sender(p, "status")
        queued = (status.get("messages") or {}).get("QUEUED", 0)
        return {"host": socket.gethostname().split(".")[0], "version": __version__,
                "status": {"sending": bool(status.get("enabled")), "attention": stop_reason(status),
                           "queued": queued, "last_sync": status.get("last_sync")}}
    except KitError as e:
        return {"host": socket.gethostname().split(".")[0], "version": __version__, "status": {"error": str(e)}}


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

HANDLERS = {"audience": job_audience, "batch": job_batch}


def once(sh, st, last):
    p = load_profile()
    pulled = sh.call("SC_AGENT_PULL")
    if pulled.get("profile"):
        p = sync_profile(pulled["profile"])
    for e in merge_dne(pulled.get("dne")):
        try:
            sender(p, "suppress", e, "--reason", "Do not email (Snowball app)")
        except KitError:
            pass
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
                if local:
                    sender(p, "cancel", local)
                result = {"cancelled": bid}
            elif job["kind"] in ("pause", "resume"):
                extra = {}
                result = sender(p, "pause") if job["kind"] == "pause" else start_sending(p) or {"sending": True}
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
            out["batches"].append({"batch_id": b["batch_id"], "state": "QUEUED", "detail": res})
        except Exception as e:
            out["batches"].append({"batch_id": b["batch_id"], "state": "FAILED", "detail": {"error": _plain(e)}})

    merge(check_waiting(p, st))
    if time.time() - last.get("ledger", 0) >= LEDGER_SECONDS or pulled.get("batches"):
        if time.time() - last.get("sync", 0) >= SYNC_SECONDS:
            try:
                status = sender(p, "status")
                if not status.get("enabled") and time.time() - (status.get("last_sync") or 0) >= SYNC_SECONDS:
                    sender(p, "sync")  # read-only; the worker syncs on its own while sending is on
            except KitError:
                pass
            last["sync"] = time.time()
        msgs, events = ledger_delta(p, st)
        out["messages"], out["events"] = msgs, events
        last["ledger"] = time.time()
    settle(p)
    out["heartbeat"] = heartbeat(p)  # after jobs and batches, so the app sees the current state
    sh.push(out)
    save_state(st)
    return out


def _plain(e):
    if isinstance(e, KitError):
        return str(e)
    traceback.print_exc()
    return f"Your sender hit an error ({e.__class__.__name__}). Check `snowball-campaigns sender status`."


def run(forever=True):
    p = load_profile()
    st = load_state()
    last = {}
    sh = Snowhouse(p)
    while True:
        # Backstop for anything the network timeouts miss: a stuck cycle exits and launchd restarts us.
        dog = threading.Timer(WATCHDOG_SECONDS, lambda: (print("sender: cycle stuck, restarting", flush=True), os._exit(3)))
        dog.daemon = True
        dog.start()
        try:
            once(sh, st, last)
        except Exception:
            traceback.print_exc()
            time.sleep(30)
            try:
                sh = Snowhouse(load_profile())
            except Exception:
                traceback.print_exc()
        finally:
            dog.cancel()
        if not forever:
            return
        time.sleep(POLL_SECONDS)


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
