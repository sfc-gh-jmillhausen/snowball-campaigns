"""End to end through the CLI with a fake sender and faked APIs. No network, no real mail."""
import json
import sys
import time
from pathlib import Path

import pytest

from snowball_campaigns import cli, deliverability, verify
from snowball_campaigns import spec as specs

ROOT = Path(__file__).resolve().parents[1]
FAKE = '''#!/usr/bin/env python3
import json, os, sys
path = os.environ["FAKE_SENDER_STATE"]
state = json.load(open(path))
cmd = sys.argv[1]
if cmd == "messages":
    print(json.dumps({"messages": state["messages"]}))
elif cmd == "events":
    after = int(sys.argv[3])
    ev = [e for e in state["events"] if e["seq"] > after]
    print(json.dumps({"events": ev, "next_after": ev[-1]["seq"] if ev else after}))
elif cmd == "suppress":
    state["suppressed"].append(sys.argv[2]); json.dump(state, open(path, "w")); print("{}")
else:
    print(json.dumps({"enabled": False}))
'''


@pytest.fixture
def env(tmp_path, monkeypatch):
    monkeypatch.setenv("SNOWBALL_CAMPAIGNS_HOME", str(tmp_path / "kit"))
    state = tmp_path / "sender.json"
    state.write_text(json.dumps({"messages": [], "events": [], "suppressed": []}))
    monkeypatch.setenv("FAKE_SENDER_STATE", str(state))
    fake = tmp_path / "fake-sender"
    fake.write_text(FAKE.replace("/usr/bin/env python3", sys.executable))
    fake.chmod(0o755)
    monkeypatch.setattr(verify, "keychain", lambda service: "k")
    return {"state": state, "fake": str(fake), "tmp": tmp_path}


def run(capsys, *args):
    cli.main(list(args))
    return json.loads(capsys.readouterr().out)


def zb(valid_except=()):
    def call(path, params=None, body=None):
        return {"email_batch": [{"address": e["email_address"],
                                 "status": "invalid" if e["email_address"] in valid_except else "valid"}
                                for e in body["email_batch"]]}
    return call


def test_full_campaign_flow(env, capsys, monkeypatch):
    out = run(capsys, "init", "--name", "Pat Example", "--email", "pat.example@snowflake.com", "--book", "Avery Owner", "--tests", "mail_tester,glockapps",
              "--mail-tester-user", "pat", "--glockapps-project-id", "proj", "--sender-cmd", env["fake"])
    assert out["missing"] == [] and out["limits"]["campaign_gap_days"] == 28
    cid = run(capsys, "new", "Winter update", "--type", "update")["id"]

    s = specs.load(cid)
    s["audience"]["sides"] = ["technical", "business"]
    s["variants"] = {"leader": {"subject": "Something new in Snowflake", "paragraphs": ["A short note.", "Worth a look?"],
                                "why": "Leaders deciding on AI work"},
                     "default": {"subject": "Something new in Snowflake", "paragraphs": ["A short note for builders."]}}
    s["followups"] = [{"after_business_days": 3, "variants": {"default": {"paragraphs": ["Bumping this in case it got buried."]}}}]
    s["links"] = [{"label": "Docs", "url": "https://docs.snowflake.com/en/release-notes"}]
    specs.save(s)

    sql = run(capsys, "audience-sql", cid, "--pad")["sql"]
    assert "'Avery Owner'" in sql
    cols = ["PERSON_ID", "TYPE", "FIRST_NAME", "LAST_NAME", "TITLE", "SENIORITY", "DEPARTMENT", "IS_BUILDER", "EMAIL",
            "ACCOUNT_ID", "ACCOUNT_NAME", "ACCOUNT_OWNER", "ACCOUNT_CLEAN_TYPE", "ACCOUNT_SDR_NAME",
            "HAS_OPTED_OUT_OF_EMAIL", "SALES_EMAIL_OPT_OUT", "IS_DELETED", "IS_SNOWFLAKE_EMPLOYEE", "IS_FREE_EMAIL",
            "IS_DISPOSABLE_EMAIL", "CURRENT_OUTREACH_SEQUENCE_STATUS", "_PAD"]
    rows = [[f"P{i}", "Contact", f"Name{i}", "Doe", "Data Engineer", "VP" if i == 1 else "Individual Contributor",
             "Engineer", "true", f"p{i}@example.com", "001A", "Example Co", "Avery Owner", "Capacity", None,
             "true" if i == 5 else "false", "false", "false", "false", "false", "false", None, "x" if i == 1 else None]
            for i in range(1, 7)]
    result = env["tmp"] / "aud.json"
    result.write_text(json.dumps({"columns": [{"name": c} for c in cols], "rows": rows}))
    summary = run(capsys, "audience-load", cid, str(result))
    assert summary["included"] == 5 and summary["excluded_by_reason"] == {"Salesforce email opt-out": 1}

    monkeypatch.setattr(verify, "_call", zb(valid_except={"p6@example.com"}))
    v = run(capsys, "verify", cid)
    assert v["kept"] == 4 and v["dropped"] == 1

    blocked = run(capsys, "batch", cid)
    assert blocked["blocked"] and any("no tests" in p for p in blocked["problems"])

    # Deliverability: both versions need mail-tester; one GlockApps pass per step is enough.
    for key in ("leader", "default"):
        t = run(capsys, "test", cid, "--variant", key, "--kind", "mail-tester")
        sent = json.loads(Path(t["test_batch"]).read_text())
        assert sent["scope"] == "individual" and sent["messages"][0]["to"].endswith("@srv1.mail-tester.com")
        monkeypatch.setattr(deliverability, "_get_json", lambda url, headers=None, timeout=60: {"displayedMark": "9.4/10"})
        assert run(capsys, "test-result", cid, "--variant", key, "--kind", "mail-tester")["passed"]

    def glock(method, path, profile, body=None):
        if method == "POST":
            return {"result": {"testId": "t1", "emails": ["seed1@glock.example", "seed2@glock.example"],
                               "insertInBody": "glock-id-123"}}
        return {"result": {"finished": True, "stats": {"inboxRate": 85, "spamRate": 15}}}
    monkeypatch.setattr(deliverability, "_glock", glock)
    t = run(capsys, "test", cid, "--variant", "default", "--kind", "glockapps")
    seeds = json.loads(Path(t["test_batch"]).read_text())
    assert seeds["scope"] == "campaign" and "glock-id-123" in seeds["messages"][0]["text"]
    assert run(capsys, "test-result", cid, "--variant", "default", "--kind", "glockapps")["result"]["glockapps"]["inbox_rate"] == 0.85

    b = run(capsys, "batch", cid)
    batch = json.loads(Path(b["batch"]).read_text())
    assert b["messages"] == 4 and len(batch["messages"]) == 4
    leader = next(m for m in batch["messages"] if m["to"] == "p1@example.com")
    assert leader["text"].startswith("Hi Name1!") and "Worth a look?" in leader["text"]

    sys.path.insert(0, str(ROOT / "vendor" / "safe-email-send" / "src"))
    from safe_email_send.message import validate_html
    for m in batch["messages"]:
        validate_html(m["html"])

    assert "readout" in run(capsys, "readout", cid)

    # Pretend the sender sent step 1 six days ago, then one person replied.
    state = json.loads(env["state"].read_text())
    sent_at = time.time() - 6 * 86400
    state["messages"] = [{"id": f"<m{i}@x>", "message_id": f"<m{i}@x>", "recipient": m["to"], "source_id": m["source_id"],
                          "state": "ACCEPTED", "last_attempt_at": sent_at, "subject": m["subject"]}
                         for i, m in enumerate(batch["messages"])]
    replied = state["messages"][0]
    state["events"] = [{"seq": 1, "type": "REPLY_CANDIDATE", "message_id": replied["message_id"], "at": time.time()}]
    env["state"].write_text(json.dumps(state))

    again = run(capsys, "batch", cid)  # step 1 again: everyone is already in the campaign
    assert again["ready"] == 0

    gated = run(capsys, "batch", cid, "--step", "2")
    assert gated["blocked"]  # follow-up copy needs its own tests
    # Both versions render the same follow-up, so one set of tests covers both.
    run(capsys, "test", cid, "--step", "2", "--variant", "default", "--kind", "mail-tester")
    assert run(capsys, "test-result", cid, "--step", "2", "--variant", "default", "--kind", "mail-tester")["passed"]
    run(capsys, "test", cid, "--step", "2", "--variant", "default", "--kind", "glockapps")
    run(capsys, "test-result", cid, "--step", "2", "--variant", "default", "--kind", "glockapps")
    f = run(capsys, "batch", cid, "--step", "2")
    follow = json.loads(Path(f["batch"]).read_text())
    assert f["messages"] == 3 and f["held_by_reason"] == {"Replied": 1}
    assert all(m["subject"] == "Re: Something new in Snowflake" and m["in_reply_to"].startswith("<m") for m in follow["messages"])

    with pytest.raises(SystemExit):
        cli.main(["batch", cid, "--step", "3"])  # only one follow-up in this campaign
    capsys.readouterr()

    run(capsys, "unsubscribe", "p2@example.com")
    assert json.loads(env["state"].read_text())["suppressed"] == ["p2@example.com"]
    rep_rows = run(capsys, "replies", cid)
    assert rep_rows == [{**rep_rows[0], "email": replied["recipient"], "event": "REPLY_CANDIDATE", "name": "Name1 Doe"}]
    st = run(capsys, "status", cid)
    assert st["steps"]["1"]["sent"] == 4 and st["replied"] == 1

    run(capsys, "outcome", cid, replied["recipient"], "meeting")
    rep = run(capsys, "report")
    assert rep["totals"]["people"] == 4 and rep["totals"]["replied"] == 1 and rep["totals"]["meetings"] == 1
    assert rep["totals"]["unsubscribed"] == 1


def test_new_campaign_is_blocked_by_28_day_gap(env, capsys, monkeypatch):
    run(capsys, "init", "--name", "Pat Example", "--email", "pat.example@snowflake.com", "--book", "Avery Owner",
        "--sender-cmd", env["fake"])
    state = json.loads(env["state"].read_text())
    state["messages"] = [{"message_id": "<a@x>", "recipient": "p1@example.com", "source_id": "camp:2026-11-old:1:P1",
                          "state": "ACCEPTED", "last_attempt_at": time.time() - 10 * 86400}]
    env["state"].write_text(json.dumps(state))
    cid = run(capsys, "new", "Another one", "--type", "campaign")["id"]
    s = specs.load(cid)
    s["variants"] = {"default": {"subject": "Hello", "paragraphs": ["Hi."]}}
    s["theme"], s["links"] = "A customer story", [{"label": "Story", "url": "https://www.snowflake.com/story"}]
    specs.save(s)
    result = env["tmp"] / "aud.json"
    result.write_text(json.dumps([{"PERSON_ID": "P1", "EMAIL": "p1@example.com", "ACCOUNT_ID": "001", "FIRST_NAME": "Al",
                                   "IS_BUILDER": True}]))
    out = run(capsys, "audience-load", cid, str(result))
    assert out["included"] == 0 and list(out["excluded_by_reason"]) == ["Emailed by you too recently (campaign gap)"]


def test_import_existing_campaign_and_continue_it(env, capsys, monkeypatch):
    run(capsys, "init", "--name", "Pat Example", "--email", "pat.example@snowflake.com", "--book", "Avery Owner",
        "--mail-tester-user", "pat", "--glockapps-project-id", "proj", "--sender-cmd", env["fake"], "--tests", "mail_tester,glockapps")
    ago = lambda d: time.time() - d * 86400
    cid_ = lambda i: f"003TEST{i:011d}"
    m = lambda i, sid, at, subject, state="ACCEPTED": {"message_id": f"<{sid}@x>", "recipient": f"p{i}@example.com",
                                                        "source_id": sid, "state": state, "last_attempt_at": at, "subject": subject}
    state = json.loads(env["state"].read_text())
    state["messages"] = [
        m(1, f"old:abc:{cid_(1)}", ago(12), "Subject A"), m(1, f"old:abc:{cid_(1)}#followup", ago(8), "Re: Subject A"),
        m(2, f"old:abc:{cid_(2)}", ago(12), "Subject A"), m(2, f"old:abc:{cid_(2)}#followup", ago(8), "Re: Subject A"),
        m(3, f"old:abc:manual:sfdc-{cid_(3)}", ago(12), "Subject A"),
        m(4, "old:abc:manual:9e55-uuid", ago(12), "Subject B"), m(4, "nudge:p4@example.com", ago(8), "Re: Subject B"),
        m(5, "nudge:p5@example.com", ago(8), "Re: Subject A"),
        m(6, f"old:abc:{cid_(6)}:cancelled:<z@x>", ago(12), "Subject A", state="CANCELLED"),
        m(7, "something-else:1", ago(12), "Unrelated"),
    ]
    env["state"].write_text(json.dumps(state))

    src = ["--source", "old:abc:", "--source", "nudge:@2", "--followup-suffix", "#followup"]
    dry = run(capsys, "import", "Old bootcamp", "--type", "event", *src, "--dry-run")
    assert dry == {"people": 5, "sent": 8, "sent_by_step": {"1": 4, "2": 4}}
    out = run(capsys, "import", "Old bootcamp", "--type", "event", *src)
    cid = out["id"]
    assert out["sent_by_step"] == {"1": 4, "2": 4} and out["subjects"][0] == "Subject A"
    assert cid_(1) in out["sql"] and "'p4@example.com'" in out["sql"] and "_PAD" in out["sql"]
    with pytest.raises(SystemExit):  # same sources can't be imported twice
        cli.main(["import", "Again", "--type", "event", "--source", "old:abc:"])
    capsys.readouterr()

    # Current Salesforce data: p2 opted out since, p5 isn't found.
    rows = [{"PERSON_ID": cid_(i) if i != 4 else "003OTHER000000004", "EMAIL": f"p{i}@example.com", "ACCOUNT_ID": "001",
             "FIRST_NAME": f"Name{i}", "LAST_NAME": "Doe", "ACCOUNT_NAME": "Example Co, Inc.", "SALES_EMAIL_OPT_OUT": i == 2}
            for i in (1, 2, 3, 4)]
    result = env["tmp"] / "people.json"
    result.write_text(json.dumps(rows))
    loaded = run(capsys, "import-load", cid, str(result))
    assert loaded["included"] == 3
    assert loaded["excluded_by_reason"] == {"Salesforce sales email opt-out": 1, "Not found in Salesforce now": 1}

    for step in ("1", "2"):  # sent before import: never again
        with pytest.raises(SystemExit):
            cli.main(["batch", cid, "--step", step])
        capsys.readouterr()

    # Status counts the imported sends, and the gap rule sees them as this campaign's first email.
    st = run(capsys, "status", cid)
    assert st["steps"]["1"]["sent"] == 4 and st["steps"]["2"]["sent"] == 4

    from snowball_campaigns import service
    service.save_campaign(cid, {"variants": {}, "followups": [
        {"after_business_days": 3, "variants": {"default": {"paragraphs": ["Last nudge: seats are going."]}}}]})
    s = specs.load(cid)
    assert s["variants"]["default"]["locked"] and len(s["followups"]) == 2 and s["followups"][0]["locked"]
    assert set(service.lint(cid)["lint"]) == {"3:default"}

    monkeypatch.setattr(verify, "_call", zb())
    assert run(capsys, "verify", cid)["kept"] == 3
    monkeypatch.setattr(deliverability, "_get_json", lambda url, headers=None, timeout=60: {"displayedMark": "9.4/10"})
    monkeypatch.setattr(deliverability, "_glock", lambda method, path, profile, body=None: (
        {"result": {"testId": "t1", "emails": ["seed@glock.example"], "insertInBody": "gid"}} if method == "POST"
        else {"result": {"finished": True, "stats": {"inboxRate": 90}}}))
    for kind in ("mail-tester", "glockapps"):
        run(capsys, "test", cid, "--step", "3", "--variant", "default", "--kind", kind)
        run(capsys, "test-result", cid, "--step", "3", "--variant", "default", "--kind", kind)
    b = run(capsys, "batch", cid, "--step", "3")
    msgs = {x["to"]: x for x in json.loads(Path(b["batch"]).read_text())["messages"]}
    assert set(msgs) == {"p1@example.com", "p4@example.com"}  # p3 never got step 2; p2 opted out; p5 not found
    assert msgs["p1@example.com"]["subject"] == "Re: Subject A" and msgs["p4@example.com"]["subject"] == "Re: Subject B"
    assert msgs["p4@example.com"]["in_reply_to"] == "<nudge:p4@example.com@x>"
    assert msgs["p1@example.com"]["references"] == f"<old:abc:{cid_(1)}@x> <old:abc:{cid_(1)}#followup@x>"
    assert msgs["p1@example.com"]["text"].startswith("Hi Name1!")


def test_people_and_board_commands(env, capsys):
    run(capsys, "init", "--name", "Pat Example", "--email", "pat.example@snowflake.com", "--book", "Avery Owner",
        "--sender-cmd", env["fake"])
    assert "'Avery Owner'" in run(capsys, "people-sql")["sql"]
    pid = lambda i: f"003X{i:014d}"
    rows = [{"PERSON_ID": pid(i), "FIRST_NAME": f"Name{i}", "LAST_NAME": "Doe", "TITLE": t, "SENIORITY": s,
             "EMAIL": f"p{i}@example.com", "ACCOUNT_ID": "001A0000000000001", "ACCOUNT_NAME": "Example Co, Inc."}
            for i, (t, s) in enumerate([("CEO", "CxO / Founder"), ("VP Data", "VP"), ("Data Manager", "Manager")], 1)]
    f = env["tmp"] / "book.json"
    f.write_text(json.dumps(rows))
    assert run(capsys, "people-load", str(f))["people"] == 3
    chart = run(capsys, "people", "example")
    assert [(p["name"], p["reports_to"]) for p in chart["people"]] == [
        ("Name1 Doe", None), ("Name2 Doe", "Name1 Doe"), ("Name3 Doe", "Name2 Doe")]
    out = run(capsys, "org", "Example", pid(3), "--under", pid(1))
    assert out["lines"] == {pid(3): pid(1)}
    assert run(capsys, "people", "001A0000000000001")["people"][2]["set_by_you"] is True
    with pytest.raises(SystemExit):
        cli.main(["people", "nomatch"])
    capsys.readouterr()
    assert run(capsys, "linkedin", pid(2), "PENDING")["status"] == "PENDING"
    cid = run(capsys, "new", "Winter update", "--type", "update")["id"]
    b = run(capsys, "board", cid)
    assert [s["id"] for s in b["stages"]][:2] == ["queue", "emailed"] and b["stopped"] == 0


def test_keys_set_checks_zerobounce_then_saves_without_echoing(env):
    from snowball_campaigns import service

    saved, key = {}, "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6"
    good = lambda path, params: {"Credits": "250"} if params["api_key"] == key else {"Credits": "-1"}
    out = service.set_key("zerobounce", ask=lambda prompt: f" {key}\n", call=good,
                          store=lambda svc, value: saved.update({svc: value}))
    assert saved == {"zerobounce-api": key} and out["credits"] == 250 and key not in json.dumps(out)

    with pytest.raises(service.KitError, match="didn't accept"):
        service.set_key("zerobounce", ask=lambda prompt: "f" * 32, call=good, store=lambda *a: saved.clear())
    with pytest.raises(service.KitError, match="doesn't look like"):
        service.set_key("glockapps", ask=lambda prompt: 'x" & do shell script "', store=lambda *a: saved.clear())
    assert saved == {"zerobounce-api": key}


def test_missing_key_points_at_the_window_not_terminal(monkeypatch):
    from snowball_campaigns import config

    monkeypatch.setattr(config.subprocess, "run", lambda *a, **k: (_ for _ in ()).throw(FileNotFoundError()))
    with pytest.raises(config.KitError) as e:
        config.keychain("zerobounce-api")
    assert "snowball-campaigns keys set zerobounce" in str(e.value) and "Terminal" not in str(e.value)
