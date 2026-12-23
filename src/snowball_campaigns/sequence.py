"""Follow-up rules: max 3 per campaign, at least 3 business days apart, same thread.

A person gets step N only if they got step N-1, the gap has passed, and since then
there was no reply, bounce, auto-reply, unsubscribe or do-not-email entry, and nobody logged a
meeting or opportunity with them or marked them as someone you've met.
"""
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from .config import KitError


def business_days_between(start_ts, end_ts, tz):
    """Whole weekdays elapsed from start to end (start day not counted)."""
    zone = ZoneInfo(tz)
    a = datetime.fromtimestamp(start_ts, zone).date()
    b = datetime.fromtimestamp(end_ts, zone).date()
    days, d = 0, a
    while d < b:
        d += timedelta(days=1)
        if d.weekday() < 5:
            days += 1
    return days


def followup_candidates(spec, step, history, profile, now, audience):
    """(eligible, held) for follow-up `step` (2..4). audience = included people from step 1."""
    followups = spec.get("followups") or []
    if not 2 <= step <= 1 + len(followups):
        raise KitError(f"This campaign has {len(followups)} follow-up(s); step must be 2..{1 + len(followups)}")
    gap = max(int(followups[step - 2].get("after_business_days", 0)), profile["limits"]["followup_gap_business_days"])
    sent = history.campaign_steps(spec["id"])
    people = {p["email"]: p for p in audience}
    eligible, held = [], []
    for email, steps in sent.items():
        p = people.get(email)
        prev = steps.get(step - 1)
        if p is None or prev is None:
            continue
        if step in steps:
            continue  # already sent or queued
        why = None
        if not prev["sent"]:
            why = f"Step {step - 1} not sent yet"
        elif email in history.dne:
            why = "Do-not-email"
        elif history.replied(email):
            why = "Replied"
        elif history.bounced(email):
            why = "Bounced"
        elif history.warm_reason(email):
            why = f"{history.warm_reason(email)}; follow up personally"
        elif history.auto_replied(email):
            why = "Auto-reply (out of office or left); check by hand"
        else:
            elapsed = business_days_between(prev["at"], now, profile["timezone"])
            if elapsed < gap:
                why = f"Only {elapsed} of {gap} business days since step {step - 1}"
        if why:
            held.append({**p, "reason": why})
        else:
            eligible.append({**p, "in_reply_to": prev["message_id"], "thread_subject": prev.get("subject"),
                             "references": " ".join(steps[s]["message_id"] for s in sorted(steps) if s < step)})
    return eligible, held
