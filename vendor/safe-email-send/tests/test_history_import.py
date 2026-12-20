"""history-import: a new Mac learns what this address already sent, without being able to send it."""
import json

import pytest

from safe_email_send import imap_sync
from safe_email_send.cli import main, restore_input
from safe_email_send.config import SafetyError
from safe_email_send.message import prepare_messages

NOW = 1_800_000_000.0
OLD = "<111.222@snowflake.com>"


def history(**extra):
    return {"source": "Snowball app", "messages": [
        {"message_id": OLD, "recipient": "person1@example.org", "source_id": "snowball:camp:003A:1",
         "subject": "Hello", "at": NOW - 3600}],
        "events": [
            {"type": "ACCEPTED", "message_id": OLD, "at": NOW - 3600, "data": {}},
            {"type": "REPLY_CANDIDATE", "message_id": OLD, "at": NOW - 60,
             "data": {"incoming_message_id": "<incoming@example.org>"}},
            {"type": "CLOCK_SKIP", "message_id": None, "at": NOW - 10, "data": {}},
        ], **extra}


def test_restored_mail_is_sent_never_queued_and_idempotent(store):
    added = store.restore(*restore_input(history()))
    assert added == {"messages": 1, "events": 2}  # clock noise isn't restored
    assert store.status()["messages"] == {"ACCEPTED": 1}
    # It counts toward the last 24 hours like any send, so daily caps stay honest.
    assert store.db.execute("SELECT COUNT(*) FROM attempt").fetchone()[0] == 1
    assert store.restore(*restore_input(history())) == {"messages": 0, "events": 0}


def test_followup_to_restored_mail_threads_and_a_seen_reply_isnt_counted_twice(store, config):
    store.restore(*restore_input(history()))
    raw = (f"Message-ID: <incoming@example.org>\r\nFrom: person1@example.org\r\nTo: sender@example.com\r\n"
           f"In-Reply-To: {OLD}\r\n\r\n").encode()
    with store.db:
        imap_sync.observe(store, config, raw, NOW)
    assert store.db.execute("SELECT COUNT(*) FROM event WHERE type='REPLY_CANDIDATE'").fetchone()[0] == 1
    # A new reply to the restored mail is recognized, because the original is now tracked.
    other = raw.replace(b"<incoming@example.org>", b"<later@example.org>")
    with store.db:
        imap_sync.observe(store, config, other, NOW + 5)
    assert store.db.execute("SELECT COUNT(*) FROM event WHERE type='REPLY_CANDIDATE'").fetchone()[0] == 2
    # A follow-up in that thread has an ACCEPTED parent, so it sends instead of being held as untracked.
    payload = prepare_messages(config, {"scope": "individual", "messages": [
        {"to": "person2@example.org", "subject": "Re: Hello", "text": "Following up", "source_id": "f-1",
         "in_reply_to": OLD}]}, NOW)
    batch = store.add(payload)
    store.approve(batch, store.batch(batch)[0]["digest"], config, NOW)
    with store.db:
        store.set("enabled", True)
        store.set("last_sync", NOW)
    item = store.claim(config, NOW + 600, monotonic=700)
    assert item and item["reply"] == OLD


def test_existing_rows_win(store, config):
    payload = prepare_messages(config, {"scope": "individual", "messages": [
        {"to": "person1@example.org", "subject": "Hello", "text": "Hi", "source_id": "snowball:camp:003A:1"}]}, NOW)
    store.add(payload)
    assert store.restore(*restore_input(history()))["messages"] == 0
    assert store.status()["messages"] == {"PENDING_APPROVAL": 1}


@pytest.mark.parametrize("bad", [
    {"messages": [{"message_id": "not-an-id", "recipient": "a@example.org", "source_id": "s", "at": 1}]},
    {"messages": [{"message_id": OLD, "recipient": "Name <a@example.org>", "source_id": "s", "at": 1}]},
    {"messages": [{"message_id": OLD, "recipient": "a@example.org", "source_id": "s", "at": -5}]},
    {"extra": True},
])
def test_rejects_bad_input(bad):
    data = history()
    data.update(bad)
    with pytest.raises(SafetyError):
        restore_input(data)


def test_cli_imports_from_a_file(config, tmp_path, capsys):
    path = tmp_path / "history.json"
    path.write_text(json.dumps(history()))
    from safe_email_send.config import save_config
    save_config(config)
    main(["history-import", str(path)])
    assert json.loads(capsys.readouterr().out) == {"messages": 1, "events": 2}
