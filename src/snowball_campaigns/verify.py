"""ZeroBounce address check. Required before every send; the sender's prepare gate reads
the same cache and refuses any recipient without a fresh valid or catch-all result.

Statuses: send = valid, catch-all. hold = unknown (free, retried after a day).
Everything else (invalid, spamtrap, abuse, do_not_mail) is blocked.
Results are cached 90 days so re-checks don't spend credits.
"""
import json
import re
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

from .config import KitError, keychain, write_private

API = "https://api.zerobounce.net/v2"
CACHE_DAYS = 90
BATCH = 200  # validatebatch maximum
SEND = {"valid", "catch-all"}
HOLD = {"unknown"}


def _call(path, params=None, body=None, timeout=150):
    url = f"{API}/{path}" + ("?" + urllib.parse.urlencode(params) if params else "")
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json"} if data else {})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        raise KitError(f"ZeroBounce API error {e.code}") from None  # the key is in the request; report the code only
    except urllib.error.URLError:
        raise KitError("ZeroBounce API unreachable") from None


_team_key = None  # set by the sender bridge: returns the team's shared key from the Snowball app


def use_team_key(fetch):
    global _team_key
    _team_key = fetch


def api_key(profile):
    """The team's shared key when the Snowball app has one, else this Mac's own Keychain key."""
    if _team_key is None and profile.get("state_schema"):
        from . import agent  # a CLI run outside the bridge: ask the app once

        try:
            sh = agent.Snowhouse(profile)
            use_team_key(lambda: agent.team_key(sh))
        except Exception as e:
            agent._team_key_problems["zerobounce"] = (str(e).splitlines() or ["couldn't reach Snowhouse"])[0][:200]
            use_team_key(lambda: None)
    key = _team_key() if _team_key else None
    if key:
        return key
    try:
        return keychain(profile["keychain"]["zerobounce"])
    except KitError:
        if not profile.get("state_schema"):
            raise
        from . import agent

        why = agent.team_key_problem() or "no answer from Snowhouse"
        raise KitError(f"Address checks use the team's ZeroBounce key from the Snowball app, and it didn't come "
                       f"back ({why}). Don't ask for a key: fix that, then run this again.") from None


def _cache(profile):
    return Path(profile["verification_cache"])


_app_push = None  # set by the sender bridge: saves new results to the Snowball app


def use_app(push):
    global _app_push
    _app_push = push


def load_local(profile):
    p = _cache(profile)
    return json.loads(p.read_text()) if p.exists() else {}


def load_cache(profile):
    """With the app, its results are the record (any Mac's checks count). The Mac keeps a copy only because
    the sender re-checks each address against it right before sending."""
    if not profile.get("state_schema"):
        return load_local(profile)
    from .history import from_app
    cache = {}
    for r in from_app(profile)["verify"]:
        if r.get("email") and r.get("checked_at"):
            at = _when(r["checked_at"])
            cache[r["email"].lower()] = {"provider": "zerobounce", "status": r.get("status") or "unknown",
                                         "sub_status": r.get("sub_status") or "",
                                         "checked_at": at.astimezone(timezone.utc).isoformat(timespec="seconds")}
    write_private(_cache(profile), json.dumps({**load_local(profile), **cache}, indent=1, sort_keys=True))
    return cache


def _when(value):
    """A time from the app: ISO, or Snowflake's '2026-12-01 10:00:00.000 +0000'."""
    m = re.match(r"(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d:\d\d(?:\.\d+)?)\s*(Z|[+-]\d\d:?\d\d)?$", str(value).strip())
    if not m:
        raise KitError(f"Unreadable time from the app: {value!r}")
    zone = (m.group(3) or "+00:00").replace("Z", "+00:00")
    zone = zone if ":" in zone else zone[:3] + ":" + zone[3:]
    return datetime.fromisoformat(f"{m.group(1)}T{m.group(2)}{zone}")


def _save(profile, cache, new):
    write_private(_cache(profile), json.dumps({**load_local(profile), **cache}, indent=1, sort_keys=True))
    if not new or not profile.get("state_schema"):
        return
    push = _app_push
    if push is None:  # a CLI run in chat, outside the bridge
        from . import agent
        sh = agent.Snowhouse(profile)
        push = lambda rows: sh.push({"verify": rows})  # noqa: E731
    push([{"email": e, **{k: v for k, v in new[e].items() if k != "provider"}} for e in new])
    from .history import forget_app
    forget_app()


def fresh(entry, now=None):
    if not entry or entry.get("provider") != "zerobounce":
        return False
    now = now or datetime.now(timezone.utc)
    age = now - datetime.fromisoformat(entry["checked_at"])
    return age < timedelta(days=1 if entry.get("status") in HOLD else CACHE_DAYS)


def verdict(entry):
    status = (entry or {}).get("status", "unchecked")
    if status in SEND:
        return "send"
    if status in HOLD or status == "unchecked":
        return "hold"
    return "block"


def verify(emails, profile, call=None):
    call = call or _call
    emails = sorted({e.strip().lower() for e in emails if e and e.strip()})
    cache = load_cache(profile)
    todo = [e for e in emails if not fresh(cache.get(e))]
    if todo:
        key = api_key(profile)
        for i in range(0, len(todo), BATCH):
            chunk = todo[i:i + BATCH]
            res = call("validatebatch", body={"api_key": key, "email_batch": [{"email_address": e} for e in chunk]})
            now = datetime.now(timezone.utc).isoformat(timespec="seconds")
            got = {(r.get("address") or "").lower(): r for r in res.get("email_batch") or []}
            new = {}
            for e in chunk:
                r = got.get(e)
                if r is not None:
                    new[e] = cache[e] = {"provider": "zerobounce", "status": r.get("status", "unknown"),
                                         "sub_status": r.get("sub_status") or "", "checked_at": now}
            # Save after every chunk (to the app, and the Mac's copy) so a later failure doesn't waste spent credits.
            _save(profile, cache, new)
    return {e: cache.get(e, {"status": "unchecked"}) for e in emails}


def credits(profile, call=None):
    call = call or _call
    return int(call("getcredits", {"api_key": api_key(profile)}).get("Credits", -1))
