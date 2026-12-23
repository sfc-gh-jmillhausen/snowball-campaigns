"""Campaign pipeline board: everyone in a campaign, by stage. Pure logic over send history.

Six fixed stages (board_stages.json, shared with the app): In queue, Emailed, Followed up, Replied,
Meeting set, Opportunity. Nobody can add, rename, remove or reorder them. They fill in on their own,
forward only:
  queue        in the campaign's people, nothing sent yet
  emailed      first email sent
  followed_up  any follow-up sent
  replied      the reply watcher flagged a reply to one of this campaign's emails
  meeting      a meeting or registration was recorded
  opportunity  an opportunity was recorded
A card you move stays put
until a later automatic event would move it further on, never back. Bounced, unsubscribed and
do-not-email people sit in a separate Stopped lane.
"""
import json
from datetime import datetime, timezone
from pathlib import Path

_STAGES = json.loads(Path(__file__).with_name("board_stages.json").read_text())
DEFAULT_STAGES = [{"id": s["id"], "name": s["name"]} for s in _STAGES["stages"]]
AUTO = [s["id"] for s in DEFAULT_STAGES]
OUTCOME_FOR = {"meeting": "meeting", "opportunity": "opportunity"}
STOPPED = _STAGES["stopped"]["id"]


def _ts(iso):
    try:
        return datetime.fromisoformat(iso).timestamp()
    except (TypeError, ValueError):
        return 0.0


def _reply_at(steps, kinds=("REPLY_CANDIDATE", "REPLY_REVIEW")):
    """Latest of `kinds` on this person's emails in one campaign ({step: record})."""
    return max((r["event_at"][k] for r in steps.values() for k in kinds if k in r.get("event_at", {})), default=None)


def _auto_events(email, steps, history, outcomes):
    """[(auto stage, at)] reached by this person, in AUTO order."""
    ev = [("queue", 0.0)]
    if 1 in steps and steps[1]["sent"]:
        ev.append(("emailed", steps[1]["at"]))
    fups = [r["at"] for n, r in steps.items() if n >= 2 and r["sent"]]
    if fups:
        if len(ev) == 1:  # follow-up only (e.g. an imported follow-up to someone invited another way)
            ev.append(("emailed", min(fups)))
        ev.append(("followed_up", max(fups)))
    # Only replies to this campaign's emails: a reply to another campaign belongs on that board.
    reply = _reply_at(steps)
    if reply:
        ev.append(("replied", reply))
    for kind, stage in (("meeting", "meeting"), ("registered", "meeting"), ("opportunity", "opportunity")):
        hits = [_ts(o["at"]) for o in outcomes if o["email"] == email and o["kind"] == kind]
        if hits:
            ev.append((stage, min(hits)))
    best = {}
    for stage, at in ev:
        best[stage] = max(best.get(stage, 0.0), at)
    return sorted(best.items(), key=lambda x: AUTO.index(x[0]))


def place(stages, auto_events, manual):
    """(stage id, since) for one person."""
    index = {s["id"]: i for i, s in enumerate(stages)}
    reached = [(st, at) for st, at in auto_events if st in index]
    auto_id, auto_at = reached[-1] if reached else (stages[0]["id"], 0.0)
    if manual and manual.get("stage") in index:
        m_at = float(manual.get("at") or 0)
        later = [(st, at) for st, at in reached if at > m_at and index[st] > index[manual["stage"]]]
        if later:
            return later[-1]
        return manual["stage"], m_at
    return auto_id, auto_at


def compute(spec, board_state, aud, steps, history, outcomes, linkedin, now):
    """Cards for the board. aud = audience.json (or None); steps = history.campaign_steps(id)."""
    stages = DEFAULT_STAGES  # fixed; stages saved by older versions are ignored
    manual = {e: m for e, m in (board_state.get("manual") or {}).items() if m.get("stage") in AUTO}
    aud = aud or {}
    people = {x["email"]: {**x, "left_out": None} for x in aud.get("included", [])}
    for x in aud.get("excluded", []):
        if x.get("email") in steps and x["email"] not in people:
            people[x["email"]] = {**x, "left_out": x.get("reason")}
    for email in steps:  # sent but not in the people list (e.g. never refreshed): still on the board
        people.setdefault(email, {"email": email, "first": "", "last": "", "account": "", "left_out": None})
    cards = []
    for email, p in people.items():
        s = steps.get(email, {})
        ev = _auto_events(email, s, history, outcomes)
        stop = ("Bounced" if history.bounced(email) else
                "Unsubscribed / do not email" if email in history.dne else None)
        if stop:
            stage, since = STOPPED, max((at for _, at in ev), default=0.0)
        else:
            stage, since = place(stages, ev, manual.get(email))
        sent_steps = sorted(n for n, r in s.items() if r["sent"])
        li = linkedin.get(p.get("person_id") or "", {})
        cards.append({
            "email": email, "person_id": p.get("person_id"), "name": f"{p.get('first') or ''} {p.get('last') or ''}".strip() or email,
            "title": p.get("title"), "account": p.get("account"), "account_id": p.get("account_id"),
            "tier": p.get("tier"), "side": p.get("side"), "stage": stage, "stopped": stop,
            "since": since or None, "days": int((now - since) // 86400) if since else None,
            "last_step": sent_steps[-1] if sent_steps else None, "queued": any(not r["sent"] for r in s.values()),
            "replied": _reply_at(s) is not None, "auto_reply": _reply_at(s, ("AUTO_REPLY",)) is not None,
            "left_out": p.get("left_out"), "linkedin": li.get("status", "NONE"), "linkedin_url": li.get("url"),
            "manual": email in manual})
    order = {s["id"]: i for i, s in enumerate(stages)}
    cards.sort(key=lambda c: (order.get(c["stage"], 99), -(c["since"] or 0)))
    counts = {s["id"]: 0 for s in stages}
    counts[STOPPED] = 0
    for c in cards:
        counts[c["stage"]] = counts.get(c["stage"], 0) + 1
    return {"stages": stages, "cards": cards, "counts": counts, "auto": AUTO}


def timeline(email, steps, history, outcomes, manual_log):
    """Everything that happened to one person in this campaign, oldest first."""
    rows = []
    for n, r in sorted(steps.get(email, {}).items()):
        rows.append({"at": r["at"], "what": ("First email" if n == 1 else f"Follow-up {n - 1}") +
                     (" sent" if r["sent"] else " queued"), "detail": r.get("subject")})
    names = {"REPLY_CANDIDATE": "Reply", "REPLY_REVIEW": "Reply (check)", "AUTO_REPLY": "Auto-reply",
             "BOUNCE_CANDIDATE": "Bounce"}
    latest = {}
    for r in steps.get(email, {}).values():
        for kind, at in r.get("event_at", {}).items():
            latest[kind] = max(latest.get(kind, 0), at)
    for kind, at in latest.items():
        if kind in names:
            rows.append({"at": at, "what": names[kind], "detail": None})
    for o in outcomes:
        if o["email"] == email:
            rows.append({"at": _ts(o["at"]), "what": f"Logged {o['kind']}", "detail": o.get("note") or None})
    for m in manual_log:
        if m["email"] == email:
            rows.append({"at": m["at"], "what": f"Moved to {m['stage_name']}", "detail": None})
    return sorted(rows, key=lambda r: r["at"])


def now_ts():
    return datetime.now(timezone.utc).timestamp()
