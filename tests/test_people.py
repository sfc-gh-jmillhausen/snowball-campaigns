"""Org chart inference (ported from Snowball's lib/org-chart.test.ts), the pipeline board rules,
and the people store. Pure logic: no sender, no network."""
import json

import pytest

from snowball_campaigns import board, history, org, people
from snowball_campaigns.config import KitError

NOW = 1_800_000_000.0
_n = [0]


@pytest.fixture(autouse=True)
def kit_home(tmp_path, monkeypatch):
    monkeypatch.setenv("SNOWBALL_CAMPAIGNS_HOME", str(tmp_path))


def mk(title, level, side="technical", function=""):
    _n[0] += 1
    return {"id": f"c{_n[0]}", "title": title, "level": level, "side": side, "function": function, "department": ""}


# org chart -------------------------------------------------------------------

def test_titles():
    assert org.top_score("Chief Executive Officer") == 1 and org.top_score("CEO & Co-Founder") == 1
    for t in ("President", "President & COO", "Vice President, Sales", "SVP Engineering", "Co-Founder", "Founder"):
        assert org.top_score(t) == 0
    assert org.title_functions("CTO") == {"engineering"}
    assert "data" in org.title_functions("VP, Data & Analytics")
    assert "finance" in org.title_functions("Director of FP&A")


def test_infer_parents_by_function_side_and_top():
    ceo, cto, cfo = mk("Chief Executive Officer", 0, "business"), mk("CTO", 0), mk("CFO", 0, "business")
    vp_data, vp_fin = mk("VP, Data Engineering", 1), mk("VP Finance", 1, "business")
    dir_data, dir_tax = mk("Director, Data Platform", 2), mk("Tax Director", 2, "business")
    dir_sec, dir_odd = mk("Director of Security", 2), mk("Director of Facilities", 2, "business")
    mgr_data = mk("Manager, Data Engineering", 3)
    p = org.infer_parents([ceo, cto, cfo, vp_data, vp_fin, dir_data, dir_tax, dir_sec, dir_odd, mgr_data])
    assert p[ceo["id"]] is None and p[cto["id"]] == ceo["id"] and p[cfo["id"]] == ceo["id"]
    assert p[vp_data["id"]] == cto["id"] and p[vp_fin["id"]] == cfo["id"]
    assert p[dir_data["id"]] == vp_data["id"] and p[dir_tax["id"]] == vp_fin["id"]
    assert p[dir_sec["id"]] == vp_data["id"] and p[dir_odd["id"]] == vp_fin["id"]  # same side at closest level
    assert p[mgr_data["id"]] == dir_data["id"]  # managers sit under directors (4 levels)


def test_assistants_and_bare_founders_are_never_managers():
    boss, ea = mk("CEO", 0, "business"), mk("Executive Assistant to Chief Marketing Officer", 0, "business")
    mkt = mk("Director, Marketing", 2, "business")
    p = org.infer_parents([boss, ea, mkt])
    assert p[ea["id"]] == boss["id"] and p[mkt["id"]] == boss["id"]
    founder, cfo = mk("Co-Founder", 0, "business", "Exec"), mk("CFO", 0, "business", "Exec")
    vp = mk("VP, Product Development", 1, "business", "Exec")
    assert org.infer_parents([founder, cfo, vp])[vp["id"]] == cfo["id"]


def test_no_ceo_means_c_suite_peers():
    a, b = mk("CTO", 0), mk("CFO", 0, "business")
    assert org.infer_parents([a, b]) == {a["id"]: None, b["id"]: None}
    assert org.build_tree([mk("President", 0, "business"), b])["top"] is None
    boss = mk("Founder & CEO", 0, "business")
    assert org.build_tree([boss, b])["top"] == boss["id"]


def test_manual_lines_loops_and_moves():
    ceo, cto, vp, dr = mk("CEO", 0, "business"), mk("CTO", 0), mk("VP Engineering", 1), mk("Director, Engineering", 2)
    allp = [ceo, cto, vp, dr]
    t = org.build_tree(allp, {dr["id"]: ceo["id"], cto["id"]: None})
    assert t["nodes"][dr["id"]]["parent"] == ceo["id"] and t["nodes"][dr["id"]]["manual"]
    assert t["nodes"][dr["id"]]["suggested"] == vp["id"] and t["roots"] == [ceo["id"], cto["id"]]
    t = org.build_tree(allp, {cto["id"]: dr["id"], vp["id"]: "elsewhere", ceo["id"]: ceo["id"]})
    assert t["nodes"][cto["id"]]["parent"] == ceo["id"] and not t["nodes"][cto["id"]]["manual"]  # would loop
    assert t["nodes"][vp["id"]]["parent"] == cto["id"] and t["nodes"][ceo["id"]]["parent"] is None
    t = org.build_tree(allp)
    assert org.descendants(t, cto["id"]) == {vp["id"], dr["id"]}
    assert not org.can_move(allp, {}, cto["id"], vp["id"])  # under their own team
    assert org.can_move(allp, {}, ceo["id"], cto["id"])  # the top can go under someone who reported to them
    moved = org.build_tree(allp, {ceo["id"]: cto["id"]})
    assert moved["top"] is None and moved["roots"] == [cto["id"]] and moved["nodes"][ceo["id"]]["manual"]


def test_next_ceo_takes_the_top():
    a, b, c = mk("CEO", 0, "business"), mk("Chief Executive Officer, EMEA", 0, "business"), mk("CTO", 0)
    t = org.build_tree([a, b, c], {a["id"]: b["id"]})
    assert t["top"] == b["id"] and t["roots"] == [b["id"]] and t["nodes"][c["id"]]["parent"] == b["id"]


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


def test_custom_stages_keep_cards_and_order():
    old = board.DEFAULT_STAGES
    new, moved = board.normalize_stages([{"id": "queue", "name": "To do"}, {"id": "emailed", "name": "Emailed"},
                                         {"name": "Called"}, {"id": "replied", "name": "Replied"}], old)
    assert [s["name"] for s in new] == ["To do", "Emailed", "Called", "Replied"] and new[2]["id"].startswith("s-")
    assert moved == {"followed_up": "emailed", "meeting": "replied", "opportunity": "replied"}
    for bad in ([{"name": "Only one"}], [{"name": "A"}, {"name": "a"}], [{"name": "x" * 40}, {"name": "B"}],
                [{"id": "replied", "name": "Replied"}, {"id": "queue", "name": "Queue"}]):
        with pytest.raises(KitError):
            board.normalize_stages(bad, old)
    # Cards land on the furthest stage that still exists.
    stages = [{"id": "queue", "name": "Q"}, {"id": "emailed", "name": "E"}]
    assert board.place(stages, [("queue", 0.0), ("emailed", 5.0), ("replied", 9.0)], None) == ("emailed", 5.0)
