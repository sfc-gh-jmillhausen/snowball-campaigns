"""Send history: what this mailbox already sent and what came back.

Source of truth is the sender's own ledger (`safe-email-send messages` / `events`), so
history covers every email the mailbox sent through it, not only kit campaigns.
Kit messages carry source_id `camp:<campaign>:<step>:<person_id>`. Older campaigns become
kit campaigns through import rules (imports.json, written by `snowball-campaigns import`);
anything else counts as a first email for frequency limits.
"""
import json
import re
import subprocess
from datetime import datetime, timezone

from .config import KitError, data_dir, write_private

SENT_STATES = {"ACCEPTED", "UNKNOWN", "IN_FLIGHT"}  # possibly delivered: count it
PENDING_STATES = {"QUEUED"}                          # approved and waiting to send: count it too
REPLY = {"REPLY_CANDIDATE", "REPLY_REVIEW"}
CONTACT = re.compile(r"^(?:manual:sfdc-)?(00[3Q][A-Za-z0-9]{12,15})$")


def parse_source(source_id, rules=()):
    """(kind, campaign, step, person) for a sender source_id."""
    sid = source_id or ""
    parts = sid.split(":")
    if len(parts) >= 4 and parts[0] in ("camp", "lite") and parts[2].isdigit() and ":cancelled" not in sid:
        return parts[0], parts[1], int(parts[2]), ":".join(parts[3:])
    for rule in rules:
        if not sid.startswith(rule["prefix"]) or ":cancelled" in sid:
            continue
        rest, step = sid[len(rule["prefix"]):], int(rule.get("step", 1))
        suffix = rule.get("followup_suffix")
        if suffix and rest.endswith(suffix):
            rest, step = rest[: -len(suffix)], step + 1
        m = CONTACT.match(rest)
        return "import", rule["campaign"], step, m.group(1) if m else None
    return "other", None, 1, None


def imports_path():
    return data_dir() / "imports.json"


def load_rules():
    p = imports_path()
    return json.loads(p.read_text()).get("rules", []) if p.exists() else []


def add_rules(campaign_id, rules):
    existing = [r for r in load_rules() if r["campaign"] != campaign_id]
    for r in rules:
        if any(r["prefix"] == e["prefix"] for e in existing):
            raise KitError(f"{r['prefix']} is already imported into another campaign")
    write_private(imports_path(), json.dumps({"rules": existing + [{**r, "campaign": campaign_id} for r in rules]}, indent=1))


def sender(profile, *args):
    cmd = [profile.get("sender_cmd") or "safe-email-send", *args]
    try:
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
    except FileNotFoundError:
        raise KitError("safe-email-send is not installed. Run the setup skill.") from None
    if res.returncode:
        lines = [x for x in res.stderr.strip().splitlines() if x.strip()]
        try:
            err = json.loads(lines[-1]).get("error")
        except (ValueError, IndexError, AttributeError):
            # Not the sender's JSON: argparse or a crash. An unknown command means an older install.
            last = lines[-1] if lines else ""
            err = ("this Mac's sender is out of date; it updates itself within a day, or run the setup again"
                   if "invalid choice" in last else last[-200:] or "unknown error")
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
    def __init__(self, messages, events, dne, now=None, rules=()):
        self.now = now or datetime.now(timezone.utc).timestamp()
        self.dne = {k.lower(): v for k, v in dne.items()}
        self.by_email, self.by_id = {}, {}
        for m in messages:
            kind, campaign, step, person = parse_source(m.get("source_id"), rules)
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
        return cls(messages, events, load_dne(), rules=load_rules())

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
        """{email: {step: record}} for one campaign (the latest record per step)."""
        out = {}
        for email, recs in self.by_email.items():
            for r in sorted(recs, key=lambda x: x["at"]):
                if r["campaign"] == campaign_id:
                    out.setdefault(email, {})[r["step"]] = r
        return out
