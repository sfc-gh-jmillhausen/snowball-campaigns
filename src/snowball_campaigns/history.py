"""Send history: what this mailbox already sent and what came back.

With the Snowball app (profile has state_schema) the source of truth is the app: every check (the
28-day gap, replies, bounces, already in this campaign, follow-up eligibility, today's sends, the
do-not-email list, which older sends belong to which campaign) reads it from SC_AGENT_HISTORY, so any
Mac, or two at once, decide from the same record. The sender pushes what it saw in Gmail before it
decides anything. Only the local kit (no app) reads the sender's own ledger (`safe-email-send messages`
/ `events`). Kit messages carry source_id `camp:<campaign>:<step>:<person_id>`; older campaigns become
kit campaigns through import rules, and anything else counts as a first email for frequency limits.
"""
import json
import re
import subprocess
from datetime import datetime, timezone

from .config import KitError, data_dir, write_private

SENT_STATES = {"ACCEPTED", "UNKNOWN", "IN_FLIGHT"}  # possibly delivered: count it
PENDING_STATES = {"QUEUED"}                          # approved and waiting to send: count it too
REPLY = {"REPLY_CANDIDATE", "REPLY_REVIEW"}
# People you're already talking to (the app's SC_BOARD outcomes and SC_ORG relationships), strongest
# first. A bulk campaign never emails them: you follow up personally.
WARM = {"champion": "You marked them Close / champion",
        "opportunity": "Opportunity logged on one of your campaigns",
        "meeting": "Meeting set on one of your campaigns",
        "in_person": "You marked them Met in person",
        "virtual": "You marked them Met virtually"}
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


APP_TTL_SECONDS = 30  # one cycle shares one read; anything the sender pushes clears it
_app_fetch = None
_app_cache = {"at": 0.0, "value": None}


def use_app(fetch):
    """The sender bridge passes its Snowhouse session here (fetch(after) -> one SC_AGENT_HISTORY page)."""
    global _app_fetch
    _app_fetch = fetch
    forget_app()


def forget_app():
    _app_cache.update(at=0.0, value=None)


def from_app(profile, now=None):
    """Everything the checks need, from the app. Raises when the app can't be read: nothing is decided
    from a stale or partial picture."""
    now = now or datetime.now(timezone.utc).timestamp()
    if _app_cache["value"] is not None and now - _app_cache["at"] < APP_TTL_SECONDS:
        return _app_cache["value"]
    fetch = _app_fetch
    if fetch is None:  # a CLI run in chat, outside the bridge: open a session once
        from . import agent
        sh = agent.Snowhouse(profile)
        fetch = lambda after: sh.call("SC_AGENT_HISTORY", {"after": after})  # noqa: E731
        use_app(fetch)
    try:
        page = fetch(0)
        if page.get("error"):
            raise KitError(page["error"])
        value = {k: page.get(k) or [] for k in ("messages", "events", "dne", "import_rules", "verify", "warm")}
        value["max_seq"] = int(page.get("max_seq") or 0)
        while len(page.get("events") or []) >= HISTORY_PAGE:
            page = fetch(page["events"][-1]["seq"])
            value["events"] += page.get("events") or []
    except KitError:
        raise
    except Exception as e:
        raise KitError("Couldn't read your send history from the Snowball app, so nothing was prepared. "
                       f"It retries on its own ({(str(e).splitlines() or ['no answer'])[0][:160]}).") from None
    _app_cache.update(at=now, value=value)
    return value


HISTORY_PAGE = 2000  # SC_AGENT_HISTORY's events page size


class History:
    def __init__(self, messages, events, dne, now=None, rules=(), warm=()):
        self.now = now or datetime.now(timezone.utc).timestamp()
        self.dne = {k.lower(): v for k, v in dne.items()}
        self.warm = {}
        for w in warm:
            email, why = (w.get("email") or "").lower(), w.get("why")
            if email and why in WARM and (email not in self.warm or list(WARM).index(why) < list(WARM).index(self.warm[email])):
                self.warm[email] = why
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
                rec_at = hit[1].setdefault("event_at", {})
                rec_at[kind] = max(rec_at.get(kind, 0), at)
                times = self.event_at.setdefault(hit[0], {})
                times[kind] = max(times.get(kind, 0), at)

    @classmethod
    def load(cls, profile):
        if profile.get("state_schema"):
            app = from_app(profile)
            dne = {d["email"].lower(): {"reason": d.get("reason") or "Do not email"} for d in app["dne"] if d.get("email")}
            messages = [{**m, "last_attempt_at": m.get("at")} for m in app["messages"]]
            return cls(messages, app["events"], dne, rules=app["import_rules"], warm=app.get("warm") or ())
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

    def _event_at(self, email, kinds, campaign=None):
        """Latest time of any of `kinds` on this person's emails; with campaign, only that campaign's emails."""
        if campaign is None:
            times = self.event_at.get(email.lower(), {})
            return max((times[k] for k in kinds if k in times), default=None)
        return max((r["event_at"][k] for r in self.sends(email) if r["campaign"] == campaign
                    for k in kinds if k in r.get("event_at", {})), default=None)

    def reply_at(self, email, campaign=None):
        return self._event_at(email, REPLY, campaign)

    def replied(self, email, within_days=None, campaign=None):
        """A real reply (not an auto-reply). With campaign, only a reply to that campaign's emails."""
        last = self.reply_at(email, campaign)
        if last is None:
            return False
        return within_days is None or self.now - last < within_days * 86400

    def bounced(self, email):
        return "BOUNCE_CANDIDATE" in self.events.get(email.lower(), set())

    def auto_replied(self, email, campaign=None):
        return self._event_at(email, {"AUTO_REPLY"}, campaign) is not None

    def warm_reason(self, email):
        """Why you're already talking to this person (a meeting, an opportunity, a relationship you set), or None."""
        why = self.warm.get(email.lower())
        return WARM[why] if why else None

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
