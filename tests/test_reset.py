"""reset: lists by default, wipes only on --confirm RESET, and never touches someone's work."""
import json
import subprocess

import pytest

from snowball_campaigns import launch, reset
from snowball_campaigns.config import KitError


@pytest.fixture
def mac(tmp_path, monkeypatch):
    """A fake home with everything setup leaves behind; Keychain, launchctl, git and uv are recorded, not run."""
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.delenv("SNOWBALL_CAMPAIGNS_HOME", raising=False)
    for d in (".config/snowball-campaigns", ".local/share/snowball-campaigns", ".config/safe-email-send",
              ".local/share/safe-email-send", ".snowball-campaigns/.git", "snowball-campaigns/web", "tools/snowball-campaigns",
              "tools/safe-email-send", "Library/LaunchAgents", ".snowflake/cortex"):
        (tmp_path / d).mkdir(parents=True)
    (tmp_path / ".config/snowball-campaigns/profile.json").write_text(json.dumps({"email": "pat@snowflake.com"}))
    launch.plist_path().write_text("plist")
    kit = str(tmp_path / ".snowball-campaigns")
    (tmp_path / ".snowflake/cortex/skills.json").write_text(json.dumps(
        {"paths": [f"{kit}/skills", f"{kit}/vendor/safe-email-send/skills", "/elsewhere/skills"]}))
    calls, state = [], {"dirty": "", "keys": {"zerobounce-api"}, "queued": 0}
    monkeypatch.setattr(launch, "_launchctl", lambda *a: calls.append(("launchctl", *a)) or subprocess.CompletedProcess(a, 0, "", ""))

    def run(cmd, **kw):
        calls.append(tuple(cmd))
        if cmd[0] == "security" and cmd[1] == "find-generic-password":
            return subprocess.CompletedProcess(cmd, 0 if cmd[3] in {"safe-email-send", *state["keys"]} else 44)
        if cmd[0] == "git":
            return subprocess.CompletedProcess(cmd, 0, state["dirty"], "")
        if cmd[:2] == ["safe-email-send", "status"]:
            return subprocess.CompletedProcess(cmd, 0, json.dumps({"messages": {"ACCEPTED": 9, "QUEUED": state["queued"]}}), "")
        if cmd[1:3] == ["tool", "dir"]:
            return subprocess.CompletedProcess(cmd, 0, str(tmp_path / "tools"), "")
        return subprocess.CompletedProcess(cmd, 0, "", "")
    monkeypatch.setattr(reset.subprocess, "run", run)
    monkeypatch.setattr(reset, "_uv", lambda: "uv")
    return tmp_path, calls, state


def test_without_confirm_it_only_lists(mac):
    home, calls, _ = mac
    out = reset.run()
    assert "the Gmail app password saved for pat@snowflake.com" in out["would_remove"]
    assert str(home / ".snowball-campaigns") in out["would_remove"]
    assert any("zerobounce key" in k for k in out["left_alone"])  # your own key stays unless --keys
    assert (home / ".config/snowball-campaigns").exists() and launch.plist_path().exists()
    assert not any(c[:2] == ("security", "delete-generic-password") for c in calls)


def test_a_wrong_confirm_removes_nothing(mac):
    home, _, _ = mac
    with pytest.raises(KitError, match="Nothing was removed"):
        reset.run(confirm="yes")
    assert (home / ".config/snowball-campaigns").exists()


def test_confirm_wipes_this_mac_but_not_the_dev_copy_or_other_skills(mac):
    home, calls, _ = mac
    out = reset.run(confirm="RESET")
    assert out["errors"] == []
    for d in (".config/snowball-campaigns", ".local/share/snowball-campaigns", ".config/safe-email-send",
              ".local/share/safe-email-send", ".snowball-campaigns"):
        assert not (home / d).exists(), d
    assert (home / "snowball-campaigns/web").exists()  # a development copy of the repo is never touched
    assert not launch.plist_path().exists()
    assert ("security", "delete-generic-password", "-s", "safe-email-send", "-a", "pat@snowflake.com") in calls
    assert not any(c[:2] == ("security", "delete-generic-password") and "zerobounce-api" in c for c in calls)
    assert {("uv", "tool", "uninstall", t) for t in reset.TOOLS} <= set(calls)
    assert json.loads((home / ".snowflake/cortex/skills.json").read_text())["paths"] == ["/elsewhere/skills"]


def test_keep_install_and_an_edited_kit_are_left_in_place(mac):
    home, calls, state = mac
    reset.run(confirm="RESET", keep_install=True)
    assert (home / ".snowball-campaigns").exists() and not (home / ".config/snowball-campaigns").exists()
    assert not any(c[:3] == ("uv", "tool", "uninstall") for c in calls)
    state["dirty"] = " M src/x.py\n"
    out = reset.run(confirm="RESET")
    assert (home / ".snowball-campaigns").exists() and any("has edits" in k for k in out["left_alone"])


def test_approved_emails_still_waiting_stop_the_wipe(mac):
    home, _, state = mac
    state["queued"] = 3
    assert "3 approved emails" in reset.run()["warning"]
    with pytest.raises(KitError, match="Nothing was removed"):
        reset.run(confirm="RESET")
    assert (home / ".local/share/safe-email-send").exists()
    reset.run(confirm="RESET", force=True)
    assert not (home / ".local/share/safe-email-send").exists()
