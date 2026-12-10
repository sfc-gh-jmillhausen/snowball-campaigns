"""The local app over real HTTP: security checks and the full campaign flow. No network, no real mail."""
import http.client
import json
import sys
import threading
import time

import pytest

from snowball_campaigns import deliverability, verify
from snowball_campaigns.app.server import build_server

FAKE = '''#!/usr/bin/env python3
import hashlib, json, os, sys
path = os.environ["FAKE_SENDER_STATE"]
st = json.load(open(path))
cmd, args = sys.argv[1], sys.argv[2:]
def save(): json.dump(st, open(path, "w"))
def fail(msg): print(json.dumps({"error": msg}), file=sys.stderr); sys.exit(2)
if cmd == "messages":
    print(json.dumps({"messages": st["messages"]}))
elif cmd == "events":
    after = int(args[1]); ev = [e for e in st["events"] if e["seq"] > after]
    print(json.dumps({"events": ev, "next_after": ev[-1]["seq"] if ev else after}))
elif cmd == "prepare":
    batch = json.load(open(args[0])); bid = "b%d" % (len(st["batches"]) + 1)
    digest = hashlib.sha256(json.dumps(batch, sort_keys=True).encode()).hexdigest()
    st["batches"][bid] = {"batch": batch, "digest": digest, "approved": False}; save()
    print(json.dumps({"batch_id": bid, "digest": digest, "state": "PENDING_APPROVAL"}))
elif cmd == "preview":
    b = st["batches"][args[0]]
    print(json.dumps({"batch_id": args[0], "digest": b["digest"], "scope": b["batch"]["scope"], "expires_at": 1e10,
                      "eligibility": b["batch"].get("eligibility"), "config_matches": True,
                      "policy": {"interval_seconds": 20, "max_24h": 300, "timezone": "UTC", "hours": "Mon-Fri 09:00-17:00"},
                      "messages": [{**m, "html": m["html"] + "<div>sig</div>"} for m in b["batch"]["messages"]]}))
elif cmd == "approve":
    b = st["batches"][args[0]]
    if args[2] != b["digest"]: fail("digest mismatch")
    b["approved"] = True; save(); print(json.dumps({"approved": args[0]}))
elif cmd == "send-now":
    n = 0
    for bid, b in st["batches"].items():
        if b["approved"] and not b.get("sent"):
            for i, m in enumerate(b["batch"]["messages"]):
                st["messages"].append({"message_id": "<%s-%d@x>" % (bid, i), "recipient": m["to"], "source_id": m["source_id"],
                                       "state": "ACCEPTED", "last_attempt_at": 1.0, "subject": m["subject"]}); n += 1
            b["sent"] = True
    save(); print(json.dumps({"sent": n}))
elif cmd == "suppress":
    st["suppressed"].append(args[0]); save(); print("{}")
else:
    print(json.dumps({"enabled": False, "pause_reason": "User paused sending", "cmd": cmd}))
'''


@pytest.fixture
def app(tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("SNOWBALL_CAMPAIGNS_HOME", str(tmp_path / "kit"))
    state = tmp_path / "sender.json"
    state.write_text(json.dumps({"messages": [], "events": [], "suppressed": [], "batches": {}}))
    monkeypatch.setenv("FAKE_SENDER_STATE", str(state))
    fake = tmp_path / "fake-sender"
    fake.write_text(FAKE.replace("/usr/bin/env python3", sys.executable))
    fake.chmod(0o755)
    monkeypatch.setattr(verify, "keychain", lambda s: "k")
    monkeypatch.setattr(deliverability, "keychain", lambda s: "k")
    monkeypatch.setattr(verify, "_call", lambda path, params=None, body=None: {"email_batch": [
        {"address": e["email_address"], "status": "valid"} for e in body["email_batch"]]})
    httpd, st, url = build_server(token="test-token")
    port = httpd.server_address[1]
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    yield {"port": port, "tmp": tmp_path, "fake": str(fake), "state": state, "url": url}
    httpd.shutdown()
    httpd.server_close()


def call(app, method, path, body=None, token="test-token", origin="auto", host=None):
    c = http.client.HTTPConnection("127.0.0.1", app["port"], timeout=20)
    headers = {"Host": host or f"127.0.0.1:{app['port']}"}
    if token:
        headers["X-Session-Token"] = token
    if method == "POST":
        headers["Content-Type"] = "application/json"
        if origin:
            headers["Origin"] = f"http://127.0.0.1:{app['port']}" if origin == "auto" else origin
    c.request(method, path, body=json.dumps(body or {}) if method == "POST" else None, headers=headers)
    r = c.getresponse()
    data = r.read()
    c.close()
    try:
        return r.status, json.loads(data)
    except ValueError:
        return r.status, data


def ok(app, method, path, body=None):
    status, data = call(app, method, path, body)
    assert status == 200, data
    return data


def test_binds_localhost_and_url_carries_token_in_fragment(app):
    assert app["url"].startswith("http://127.0.0.1:") and app["url"].endswith("/#t=test-token")


def test_security_checks(app):
    assert call(app, "GET", "/api/home", token=None)[0] == 401
    assert call(app, "GET", "/api/home", token="wrong")[0] == 401
    assert call(app, "GET", "/api/home", host="evil.example:80")[0] == 403
    assert call(app, "POST", "/api/pause", origin="https://evil.example")[0] == 403
    assert call(app, "POST", "/api/pause", origin=None)[0] == 403
    status, page = call(app, "GET", "/", token=None)
    assert status == 200 and b"Snowball Campaigns" in page  # the shell has no data and needs no token
    assert call(app, "GET", "/api/campaigns/../../etc")[0] == 404


def test_full_flow_over_http(app, monkeypatch):
    ok(app, "GET", "/api/home")
    from snowball_campaigns import service
    service.init(name="Pat Example", email="pat.example@snowflake.com", book="Avery Owner", mail_tester_user="pat",
                 glockapps_project_id="proj", sender_cmd=app["fake"])
    home = ok(app, "GET", "/api/home")
    assert home["has_profile"] and home["campaigns"] == []
    cid = ok(app, "POST", "/api/campaigns", {"name": "Winter update", "type": "update"})["id"]

    variants = {"default": {"subject": "Something new in Snowflake", "paragraphs": ["A short note for {account}."], "why": "Everyone"}}
    saved = ok(app, "POST", f"/api/campaigns/{cid}/save", {"patch": {"variants": variants, "audience": {"sides": ["technical", "business"]},
                                                                 "links": [{"label": "Docs", "url": "https://docs.snowflake.com/en/release-notes"}],
                                                                     "followups": [{"after_business_days": 3, "variants": {"default": {"paragraphs": ["Bumping this."]}}}]}})
    assert saved["problems"] == []
    assert call(app, "POST", f"/api/campaigns/{cid}/save", {"patch": {"id": "x"}})[0] == 400  # only editable fields

    rows = [{"PERSON_ID": f"P{i}", "TYPE": "Contact", "FIRST_NAME": f"Name{i}", "LAST_NAME": "Doe", "EMAIL": f"p{i}@example.com",
             "ACCOUNT_ID": "001A", "ACCOUNT_NAME": "Example Co, Inc.", "IS_BUILDER": True} for i in range(1, 4)]
    result = app["tmp"] / "result.json"
    result.write_text(json.dumps(rows))
    assert call(app, "POST", f"/api/campaigns/{cid}/audience-load", {"file": "/etc/passwd"})[0] == 400
    assert ok(app, "POST", f"/api/campaigns/{cid}/audience-load", {"file": str(result)})["included"] == 3
    detail = ok(app, "GET", f"/api/campaigns/{cid}")
    assert detail["audience"]["unverified"] == 3 and detail["emails"][0]["subject"] == "Something new in Snowflake"
    assert "Example Co." in detail["emails"][0]["text"]
    assert ok(app, "POST", f"/api/campaigns/{cid}/verify")["kept"] == 3

    assert ok(app, "POST", f"/api/campaigns/{cid}/batch", {"step": 1})["blocked"]
    # Deliverability tests for both steps, sent through prepare/preview/approve/send-now.
    monkeypatch.setattr(deliverability, "_get_json", lambda url, headers=None, timeout=60: {"displayedMark": "9.6/10"})
    monkeypatch.setattr(deliverability, "_glock", lambda method, path, profile, body=None: (
        {"result": {"testId": "t1", "emails": ["seed@glock.example"], "insertInBody": "gid"}} if method == "POST"
        else {"result": {"finished": True, "stats": {"inboxRate": 90}}}))
    for step in (1, 2):
        for kind in ("mail-tester", "glockapps"):
            t = ok(app, "POST", f"/api/campaigns/{cid}/test", {"step": step, "variant": "default", "kind": kind})
            prep = ok(app, "POST", f"/api/campaigns/{cid}/prepare", {"path": t["test_batch"]})
            ok(app, "POST", "/api/preview", {"batch_id": prep["batch_id"]})
            ok(app, "POST", "/api/approve", {"batch_id": prep["batch_id"], "digest": prep["digest"]})
            assert ok(app, "POST", f"/api/campaigns/{cid}/test-result", {"step": step, "variant": "default", "kind": kind})["passed"]
    # Test sends went out; they are not campaign sends.
    json_state = json.loads(app["state"].read_text())
    json_state["batches"] = {k: {**v, "sent": True} for k, v in json_state["batches"].items()}
    app["state"].write_text(json.dumps(json_state))

    b = ok(app, "POST", f"/api/campaigns/{cid}/batch", {"step": 1})
    assert b["messages"] == 3
    assert call(app, "POST", f"/api/campaigns/{cid}/prepare", {"path": "/etc/hosts"})[0] == 400  # only this campaign's batches
    prep = ok(app, "POST", f"/api/campaigns/{cid}/prepare", {"path": b["batch"]})
    status, err = call(app, "POST", "/api/approve", {"batch_id": prep["batch_id"], "digest": prep["digest"]})
    assert status == 400 and "preview" in err["error"]  # must preview this exact batch first
    pv = ok(app, "POST", "/api/preview", {"batch_id": prep["batch_id"]})
    assert len(pv["messages"]) == 3 and pv["messages"][0]["text"].startswith("Hi Name")
    ok(app, "POST", "/api/approve", {"batch_id": prep["batch_id"], "digest": prep["digest"]})
    assert ok(app, "POST", "/api/send-now")["sent"] == 3

    detail = ok(app, "GET", f"/api/campaigns/{cid}")
    assert detail["status"]["steps"]["1"]["sent"] == 3
    st = json.loads(app["state"].read_text())
    for m in st["messages"]:
        m["last_attempt_at"] = time.time() - 7 * 86400
    reply_to = next(m for m in st["messages"] if m["source_id"].startswith(f"camp:{cid}:1:"))
    st["events"] = [{"seq": 1, "type": "REPLY_CANDIDATE", "message_id": reply_to["message_id"], "at": time.time()}]
    app["state"].write_text(json.dumps(st))

    f = ok(app, "POST", f"/api/campaigns/{cid}/batch", {"step": 2})
    assert f["messages"] == 2 and f["held_by_reason"] == {"Replied": 1}
    replies = ok(app, "GET", f"/api/campaigns/{cid}/replies")
    assert replies[0]["event"] == "REPLY_CANDIDATE"
    ok(app, "POST", "/api/unsubscribe", {"email": replies[0]["email"]})
    ok(app, "POST", f"/api/campaigns/{cid}/outcome", {"email": replies[0]["email"], "kind": "meeting"})
    res = ok(app, "POST", "/api/results", {})
    assert res["totals"]["meetings"] == 1 and "Campaign results" in res["html"]
    assert ok(app, "POST", f"/api/campaigns/{cid}/readout")["html"].count("Example Co") >= 1

    # Pipeline board: the unsubscribed replier is stopped; the other two were emailed.
    b = ok(app, "GET", f"/api/campaigns/{cid}/board")
    assert b["counts"]["stopped"] == 1 and b["counts"]["emailed"] == 2
    others = [c["email"] for c in b["cards"] if c["stage"] == "emailed"]
    moved = ok(app, "POST", f"/api/campaigns/{cid}/board/move", {"emails": others[:1] + [replies[0]["email"]], "stage": "opportunity"})
    assert moved == {"moved": 1, "outcomes_logged": 1}  # stopped people can't be moved
    assert call(app, "POST", f"/api/campaigns/{cid}/board/move", {"emails": others, "stage": "nope"})[0] == 400
    assert ok(app, "GET", f"/api/campaigns/{cid}/board")["counts"]["opportunity"] == 1
    assert ok(app, "POST", "/api/results", {})["totals"]["meetings"] == 1
    tl = ok(app, "POST", f"/api/campaigns/{cid}/board/card", {"email": others[0]})["timeline"]
    assert [r["what"] for r in tl][:1] == ["First email sent"] and "Moved to Opportunity" in [r["what"] for r in tl]
    assert call(app, "POST", f"/api/campaigns/{cid}/board/stages", {"stages": [{"name": "Called"}]})[0] == 404
    b = ok(app, "GET", f"/api/campaigns/{cid}/board")
    assert [s["name"] for s in b["stages"]] == ["In queue", "Emailed", "Followed up", "Replied", "Meeting set", "Opportunity"]
    assert b["counts"]["opportunity"] == 1  # moves into the fixed stages stick
    home = ok(app, "GET", "/api/home")
    assert [f["name"] for f in home["campaigns"][0]["funnel"]][:2] == ["In queue", "Emailed"]


def test_people_org_chart_and_linkedin_over_http(app):
    from snowball_campaigns import service
    service.init(name="Pat Example", email="pat.example@snowflake.com", book="Avery Owner", sender_cmd=app["fake"])
    assert ok(app, "GET", "/api/people") == {"loaded": False, "accounts": []}
    assert "'Avery Owner'" in ok(app, "GET", "/api/people/sql")["sql"]
    acct = "001A0000000000001"
    pid = lambda i: f"003X{i:014d}"
    rows = [{"PERSON_ID": pid(i), "TYPE": "Contact", "FIRST_NAME": f"Name{i}", "LAST_NAME": "Doe", "TITLE": title, "SENIORITY": sen,
             "EMAIL": f"p{i}@example.com", "ACCOUNT_ID": acct, "ACCOUNT_NAME": "Example Co", "ACCOUNT_OWNER": "Avery Owner",
             "IS_BUILDER": True}
            for i, (title, sen) in enumerate([("Chief Executive Officer", "CxO / Founder"), ("CTO", "CxO / Founder"),
                                              ("VP Engineering", "VP"), ("Director, Engineering", "Director / Head of")], 1)]
    result = app["tmp"] / "book.json"
    result.write_text(json.dumps(rows))
    assert ok(app, "POST", "/api/people/load", {"file": str(result)}) ["people"] == 4
    accts = ok(app, "GET", "/api/people")["accounts"]
    assert accts == [{**accts[0], "account": "Example Co", "people": 4, "connected": 0}]
    d = ok(app, "GET", f"/api/people/{acct}")
    assert d["tree"]["roots"] == [pid(1)] and d["tree"]["nodes"][pid(3)]["parent"] == pid(2)
    assert call(app, "GET", "/api/people/not-an-account")[0] == 404
    assert call(app, "GET", "/api/people", token=None)[0] == 401

    r = ok(app, "POST", "/api/people/org", {"account_id": acct, "person_id": pid(4), "action": "set", "manager_id": pid(1)})
    assert r["lines"] == {pid(4): pid(1)} and r["tree"]["nodes"][pid(4)]["manual"]
    status, err = call(app, "POST", "/api/people/org", {"account_id": acct, "person_id": pid(2), "action": "set", "manager_id": pid(3)})
    assert status == 400 and "own team" in err["error"]
    assert call(app, "POST", "/api/people/org", {"account_id": "x", "person_id": pid(2), "action": "top"})[0] == 400
    assert call(app, "POST", "/api/people/org", {"account_id": acct, "person_id": pid(2), "action": "set", "manager_id": "003Y00000000000099"})[0] == 400
    assert ok(app, "POST", "/api/people/org", {"account_id": acct, "person_id": pid(4), "action": "reset"})["lines"] == {}

    assert ok(app, "POST", "/api/people/linkedin", {"person_id": pid(2), "status": "CONNECTED"})["status"] == "CONNECTED"
    assert call(app, "POST", "/api/people/linkedin", {"person_id": pid(2), "status": "CONNECTED", "url": "javascript:alert(1)"})[0] == 400
    assert ok(app, "GET", "/api/people")["accounts"][0]["connected"] == 1
    status, js = call(app, "GET", "/people.js", token=None)
    assert status == 200 and b"layoutOrg" in js
