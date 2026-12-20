"""A sender on a new Mac loads its history from the app before it does anything else."""
import json

import pytest

from snowball_campaigns import agent

A, B = "<1.a@snowflake.com>", "<2.b@snowflake.com>"


class App:
    """SC_AGENT_HISTORY: messages on the first page, events paged by seq."""
    def __init__(self, events):
        self.events = events
        self.calls = []

    def call(self, proc, payload=None):
        self.calls.append((proc, payload))
        assert proc == "SC_AGENT_HISTORY"
        after = payload["after"]
        page = [e for e in self.events if e["seq"] > after][:agent.HISTORY_PAGE]
        return {"max_seq": 9000, "events": page, "messages": [] if after else [
            {"message_id": A, "recipient": "Person.One@Example.org", "source_id": "snowball:c:003A:1", "subject": "Hi",
             "at": 10.0, "state": "ACCEPTED"},
            {"message_id": B, "recipient": "two@example.org", "source_id": "snowball:c:003B:1", "subject": "Hi",
             "at": 20.0, "state": "ACCEPTED"},
            {"message_id": "<3.c@snowflake.com>", "recipient": "q@example.org", "source_id": "snowball:c:003C:1",
             "subject": "Hi", "at": None, "state": "QUEUED"},  # queued elsewhere: not a sent record here
            {"message_id": "not-an-id", "recipient": "x@example.org", "source_id": "s", "at": 1.0, "state": "ACCEPTED"}]}


def fake_sender(monkeypatch, local_messages, local_events):
    seen = []

    def sender(p, *args):
        if args[0] == "messages":
            return {"messages": local_messages}
        if args[0] == "events":
            return {"events": local_events, "next_after": 0}
        if args[0] == "history-import":
            body = json.loads(open(args[1]).read())
            seen.append(body)
            return {"messages": len(body["messages"]), "events": len(body["events"])}
        raise AssertionError(args)
    monkeypatch.setattr(agent, "sender", sender)
    return seen


@pytest.fixture(autouse=True)
def home(tmp_path, monkeypatch):
    monkeypatch.setenv("SNOWBALL_CAMPAIGNS_HOME", str(tmp_path))


def test_fresh_mac_restores_everything_and_numbers_after_the_app(monkeypatch):
    events = [{"seq": n, "type": "ACCEPTED", "message_id": A, "at": 10.0, "data": {}} for n in range(1, 2500)]
    events.append({"seq": 2600, "type": "REPLY_CANDIDATE", "message_id": B, "at": 30.0,
                   "data": {"incoming_message_id": "<r@example.org>"}})
    app, st = App(events), {"messages": {}}
    seen = fake_sender(monkeypatch, [], [])
    added = agent.restore_history(app, {"state_schema": "DB.S"}, st)
    assert [c[1]["after"] for c in app.calls] == [0, 2000]  # paged through every event
    assert added == {"messages": 2, "events": 2500}
    sent = seen[0]["messages"]
    assert [m["message_id"] for m in sent] == [A, B]  # the malformed row is skipped
    assert sent[0]["recipient"] == "person.one@example.org"
    assert st["seq_base"] == 9000 and st["history_restored"]
    # Once per install.
    assert agent.restore_history(app, {"state_schema": "DB.S"}, st) is None


def test_existing_mac_only_adds_what_it_lacks_and_keeps_its_numbering(monkeypatch):
    app, st = App([{"seq": 1, "type": "ACCEPTED", "message_id": B, "at": 20.0, "data": {}}]), {"messages": {}}
    seen = fake_sender(monkeypatch, [{"message_id": A}], [{"seq": 1}])
    agent.restore_history(app, {"state_schema": "DB.S"}, st)
    assert [m["message_id"] for m in seen[0]["messages"]] == [B]
    assert st["seq_base"] == 0


def test_without_the_app_there_is_nothing_to_restore(monkeypatch):
    fake_sender(monkeypatch, [], [])
    assert agent.restore_history(App([]), {}, {"messages": {}}) is None


def test_restored_rows_are_never_pushed_back_and_new_events_start_after_the_app(monkeypatch):
    def sender(p, *args):
        if args[0] == "messages":
            return {"messages": [{"message_id": A, "state": "ACCEPTED", "reason": "restored: Snowball app"},
                                 {"message_id": B, "state": "ACCEPTED", "reason": None}]}
        after = int(args[2])
        rows = [{"seq": 1, "type": "ACCEPTED", "message_id": A, "at": 1.0, "data": {"restored_from": "Snowball app"}},
                {"seq": 2, "type": "ACCEPTED", "message_id": B, "at": 2.0, "data": {}}]
        page = [r for r in rows if r["seq"] > after]
        return {"events": page, "next_after": page[-1]["seq"] if page else after}
    monkeypatch.setattr(agent, "sender", sender)
    msgs, events = agent.ledger_delta({}, {"messages": {}, "seq_base": 9000})
    assert [m["message_id"] for m in msgs] == [B]
    assert [(e["seq"], e["message_id"]) for e in events] == [(9002, B)]


def test_campaign_rules_come_down_from_the_app():
    from snowball_campaigns.history import load_rules
    rule = {"campaign": "2026-10-acme-day", "prefix": "snowball:abc:", "step": 1}
    agent.merge_import_rules([rule, {"prefix": "", "campaign": "x"}])
    assert load_rules() == [rule]
    agent.merge_import_rules([{**rule, "campaign": "other"}])  # what's already here wins
    assert load_rules() == [rule]


def test_the_apps_daily_limit_is_applied_to_the_email_tool(tmp_path, monkeypatch):
    monkeypatch.setenv("HOME", str(tmp_path))
    cfg = tmp_path / ".config" / "safe-email-send" / "config.json"
    cfg.parent.mkdir(parents=True)
    cfg.write_text(json.dumps({"max_messages_24h": 1000, "max_recipients_24h": 1000, "address": "a@snowflake.com"}))
    calls = []
    monkeypatch.setattr(agent.service, "set_daily_cap", lambda cap: calls.append(cap))
    agent.apply_daily_cap(300)
    assert calls == [300]
    cfg.write_text(json.dumps({"max_messages_24h": 300, "max_recipients_24h": 300}))
    agent.apply_daily_cap(300)
    assert calls == [300]  # already matches: left alone
