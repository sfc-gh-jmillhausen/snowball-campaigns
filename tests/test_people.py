"""The pipeline board rules and the people store. Pure logic: no sender, no network."""
import json

import pytest

from snowball_campaigns import board, history, people
from snowball_campaigns.config import KitError

NOW = 1_800_000_000.0
@pytest.fixture(autouse=True)
def kit_home(tmp_path, monkeypatch):
    monkeypatch.setenv("SNOWBALL_CAMPAIGNS_HOME", str(tmp_path))


# people store ----------------------------------------------------------------

def row(i, **kw):
    r = {"PERSON_ID": f"003X{i:014d}", "TYPE": "Contact", "FIRST_NAME": f"name{i}", "LAST_NAME": "Doe", "TITLE": "VP Data",
         "SENIORITY": "VP", "JOB_FUNCTION": "Data", "DEPARTMENT": "Data Science", "IS_BUILDER": True,
         "EMAIL": f"p{i}@example.com", "ACCOUNT_ID": "001A0000000000001", "ACCOUNT_NAME": "Example Co, Inc.",
         "ACCOUNT_OWNER": "Avery Owner", "ACCOUNT_CLEAN_TYPE": "Capacity", "_PAD": None}
    r.update(kw)
    return r


def test_book_sql_and_load(tmp_path):
    sql = people.book_sql(["Avery Owner"])
    assert "'Avery Owner'" in sql and "'CxO / Founder'" in sql and "_PAD" in sql and "IS_SNOWFLAKE_EMPLOYEE" in sql
    with pytest.raises(KitError):
        people.book_sql([])
    f = tmp_path / "book.json"
    f.write_text(json.dumps([row(1), row(2, SENIORITY="Individual Contributor"), row(3, FIRST_NAME="Metabase", LAST_NAME="Metabase"),
                             row(4, LAST_NAME="UNSPECIFIED", SENIORITY="Manager")]))
    out = people.load_book(str(f), ["Avery Owner"])
    assert out == {"people": 2, "accounts": 1, "skipped": 2}
    ps = people.account_people("001A0000000000001")
    assert [(p["name"], p["level"], p["account"]) for p in ps] == [("Name1 Doe", 1, "Example Co"), ("Name4", 3, "Example Co")]


def test_linkedin_status_and_url_checks():
    pid = "003X00000000000001"
    assert people.set_linkedin(pid, "PENDING")["status"] == "PENDING"
    assert people.set_linkedin(pid, "CONNECTED", "https://www.linkedin.com/in/someone")["url"].endswith("/someone")
    assert people.set_linkedin(pid, "CONNECTED")["url"].endswith("/someone")  # None keeps the link
    for bad in ("javascript:alert(1)", "https://evil.example/in/x", "http://www.linkedin.com/in/x"):
        with pytest.raises(KitError):
            people.set_linkedin(pid, "CONNECTED", bad)
    with pytest.raises(KitError):
        people.set_linkedin(pid, "MAYBE")
    with pytest.raises(KitError):
        people.set_linkedin("../etc", "NONE")
    people.set_linkedin(pid, "NONE", "")
    assert pid not in people.linkedin()


# pipeline board --------------------------------------------------------------

def msg(email, source, at, state="ACCEPTED"):
    return {"recipient": email, "source_id": source, "state": state, "last_attempt_at": at, "message_id": f"<{source}@x>",
            "subject": "Hi"}


def make(messages, events=(), dne=None):
    return history.History(messages, list(events), dne or {}, now=NOW)


def test_board_auto_stages_forward_only_and_stopped():
    cid = "2026-12-test"
    aud = {"included": [{"email": f"p{i}@example.com", "first": f"P{i}", "person_id": f"003X{i:014d}"} for i in range(1, 7)]}
    h = make([msg("p1@example.com", f"camp:{cid}:1:a", NOW - 9 * 86400),
              msg("p2@example.com", f"camp:{cid}:1:b", NOW - 9 * 86400), msg("p2@example.com", f"camp:{cid}:2:b", NOW - 3 * 86400),
              msg("p3@example.com", f"camp:{cid}:1:c", NOW - 9 * 86400),
              msg("p4@example.com", f"camp:{cid}:1:d", NOW - 9 * 86400),
              msg("p5@example.com", f"camp:{cid}:1:e", NOW - 9 * 86400)],
             events=[{"type": "REPLY_CANDIDATE", "message_id": f"<camp:{cid}:1:c@x>", "at": NOW - 86400},
                     {"type": "BOUNCE_CANDIDATE", "message_id": f"<camp:{cid}:1:d@x>", "at": NOW - 9 * 86400}],
             dne={"p5@example.com": {}})
    outcomes = [{"email": "p3@example.com", "kind": "meeting", "at": "2027-01-15T00:00:00+00:00"}]
    li = {"003X00000000000001": {"status": "CONNECTED"}}
    b = board.compute({"id": cid}, {}, aud, h.campaign_steps(cid), h, outcomes, li, NOW)
    stage = {c["email"]: c["stage"] for c in b["cards"]}
    assert stage == {"p1@example.com": "emailed", "p2@example.com": "followed_up", "p3@example.com": "meeting",
                     "p4@example.com": "stopped", "p5@example.com": "stopped", "p6@example.com": "queue"}
    assert b["counts"]["stopped"] == 2 and b["counts"]["queue"] == 1
    p1 = next(c for c in b["cards"] if c["email"] == "p1@example.com")
    assert p1["linkedin"] == "CONNECTED" and p1["days"] == 9 and p1["last_step"] == 1

    # A hand move sticks, even backwards; a later automatic event moves it on, never back.
    manual = {"p2@example.com": {"stage": "queue", "at": NOW}, "p1@example.com": {"stage": "replied", "at": NOW - 5 * 86400}}
    b = board.compute({"id": cid}, {"manual": manual}, aud, h.campaign_steps(cid), h, outcomes, li, NOW)
    stage = {c["email"]: c["stage"] for c in b["cards"]}
    assert stage["p2@example.com"] == "queue" and stage["p1@example.com"] == "replied"
    manual = {"p2@example.com": {"stage": "queue", "at": NOW - 5 * 86400}}  # follow-up 3 days ago beats the move
    b = board.compute({"id": cid}, {"manual": manual}, aud, h.campaign_steps(cid), h, outcomes, li, NOW)
    assert {c["email"]: c["stage"] for c in b["cards"]}["p2@example.com"] == "followed_up"


def test_stages_are_fixed_and_saved_custom_stages_are_ignored():
    assert [s["name"] for s in board.DEFAULT_STAGES] == ["In queue", "Emailed", "Followed up", "Replied", "Meeting set", "Opportunity"]
    assert not hasattr(board, "normalize_stages")
    assert board.place(board.DEFAULT_STAGES, [("queue", 0.0), ("emailed", 5.0), ("replied", 9.0)], None) == ("replied", 9.0)
    assert board.place(board.DEFAULT_STAGES, [("queue", 0.0), ("emailed", 5.0)], {"stage": "s-custom", "at": 6}) == ("emailed", 5.0)
