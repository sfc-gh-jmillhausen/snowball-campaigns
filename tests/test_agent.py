"""Sender bridge: what gets approved, and that display-only fields never reach the sender."""
from snowball_campaigns import agent, audience


def test_digest_ignores_display_fields_and_key_order():
    m = {"to": "a@example.com", "subject": "Hi", "text": "t", "html": "<p>t</p>", "source_id": "camp:x:1:p"}
    shown = {**m, "name": "Alex", "account": "Example Co", "variant": "default"}
    assert agent.digest([m]) == agent.digest([shown]) == agent.digest([dict(reversed(list(m.items())))])
    assert agent.digest([{**m, "subject": "Hi!"}]) != agent.digest([m])


def test_normalize_rows_matches_file_loading():
    rows = audience.normalize_rows([{"person_id": "003x", "email": " A@Example.COM ", "account_id": "001x",
                                     "is_deleted": "false", "has_opted_out_of_email": 1, "_pad": "x"}])
    assert rows == [{"PERSON_ID": "003x", "EMAIL": "a@example.com", "ACCOUNT_ID": "001x", "IS_DELETED": False,
                     "HAS_OPTED_OUT_OF_EMAIL": True, "IS_BUILDER": False, "SALES_EMAIL_OPT_OUT": False,
                     "IS_SNOWFLAKE_EMPLOYEE": False, "IS_FREE_EMAIL": False, "IS_DISPOSABLE_EMAIL": False}]


def test_state_schema_is_required(monkeypatch):
    import pytest
    from snowball_campaigns.config import KitError

    class Fake:
        @staticmethod
        def connect(**_):
            raise AssertionError("should not connect without a schema")

    import sys
    import types
    mod = types.ModuleType("snowflake.connector")
    mod.connect = Fake.connect
    monkeypatch.setitem(sys.modules, "snowflake", types.ModuleType("snowflake"))
    monkeypatch.setitem(sys.modules, "snowflake.connector", mod)
    with pytest.raises(KitError, match="state_schema"):
        agent.Snowhouse({"state_schema": "not a schema; drop"})


def _fake_sender(monkeypatch, status, *, installed=True, loaded=True):
    calls = []

    def fake(_p, *args):
        calls.append(args)
        if args[0] == "status":
            return dict(status)
        if args[0] == "resume":
            status.update(enabled=True, pause_reason=None)
        if args[0] == "pause":
            status.update(enabled=False, pause_reason="User paused sending")
        return {}

    monkeypatch.setattr(agent, "sender", fake)
    monkeypatch.setattr(agent.launch, "worker_path", lambda: type("P", (), {"exists": lambda self: installed})())
    monkeypatch.setattr(agent.launch, "worker_loaded", lambda: loaded)
    return calls


def test_approval_turns_sending_on_and_starts_the_worker(monkeypatch):
    calls = _fake_sender(monkeypatch, {"enabled": False, "pause_reason": "Setup complete; disabled until explicit resume"},
                         installed=False, loaded=False)
    agent.start_sending({})
    names = [c[0] for c in calls]
    assert names == ["status", "service-install", "service-start", "resume"]


def test_safety_stops_are_never_cleared(monkeypatch):
    import pytest
    from snowball_campaigns.config import KitError
    calls = _fake_sender(monkeypatch, {"enabled": False, "pause_reason": "Interrupted submission requires reconciliation"})
    with pytest.raises(KitError, match="stopped for safety"):
        agent.start_sending({})
    assert [c[0] for c in calls] == ["status"]
    assert agent.stop_reason({"enabled": False, "pause_reason": "User paused sending"}) is None


def test_sending_turns_off_when_nothing_is_queued(monkeypatch):
    calls = _fake_sender(monkeypatch, {"enabled": True, "messages": {"ACCEPTED": 4}})
    agent.settle({})
    assert ("pause",) in calls
    calls = _fake_sender(monkeypatch, {"enabled": True, "messages": {"QUEUED": 2}})
    agent.settle({})
    assert ("pause",) not in calls
