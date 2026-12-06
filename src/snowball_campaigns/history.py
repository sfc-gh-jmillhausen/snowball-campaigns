"""Send history: what this mailbox already sent and what came back.

Source of truth is the sender's own ledger (`safe-email-send messages` / `events`), so
history covers every email the mailbox sent through it, not only kit campaigns.
Kit messages carry source_id `camp:<campaign>:<step>:<person_id>`; anything else
(older campaigns) counts as a first email for frequency limits.
"""
import json
import subprocess
from datetime import datetime, timezone

from .config import KitError, data_dir, write_private

SENT_STATES = {"ACCEPTED", "UNKNOWN", "IN_FLIGHT"}  # possibly delivered: count it
PENDING_STATES = {"QUEUED"}                          # approved and waiting to send: count it too
REPLY = {"REPLY_CANDIDATE", "REPLY_REVIEW"}


def parse_source(source_id):
    parts = (source_id or "").split(":")
    if len(parts) >= 4 and parts[0] in ("camp", "lite") and parts[2].isdigit() and ":cancelled" not in source_id:
        return parts[0], parts[1], int(parts[2]), ":".join(parts[3:])
    return "other", None, 1, None


def sender(profile, *args):
    cmd = [profile.get("sender_cmd") or "safe-email-send", *args]
    try:
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
    except FileNotFoundError:
        raise KitError("safe-email-send is not installed. Run the setup skill.") from None
    if res.returncode:
        try:
            err = json.loads(res.stderr.strip().splitlines()[-1]).get("error")
        except (ValueError, IndexError):
            err = "unknown error"
        raise KitError(f"safe-email-send {args[0]} failed: {err}")
    return json.loads(res.stdout)


def dne_path():
    return data_dir() / "do-not-email.json"


def load_dne():
    p = dne_path()
    return json.loads(p.read_text()) if p.exists() else {}


def add_dne(email, reason):
    dne = load_dne()
    dne[email.strip().lower()] = {"reason": reason, "at": datetime.now(timezone.utc).isoformat(timespec="seconds")}
    write_private(dne_path(), json.dumps(dne, indent=1, sort_keys=True))


class History:
    def __init__(self, messages, events, dne, now=None):
        self.now = now or datetime.now(timezone.utc).timestamp()
        self.dne = {k.lower(): v for k, v in dne.items()}
        self.by_email, self.by_id = {}, {}
        for m in messages:
            kind, campaign, step, person = parse_source(m.get("source_id"))
            state = m.get("state") or ""
            if state not in SENT_STATES | PENDING_STATES:
                continue
            at = m.get("last_attempt_at") or self.now
            rec = {"message_id": m.get("message_id") or m.get("id"), "campaign": campaign, "step": step,
                   "person": person, "state": state, "at": float(at), "subject": m.get("subject"),
                   "sent": state in SENT_STATES}
            email = (m.get("recipient") or "").lower()
            self.by_email.setdefault(email, []).append(rec)
            self.by_id[rec["message_id"]] = (email, rec)
        self.events, self.event_at = {}, {}
        for e in events:
            hit = self.by_id.get(e.get("message_id"))
            if hit:
                kind = e.get("type")
                self.events.setdefault(hit[0], set()).add(kind)
                hit[1].setdefault("events", set()).add(kind)
                at = float(e.get("at") or self.now)
                times = self.event_at.setdefault(hit[0], {})
                times[kind] = max(times.get(kind, 0), at)

    @classmethod
    def load(cls, profile):
        messages = sender(profile, "messages").get("messages", [])
        events, after = [], 0
        while True:
            page = sender(profile, "events", "--after", str(after))
            events += page.get("events", [])
            if not page.get("events") or page.get("next_after", after) == after:
                break
            after = page["next_after"]
        return cls(messages, events, load_dne())

    def sends(self, email):
        return self.by_email.get(email.lower(), [])

    def replied(self, email, within_days=None):
        times = self.event_at.get(email.lower(), {})
        last = max((times[k] for k in REPLY if k in times), default=None)
        if last is None:
            return False
        return within_days is None or self.now - last < within_days * 86400

    def bounced(self, email):
        return "BOUNCE_CANDIDATE" in self.events.get(email.lower(), set())

    def auto_replied(self, email):
        return "AUTO_REPLY" in self.events.get(email.lower(), set())

    def last_first_email(self, email, exclude_campaign=None):
        """Latest first email (step 1, or any non-kit email) from another campaign."""
        times = [s["at"] for s in self.sends(email) if s["step"] == 1 and s["campaign"] != exclude_campaign]
        return max(times) if times else None

    def campaign_steps(self, campaign_id):
        """{email: {step: record}} for one campaign."""
        out = {}
        for email, recs in self.by_email.items():
            for r in recs:
                if r["campaign"] == campaign_id:
                    out.setdefault(email, {})[r["step"]] = r
        return out
