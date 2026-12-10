import pytest

from safe_email_send import worker
from safe_email_send.config import SafetyError
from safe_email_send.message import prepare_messages
from safe_email_send.transport import Outcome

NOW = 1_800_000_000


def add_batch(store, config, recipient, source, now=NOW):
    data = prepare_messages(config, {"scope": "individual", "messages": [{
        "to": recipient, "subject": "Example workshop", "text": "A practice note.", "source_id": source,
    }]}, now)
    batch_id = store.add(data)
    store.approve(batch_id, store.batch(batch_id)[0]["digest"], config, now)
    return batch_id


def test_paused_practice_sends_only_to_self_and_leaves_other_mail_queued(store, config, monkeypatch):
    other_id = add_batch(store, config, "person@example.org", "camp:real:1:p")
    self_id = add_batch(store, config, config.address, "practice:self:example")
    seen = []

    class Session:
        def __init__(self, *_):
            pass

        def send(self, item):
            seen.append(item["to"])
            return Outcome("ACCEPTED", "accepted")

        def close(self):
            pass

    monkeypatch.setattr(worker, "get_password", lambda _: "secret")
    monkeypatch.setattr(worker.imap_sync, "sync", lambda *_: {"complete": True})
    monkeypatch.setattr(worker.transport, "Session", Session)
    result = worker.tick(store, config, now=NOW + 1, ignore_hours=True, practice_batch_id=self_id)
    assert result["sent_this_run"] == 1 and seen == [config.address]
    assert store.db.execute("SELECT state FROM message WHERE batch_id=?", (other_id,)).fetchone()[0] == "QUEUED"
    assert store.get("enabled", False) is False


def test_practice_refuses_normal_worker_enabled(store, config):
    self_id = add_batch(store, config, config.address, "practice:self:example")
    with store.db:
        store.set("enabled", True)
    with pytest.raises(SafetyError, match="Pause normal sending"):
        worker.tick(store, config, now=NOW + 1, ignore_hours=True, practice_batch_id=self_id)


def test_practice_rejects_batch_to_another_recipient(store, config):
    other_id = add_batch(store, config, "person@example.org", "practice:self:example")
    with pytest.raises(SafetyError, match="self-addressed"):
        worker.tick(store, config, now=NOW + 1, ignore_hours=True, practice_batch_id=other_id)