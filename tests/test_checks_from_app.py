"""With the app, every check reads the app's record, not files on this Mac."""
import json

import pytest

from snowball_campaigns import history, verify
from snowball_campaigns.config import KitError
from snowball_campaigns.history import History

NOW = 1_800_000_000.0
DAY = 86400


@pytest.fixture(autouse=True)
def home(tmp_path, monkeypatch):
    monkeypatch.setenv("SNOWBALL_CAMPAIGNS_HOME", str(tmp_path))
    yield
    history.use_app(None)
    verify.use_app(None)


def profile(tmp_path):
    return {"state_schema": "DB.S", "verification_cache": str(tmp_path / "zb.json")}


def app(**over):
    page = {"max_seq": 3, "messages": [
        {"message_id": "<1@x>", "recipient": "recent@example.org", "source_id": "camp:2026-11-acme:1:003A",
         "state": "ACCEPTED", "at": NOW - 10 * DAY},
        {"message_id": "<2@x>", "recipient": "replied@example.org", "source_id": "snowball:old:003B",
         "state": "ACCEPTED", "at": NOW - 40 * DAY}],
        "events": [{"seq": 1, "type": "REPLY_CANDIDATE", "message_id": "<2@x>", "at": NOW - 39 * DAY, "data": {}}],
        "dne": [{"email": "Blocked@Example.org", "reason": "Asked to stop"}],
        "import_rules": [{"prefix": "snowball:old:", "campaign": "2026-10-contoso", "step": 1}],
        "verify": [{"email": "ok@example.org", "status": "valid", "sub_status": "", "checked_at": "2026-12-01 10:00:00.000 +0000"}]}
    page.update(over)
    return lambda after: page if after == 0 else {"events": []}


def test_history_comes_from_the_app_not_the_mac(tmp_path, monkeypatch):
    monkeypatch.setattr(history, "sender", lambda *a: pytest.fail("the Mac's ledger was read"))
    history.use_app(app())
    h = History.load(profile(tmp_path))
    assert h.last_first_email("recent@example.org") == NOW - 10 * DAY  # the 28-day gap sees it
    assert h.replied("replied@example.org")
    assert "blocked@example.org" in h.dne
    assert h.campaign_steps("2026-10-contoso")  # older sends mapped by the app's rules


def test_nothing_is_decided_when_the_app_cant_be_read(tmp_path):
    def down(after):
        raise ConnectionError("Read timed out")
    history.use_app(down)
    with pytest.raises(KitError, match="nothing was prepared"):
        History.load(profile(tmp_path))


def test_address_checks_read_and_write_the_app(tmp_path, monkeypatch):
    monkeypatch.setattr(verify, "api_key", lambda p: "team-key")
    history.use_app(app())
    pushed = []
    verify.use_app(pushed.append)
    p = profile(tmp_path)
    cache = verify.load_cache(p)
    assert cache["ok@example.org"]["status"] == "valid" and verify.fresh(cache["ok@example.org"],
                                                                         now=__import__("datetime").datetime(2026, 12, 5, tzinfo=__import__("datetime").timezone.utc))
    # The Mac keeps a copy for the sender's last check before each send.
    assert "ok@example.org" in json.loads((tmp_path / "zb.json").read_text())
    calls = []
    res = verify.verify(["new@example.org"], p, call=lambda *a, **k: calls.append(a) or {"email_batch": [
        {"address": "new@example.org", "status": "valid"}]})
    assert res["new@example.org"]["status"] == "valid"
    assert pushed and pushed[0][0]["email"] == "new@example.org" and "provider" not in pushed[0][0]
