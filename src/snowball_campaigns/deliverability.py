"""Deliverability test suite. A step can't be batched until its tests pass on the exact copy.

1. lint        built-in copy and spam checks (copy_lint), always required
2. mail_tester send the real email to a mail-tester.com address, need score >= 8/10
3. glockapps   send to GlockApps seed inboxes, need inbox rate >= 70%
Each result is stored with a hash of the rendered copy; editing the copy invalidates it.
Google Postmaster Tools needs DNS access to the sending domain (IT), so it isn't a gate.
"""
import hashlib
import json
import re
import secrets
import urllib.error
import urllib.request
from datetime import datetime, timezone

from . import spec as specs
from .config import KitError, keychain
from .copy_lint import check_message
from .render import render

GLOCK = "https://api.glockapps.com/gateway/spamtest-v2/api"
# Inboxes and filters B2B mail meets: Gmail, Google Workspace, Outlook, Office 365, and the Google, Microsoft,
# Proofpoint and Barracuda spam filters (ids from GET /providers). Override with glockapps_provider_groups.
GLOCK_GROUPS = ["5", "59", "42", "63", "3", "17", "50", "64", "65", "54"]


def content_hash(spec, step, key, profile):
    subject, text, body = render(spec, step, key, "Alex", profile)
    sig = [profile.get("email"), profile.get("first_name"), profile.get("footer_address")]
    data = [subject, text, body, sig]
    if spec.get("account_variants"):
        data.append(json.dumps(spec["account_variants"], sort_keys=True, separators=(",", ":")))
    return hashlib.sha256(json.dumps(data).encode()).hexdigest()[:16]


def _tests(spec):
    return specs.read_json(spec["id"], "tests.json", {})


def _save(spec, tests):
    specs.write_json(spec["id"], "tests.json", tests)


def record(spec, step, key, profile, name, result):
    tests = _tests(spec)
    entry = tests.setdefault(str(step), {}).setdefault(key, {})
    h = content_hash(spec, step, key, profile)
    if entry.get("hash") != h:
        entry.clear()
        entry["hash"] = h
    entry[name] = {**result, "at": datetime.now(timezone.utc).isoformat(timespec="seconds")}
    _save(spec, tests)
    return entry


def run_lint(spec, step, key, profile):
    subject, text, body = render(spec, step, key, "Alex", profile)
    items = check_message(subject, text, body)
    ok = not any(level == "error" for level, _ in items)
    record(spec, step, key, profile, "lint", {"passed": ok, "items": items})
    return ok, items


def _by_hash(spec, step):
    by_hash = {}
    for entry in _tests(spec).get(str(step), {}).values():
        merged = by_hash.setdefault(entry.get("hash"), {})
        for name, result in entry.items():
            if name != "hash" and (name not in merged or result.get("at", "") > merged[name].get("at", "")):
                merged[name] = result
    return by_hash


def status(spec, step, key, profile):
    """Current test results for one step/version ({} if none on this exact copy)."""
    return _by_hash(spec, step).get(content_hash(spec, step, key, profile), {})


def gate(spec, step, keys, profile):
    """Problems that block batching step `step` for variant `keys`. Empty = clear.

    Results are matched by content hash, so versions that render the same email
    (common for follow-ups) share one test.
    """
    by_hash = _by_hash(spec, step)
    required = profile["required_tests"]
    problems = []
    glock_ok = False
    for key in keys:
        entry = by_hash.get(content_hash(spec, step, key, profile))
        if not entry:
            problems.append(f"step {step} {key}: no tests on the current copy (Tests tab, or `snowball-campaigns test`)")
            continue
        if not (entry.get("lint") or {}).get("passed"):
            problems.append(f"step {step} {key}: lint not passed")
        if "mail_tester" in required:
            mt = entry.get("mail_tester") or {}
            if mt.get("score") is None:
                problems.append(f"step {step} {key}: mail-tester score missing")
            elif mt["score"] < profile["min_mail_tester_score"]:
                problems.append(f"step {step} {key}: mail-tester {mt['score']}/10 is below {profile['min_mail_tester_score']}")
        gl = entry.get("glockapps") or {}
        if gl.get("inbox_rate") is not None and gl["inbox_rate"] >= profile["min_glockapps_inbox_rate"]:
            glock_ok = True
    if "glockapps" in required and not glock_ok and not problems:
        problems.append(f"step {step}: no passing GlockApps test (inbox rate >= "
                        f"{int(profile['min_glockapps_inbox_rate'] * 100)}%) on the current copy")
    return problems


# mail-tester.com ---------------------------------------------------------------

def mail_tester_address(profile):
    """(token, address). With a paid mail-tester account, `<prefix>-<random>@srv1...`; without one, a free
    `test-<random>` address, made the same way mail-tester.com's page makes them (3 free tests a day)."""
    user = profile.get("mail_tester_user")
    if user:
        token = secrets.token_hex(4)
        return token, f"{user}-{token}@{profile['mail_tester_domain']}"
    alphabet = "abcdefghijklmnopqrstuvwxyz0123456789"
    token = "test-" + "".join(secrets.choice(alphabet) for _ in range(9))
    return token, f"{token}@{profile['mail_tester_domain']}"


def _get_json(url, headers=None, timeout=60):
    req = urllib.request.Request(url, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        raise KitError(f"HTTP {e.code} from {url.split('?')[0]}") from None
    except (urllib.error.URLError, ValueError):
        raise KitError(f"No usable response from {url.split('?')[0]}") from None


def mail_tester_score(data):
    """mail-tester JSON: displayedMark '9.5/10' (mark is the penalty, <= 0)."""
    if data.get("status") is False:
        return None
    shown = str(data.get("displayedMark") or "")
    m = re.match(r"\s*(-?\d+(?:\.\d+)?)\s*/\s*10", shown)
    if m:
        return float(m.group(1))
    if isinstance(data.get("mark"), (int, float)):
        return round(10 + float(data["mark"]), 1)
    return None


def mail_tester_fetch(profile, token, get=None):
    get = get or _get_json
    user = profile.get("mail_tester_user")
    test_id = f"{user}-{token}" if user else token  # free addresses: the token is the whole test id
    try:
        data = get(f"https://www.mail-tester.com/{test_id}?format=json")
    except KitError:
        data = get(f"https://www.mail-tester.com/{test_id}&format=json")  # the form mail-tester's docs show
    return mail_tester_score(data), data.get("title")


# GlockApps ---------------------------------------------------------------------

def _glock(method, path, profile, body=None):
    key = keychain(profile["keychain"]["glockapps"])
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(f"{GLOCK}{path}", data=data, method=method,
                                 headers={"x-api-key": key, **({"Content-Type": "application/json"} if data else {})})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        raise KitError(f"GlockApps API error {e.code} (check the API key; the free plan has 2 tests a month)") from None
    except urllib.error.URLError:
        raise KitError("GlockApps API unreachable") from None


def glockapps_start(profile, note, call=None):
    call = call or _glock
    pid = profile.get("glockapps_project_id")
    if not pid:
        raise KitError("Set glockapps_project_id in your profile (setup skill shows how to find it).")
    res = call("POST", f"/projects/{pid}/manualTest", profile,
               {"testType": "ManualTest", "providerGroupIds": profile.get("glockapps_provider_groups") or GLOCK_GROUPS,
                "note": note[:200]})
    result = res.get("result", res)
    if not result.get("testId") or not result.get("emails"):
        raise KitError("GlockApps did not return a test id and seed list")
    return {"test_id": result["testId"], "seeds": [e.lower() for e in result["emails"]],
            "insert_in_body": result.get("insertInBody") or ""}


def glockapps_fetch(profile, test_id, call=None):
    call = call or _glock
    pid = profile["glockapps_project_id"]
    res = call("GET", f"/projects/{pid}/tests?testId={test_id}", profile)
    item = res.get("result") or {}
    stats = item.get("stats") or {}
    return {"finished": bool(item.get("finished")), "inbox_rate": _rate(stats.get("inboxRate")),
            "spam_rate": _rate(stats.get("spamRate")), "other_rate": _rate(stats.get("otherRate")),
            "seeds": item.get("seedAccountsTotal")}


def _rate(v):
    if v is None:
        return None
    v = float(v)
    return v / 100 if v > 1 else v
