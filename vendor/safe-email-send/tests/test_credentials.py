import json
import sys
from types import SimpleNamespace

import pytest

from safe_email_send import credentials
from safe_email_send.cli import main
from safe_email_send.config import SafetyError, save_config


def fake_osascript(monkeypatch, returncode=0, stdout="abcd efgh ijkl mnop\n"):
    calls = []

    def run(cmd, **kwargs):
        calls.append(cmd)
        return SimpleNamespace(returncode=returncode, stdout=stdout, stderr="")

    monkeypatch.setattr(sys, "platform", "darwin")
    monkeypatch.setattr("subprocess.run", run)
    return calls


def test_window_is_hidden_and_escapes_text(monkeypatch):
    calls = fake_osascript(monkeypatch)
    assert credentials.ask_in_window('Say "hi"') == "abcd efgh ijkl mnop"
    script = calls[0][-1]
    assert calls[0][0] == "/usr/bin/osascript" and "with hidden answer" in script
    assert 'Say \\"hi\\"' in script


def test_cancelled_window_saves_nothing(monkeypatch):
    fake_osascript(monkeypatch, returncode=1, stdout="")
    with pytest.raises(SafetyError, match="Cancelled"):
        credentials.ask_in_window("x")


def test_credential_set_without_a_terminal_uses_the_window(config, monkeypatch, capsys):
    save_config(config)
    saved = {}
    monkeypatch.setattr(sys.stdin, "isatty", lambda: False, raising=False)
    monkeypatch.setattr(credentials, "ask_in_window", lambda prompt: "abcd efgh ijkl mnop")
    monkeypatch.setattr("safe_email_send.cli.store_password",
                        lambda cfg, value: saved.update(value=credentials.validate_password(value)))
    main(["credential-set"])
    out = capsys.readouterr().out
    assert saved["value"] == "abcdefghijklmnop" and "abcd" not in out
    assert json.loads(out)["stored"] == "macOS Keychain"
