"""Approving sends in Cortex Code, not in the app.

  prepare      build the batch with the usual guardrails, save it on this Mac, return what to show
  approve      only after the user's explicit yes to that preview: re-check, queue it in safe-email-send,
               record it in the app (approved by the user) and schedule the follow-ups shown with it
  followups    preview follow-up copy that changed since it was approved
  approve-followups / stop-followups / cancel

Nothing here runs without a preview the user saw: `approve` needs the preview's digest and
`--confirm APPROVE`, refuses a preview older than 20 hours, and refuses if anyone or any follow-up
changed since. The app only shows the result and keeps Cancel batch and Stop follow-ups.
"""
import hashlib
import json
import time
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

from . import agent, deliverability, service, verify
from . import spec as specs
from .config import KitError, data_dir, load_profile, write_private
from .history import sender
from .render import render

PREVIEW_HOURS = 20  # same as the app's limit on a preview's age
SAMPLE = 8
# What a preview shows the user; the app's copy must match before anything is approved.
COPY_KEYS = ("name", "type", "variants", "account_variants", "followups", "links", "email_links", "event", "audience")


def _pending_path(cid, batch_id):
    if not batch_id.isalnum():
        raise KitError("Unknown batch")
    return specs.campaign_dir(cid) / "batches" / f"pending-{batch_id}.json"


def _approved_path():
    """Which sender batch each batch approved here became, so Cancel batch can stop it."""
    return data_dir() / "chat-approved.json"


def sender_batch_id(batch_id):
    path = _approved_path()
    known = json.loads(path.read_text()) if path.exists() else {}
    return known.get(batch_id) or agent.load_state().get("sent_batches", {}).get(batch_id)


def _remember(batch_id, sid):
    path = _approved_path()
    known = json.loads(path.read_text()) if path.exists() else {}
    known[batch_id] = sid
    write_private(path, json.dumps(known))


def _app_spec(sh, cid):
    remote = (sh.call("SC_AGENT_CAMPAIGN", {"id": cid}) or {}).get("spec")
    if not remote:
        raise KitError(f"{cid} isn't in the Snowball app yet. Publish it first (`snowball-campaigns publish {cid}`).")
    return remote


def _same_copy(a, b):
    return {k: a.get(k) for k in COPY_KEYS} == {k: b.get(k) for k in COPY_KEYS}


def _routing_rows(messages):
    return sorted((m["to"], m.get("account_id"), m.get("variant")) for m in messages)


def followup_steps(spec):
    """Follow-up steps that can still send (mirrors web/lib/series.ts followupSteps)."""
    return list(range(max(2, specs.locked_steps(spec) + 1), 2 + len(spec.get("followups") or [])))


def step_hashes(spec, step, p):
    out = {}
    for key in spec.get("variants") or {}:
        try:
            out[key] = deliverability.content_hash(spec, step, key, p)
        except Exception:  # incomplete copy can't be approved
            pass
    return out


def _followups_after(spec, after, p, only=None):
    """{step: {version: hash}} for the follow-ups an approval covers."""
    steps = [only] if only else [s for s in followup_steps(spec) if s > after]
    return {str(s): h for s in steps if (h := step_hashes(spec, s, p))}


def _followup_preview(spec, steps, p):
    out = []
    for s in sorted(int(x) for x in steps):
        f = spec["followups"][s - 2]
        versions = []
        for key in spec.get("variants") or {}:
            subject, text, _ = render(spec, s, key, "Alex", p)
            versions.append({"version": key, "subject": subject, "text": text})
        out.append({"follow_up": s - 1, "after_business_days": f.get("after_business_days"), "versions": versions})
    return out


def _series(spec, approved, p):
    steps = dict(((spec.get("series") or {}).get("steps")) or {})
    steps.update(approved)
    return {"approved_at": datetime.now().astimezone().isoformat(timespec="seconds"),
            "by": p.get("email"), "steps": steps}


def _local_time(ts, p):
    return datetime.fromtimestamp(ts, ZoneInfo(p.get("timezone") or "America/Los_Angeles")).strftime("%a %b %-d, %-I:%M %p")


def _link(p, cid):
    base = (p.get("app_url") or "").rstrip("/")
    return f"{base}/campaigns/{cid}" if base.startswith("https://") else None


def _digest_of(hashes):
    return hashlib.sha256(json.dumps(hashes, sort_keys=True).encode()).hexdigest()[:16]


def prepare(cid, step=1, sh=None):
    p = load_profile()
    sh = sh or agent.Snowhouse(p)
    remote = _app_spec(sh, cid)
    local = specs.load(cid) if (specs.campaign_dir(cid) / "campaign.json").exists() else None
    if local and not _same_copy(local, remote):
        raise KitError("This Mac's copy of the campaign differs from the app's. If you changed it here, publish it "
                       f"(`snowball-campaigns publish {cid}`); if it changed in the app, `snowball-campaigns pull {cid}` first.")
    agent.mirror_spec(remote)
    if not specs.read_json(cid, "audience.json"):
        raise KitError("Build the audience on this Mac first")
    # Address checks with the team's key from the app, shared back so no address is paid for twice.
    verify.use_team_key(lambda: agent.team_key(sh))
    verify.use_app(lambda rows: sh.push({"verify": rows}))
    checked = service.verify_audience(cid) if step == 1 else None
    out = service.build_batch(cid, step)
    if out.get("blocked"):
        raise KitError("Not ready: " + "; ".join(out["problems"]))
    if not out.get("batch"):
        return {"ready": 0, "held": out.get("held", 0), "held_by_reason": out.get("held_by_reason", {})}
    nb = agent.app_batch(remote, step, out)
    followups = _followups_after(remote, step, p)
    now = time.time()
    write_private(_pending_path(cid, nb["batch_id"]),
                  json.dumps({**nb, "followups": followups, "created_at": now,
                              "routing_fingerprint": agent.guardrails.audience_fingerprint(remote)
                              if remote.get("account_variants") else None}))
    msgs = nb["messages"]
    versions = []
    for key in sorted({m["variant"] for m in msgs}):
        first = next(m for m in msgs if m["variant"] == key)
        versions.append({"version": key, "people": sum(m["variant"] == key for m in msgs),
                         "subject": first["subject"], "text": first["text"]})
    return {
        "campaign": remote.get("name"), "step": step, "batch_id": nb["batch_id"], "digest": nb["digest"],
        "emails": len(msgs), "accounts": len({m["account"] for m in msgs if m["account"]}),
        "held": nb["detail"]["held"], "held_by_reason": nb["detail"]["held_by_reason"],
        "left_for_next_wave": nb["detail"]["left_for_next_wave"],
        "address_check": checked and {k: checked[k] for k in ("dropped", "dropped_by_status")},
        "sample": [{"name": m["name"], "account": m["account"], "email": m["to"]} for m in msgs[:SAMPLE]],
        "versions": versions, "followups": _followup_preview(remote, followups, p),
        "good_until": _local_time(now + PREVIEW_HOURS * 3600, p), "every_recipient": _link(p, cid),
        "ask": f"Send {len(msgs)} email{'s' if len(msgs) != 1 else ''}" + (f" and schedule {len(followups)} follow-up(s)?" if followups else "?"),
    }


def approve(cid, batch_id, digest, confirm, sh=None):
    if confirm != "APPROVE":
        raise KitError("Approving needs --confirm APPROVE, after the user said yes to this exact preview")
    path = _pending_path(cid, batch_id)
    if not path.exists():
        raise KitError("No preview with that id on this Mac. Prepare it again and show it first.")
    b = json.loads(path.read_text())
    if digest != b["digest"] or agent.digest(b["messages"]) != b["digest"]:
        raise KitError("These aren't the emails that were previewed. Prepare it again and show it first.")
    if time.time() - b["created_at"] > PREVIEW_HOURS * 3600:
        path.unlink(missing_ok=True)
        raise KitError(f"That preview is more than {PREVIEW_HOURS} hours old. Prepare a fresh one and show it again.")
    p = load_profile()
    sh = sh or agent.Snowhouse(p)
    remote = _app_spec(sh, cid)
    if b.get("routing_fingerprint") and b["routing_fingerprint"] != agent.guardrails.audience_fingerprint(remote):
        raise KitError("The account-specific routing changed since your preview. Prepare it again and show it first.")
    if remote.get("account_variants") and b["step"] == 1:
        current = specs.read_json(cid, "audience.json") or {}
        by_email = {x["email"]: x for x in current.get("included", [])}
        expected = [(m["to"], by_email.get(m["to"], {}).get("account_id"),
                     by_email.get(m["to"], {}).get("variant")) for m in b["messages"]]
        if _routing_rows(b["messages"]) != sorted(expected):
            raise KitError("The account-specific recipients changed since the preview. Prepare it again and show it first.")
    followups = _followups_after(remote, b["step"], p)
    if followups != b["followups"]:
        raise KitError("The follow-ups changed since the preview. Prepare it again and show it first.")
    nb = {k: b[k] for k in ("batch_id", "campaign_id", "step", "kind", "messages", "digest", "detail")}
    try:
        res = agent.send_approved(sh, nb, p)
    except Exception as e:
        sh.push({"approved_batches": [{**nb, "state": "FAILED", "detail": {**nb["detail"], "error": agent._plain(e),
                                                                           "approved_in": "Cortex Code"}}]})
        path.unlink(missing_ok=True)
        raise
    _remember(nb["batch_id"], res["sender_batch_id"])
    push = {"approved_batches": [{**nb, "state": "QUEUED", "detail": {**nb["detail"], **res, "approved_in": "Cortex Code"}}]}
    if followups:
        push["series_updates"] = [{"campaign_id": cid, "series": _series(remote, followups, p)}]
    sh.push(push)
    path.unlink(missing_ok=True)
    return {"queued": len(nb["messages"]), "followups_scheduled": len(followups), "batch_id": nb["batch_id"],
            "sends": "weekdays 9 to 5 while this Mac is on, up to your daily limit"}


def followups(cid, step=None, sh=None):
    """Follow-up copy waiting for approval (edited since it was approved, or never scheduled)."""
    p = load_profile()
    remote = _app_spec(sh or agent.Snowhouse(p), cid)
    approved = ((remote.get("series") or {}).get("steps")) or {}
    steps = [step] if step else followup_steps(remote)
    waiting = {str(s): h for s in steps if (h := step_hashes(remote, s, p)) and approved.get(str(s)) != h}
    if not waiting:
        return {"waiting": 0}
    return {"waiting": len(waiting), "digest": _digest_of(waiting), "followups": _followup_preview(remote, waiting, p),
            "ask": f"Schedule {len(waiting)} follow-up(s) with this copy?"}


def approve_followups(cid, digest, confirm, step=None, sh=None):
    if confirm != "APPROVE":
        raise KitError("Approving needs --confirm APPROVE, after the user said yes to this exact copy")
    p = load_profile()
    sh = sh or agent.Snowhouse(p)
    remote = _app_spec(sh, cid)
    approved = ((remote.get("series") or {}).get("steps")) or {}
    steps = [step] if step else followup_steps(remote)
    waiting = {str(s): h for s in steps if (h := step_hashes(remote, s, p)) and approved.get(str(s)) != h}
    if not waiting or _digest_of(waiting) != digest:
        raise KitError("The follow-up copy changed since you showed it. Show it again first.")
    sh.push({"series_updates": [{"campaign_id": cid, "series": _series(remote, waiting, p)}]})
    return {"scheduled": len(waiting)}


def stop_followups(cid, sh=None):
    p = load_profile()
    sh = sh or agent.Snowhouse(p)
    _app_spec(sh, cid)
    sh.push({"series_updates": [{"campaign_id": cid, "series": None}]})
    return {"stopped": True, "note": "No follow-ups send on their own. Emails already queued still go out unless cancelled."}


def cancel(batch_id, sh=None):
    p = load_profile()
    sid = sender_batch_id(batch_id)
    if not sid:
        raise KitError("That batch wasn't queued from this Mac. Cancel it in the app (Cancel batch).")
    res = sender(p, "cancel", sid)
    (sh or agent.Snowhouse(p)).push({"batches": [{"batch_id": batch_id, "state": "CANCELLED"}]})
    return {"cancelled": True, "sender": res}
