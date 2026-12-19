"""Sender errors reach the app in words: the sender's own JSON error, or what an older install printed."""
import pytest

from snowball_campaigns.config import KitError
from snowball_campaigns.history import sender


def fake(tmp_path, stderr):
    cmd = tmp_path / "fake-sender"
    cmd.write_text(f"#!/bin/sh\nprintf '%s\\n' '{stderr}' >&2\nexit 2\n")
    cmd.chmod(0o755)
    return {"sender_cmd": str(cmd)}


def test_json_error_is_passed_on(tmp_path):
    with pytest.raises(KitError, match="sent-examples failed: Gmail login failed"):
        sender(fake(tmp_path, '{"error": "Gmail login failed"}'), "sent-examples", "<id>")


def test_unknown_command_means_an_old_install(tmp_path):
    p = fake(tmp_path, "safe-email-send: error: argument command: invalid choice: 'sent-examples'")
    with pytest.raises(KitError, match="out of date"):
        sender(p, "sent-examples", "<id>")


def test_other_text_is_kept(tmp_path):
    with pytest.raises(KitError, match="Traceback-ish: boom"):
        sender(fake(tmp_path, "Traceback-ish: boom"), "status")
