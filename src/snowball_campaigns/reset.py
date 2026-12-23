"""Wipe Snowball from this Mac so setup can be tried again from scratch (an onboarding test).

Without --confirm it only lists what it would remove. It never touches the app's data (campaigns,
history, replies and the do-not-email list live in Snowhouse), Snowflake connections, other
Snowflake tools, or a development copy of the repo: only what setup put on this Mac.
"""
import json
import os
import shutil
import subprocess
from pathlib import Path

from . import launch
from .config import KitError, config_dir, data_dir, load_profile

CONFIRM = "RESET"
SENDER_SERVICE = "safe-email-send"  # safe-email-send's Keychain entry for the Gmail app password
TOOLS = ("snowball-campaigns", "safe-email-send")
# API keys some people keep on their Mac. Setup never adds them (the app holds the team's), so a reset
# keeps them unless asked: losing your own key is not part of trying onboarding again.
KEYS = ("zerobounce-api", "glockapps-api")


def kit_dir():
    return Path.home() / ".snowball-campaigns"


def skills_file():
    return Path.home() / ".snowflake" / "cortex" / "skills.json"


def _address():
    """The Gmail address the app password was saved under (profile first, then the sender's settings)."""
    email = load_profile(required=False).get("email")
    if email:
        return email
    cfg = Path.home() / ".config" / "safe-email-send" / "config.json"
    try:
        return json.loads(cfg.read_text()).get("address")
    except (OSError, ValueError):
        return None


def _keychain_has(service, account=None):
    cmd = ["security", "find-generic-password", "-s", service] + (["-a", account] if account else [])
    return subprocess.run(cmd, capture_output=True).returncode == 0


def _kit_skill_paths():
    try:
        paths = json.loads(skills_file().read_text()).get("paths", [])
    except (OSError, ValueError):
        return []
    kit = str(kit_dir())
    return [p for p in paths if p == kit or p.startswith(kit + os.sep)]


def _uv():
    return shutil.which("uv") or str(Path.home() / ".local" / "bin" / "uv")


def _installed_tools():
    try:
        tools = Path(subprocess.run([_uv(), "tool", "dir"], capture_output=True, text=True, check=True).stdout.strip())
    except (OSError, subprocess.CalledProcessError):
        return []
    return [t for t in TOOLS if (tools / t).exists()]


def _kit_clone_problem():
    """Only a clean, unedited kit clone is removed; anything else is someone's work."""
    kit = kit_dir()
    if not kit.exists():
        return None
    if not (kit / ".git").exists():
        return f"{kit} isn't a Snowball kit download, so it was left alone"
    dirty = subprocess.run(["git", "-C", str(kit), "status", "--porcelain"], capture_output=True, text=True).stdout
    return f"{kit} has edits, so it was left alone" if dirty.strip() else None


def _queued():
    """Approved emails still waiting in this Mac's sender: a wipe means they never go out."""
    try:
        res = subprocess.run(["safe-email-send", "status"], capture_output=True, text=True, timeout=60)
        msgs = json.loads(res.stdout).get("messages", {})
    except (OSError, ValueError, subprocess.TimeoutExpired, AttributeError):
        return 0
    return sum(int(n) for state, n in msgs.items() if state in ("QUEUED", "IN_FLIGHT"))


def plan(keep_install=False, keys=False):
    """Everything a reset would remove, as (kind, what) pairs, plus anything it will leave and why."""
    items, kept = [], []
    if launch.plist_path().exists():
        items.append(("background", "Snowball's background connection to the app"))
    if launch.worker_path().exists():
        items.append(("background", "the email sender's background job"))
    address = _address()
    if address and _keychain_has(SENDER_SERVICE, address):
        items.append(("keychain", f"the Gmail app password saved for {address}"))
    for name in KEYS:
        if _keychain_has(name):
            if keys:
                items.append(("keychain", f"the {name.split('-')[0]} key saved on this Mac"))
            else:
                kept.append(f"the {name.split('-')[0]} key saved on this Mac (setup never adds it; --keys removes it)")
    for d in (config_dir(), data_dir(), Path.home() / ".config" / "safe-email-send",
              Path.home() / ".local" / "share" / "safe-email-send"):
        if d.exists():
            items.append(("folder", str(d)))
    if not keep_install:
        if _kit_skill_paths():
            items.append(("skills", "the Snowball skills registered with Cortex Code"))
        for t in _installed_tools():
            items.append(("tool", t))
        problem = _kit_clone_problem()
        if problem:
            kept.append(problem)
        elif kit_dir().exists():
            items.append(("folder", str(kit_dir())))
    return items, kept


def run(confirm=None, keep_install=False, keys=False, force=False):
    items, kept = plan(keep_install, keys)
    queued = _queued()
    out = {"would_remove" if confirm != CONFIRM else "removed": [w for _, w in items], "left_alone": kept,
           "untouched": "Campaigns, send history and replies in the Snowball app; Snowflake connections; "
                        "the Google app password itself (delete it on Google's App passwords page)."}
    if queued:
        out["warning"] = (f"{queued} approved emails haven't gone out yet. A reset drops them: they never send. "
                          "Wait for them to send, or cancel the batch in the app first.")
    if confirm is None:
        out["next"] = f"snowball-campaigns reset --confirm {CONFIRM}"
        return out
    if confirm != CONFIRM:
        raise KitError(f"Nothing was removed. To wipe Snowball from this Mac, pass --confirm {CONFIRM}.")
    if queued and not force:
        raise KitError(out["warning"] + " Nothing was removed. Add --force to wipe anyway.")
    errors = []
    # Stop what's running first, so nothing writes into folders being removed.
    launch.uninstall()
    if launch.worker_path().exists():
        subprocess.run(["launchctl", "bootout", f"gui/{os.getuid()}", str(launch.worker_path())], capture_output=True)
        launch.worker_path().unlink(missing_ok=True)
    address = _address()
    if address:
        subprocess.run(["security", "delete-generic-password", "-s", SENDER_SERVICE, "-a", address], capture_output=True)
    for name in KEYS if keys else ():
        subprocess.run(["security", "delete-generic-password", "-s", name], capture_output=True)
    if not keep_install and _kit_skill_paths():
        data = json.loads(skills_file().read_text())
        drop = set(_kit_skill_paths())
        data["paths"] = [p for p in data.get("paths", []) if p not in drop]
        skills_file().write_text(json.dumps(data, indent=2))
    for kind, what in items:
        if kind == "folder" and what != str(kit_dir()):
            shutil.rmtree(what, ignore_errors=True)
    if not keep_install:
        # Last: this command runs from the snowball-campaigns tool and the kit clone it was installed from.
        for t in _installed_tools():
            res = subprocess.run([_uv(), "tool", "uninstall", t], capture_output=True, text=True)
            if res.returncode:
                errors.append(f"{t}: {res.stderr.strip()[:200]}")
        if not _kit_clone_problem() and kit_dir().exists():
            shutil.rmtree(kit_dir(), ignore_errors=True)
    out["errors"] = errors
    return out
