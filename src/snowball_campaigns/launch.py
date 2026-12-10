"""Keep the sender bridge running in the background (macOS launchd), and report on it."""
import json
import os
import plistlib
import subprocess
import sys
import time
from pathlib import Path

from .config import KitError, data_dir

LABEL = "local.snowball-campaigns.sender"
WORKER = "local.safe-email-send.worker"  # safe-email-send's own launchd job; it does the actual sending


def plist_path():
    return Path.home() / "Library" / "LaunchAgents" / f"{LABEL}.plist"


def worker_path():
    return Path.home() / "Library" / "LaunchAgents" / f"{WORKER}.plist"


def worker_loaded():
    return _launchctl("print", f"gui/{os.getuid()}/{WORKER}").returncode == 0


def log_path():
    return data_dir() / "sender.log"


def _launchctl(*args):
    return subprocess.run(["launchctl", *args], capture_output=True, text=True)


def install():
    """Start at login, restart if it stops. Uses this Python, so the kit's dependencies come along."""
    data_dir().mkdir(parents=True, exist_ok=True)
    doc = {
        "Label": LABEL,
        "ProgramArguments": [sys.executable, "-m", "snowball_campaigns.cli", "sender", "run"],
        "RunAtLoad": True,
        "KeepAlive": True,
        "ThrottleInterval": 30,
        "ProcessType": "Background",
        "StandardOutPath": str(log_path()),
        "StandardErrorPath": str(log_path()),
        "EnvironmentVariables": {"PATH": os.environ.get("PATH", "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin"),
                                 "PYTHONUNBUFFERED": "1"},  # errors reach the log right away
    }
    path = plist_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    domain = f"gui/{os.getuid()}"
    _launchctl("bootout", domain, str(path))
    path.write_bytes(plistlib.dumps(doc))
    res = _launchctl("bootstrap", domain, str(path))
    if res.returncode:
        raise KitError(f"launchctl couldn't start the sender: {res.stderr.strip() or res.returncode}")
    time.sleep(2)
    return {**status(), "installed": str(path)}


def uninstall():
    path = plist_path()
    _launchctl("bootout", f"gui/{os.getuid()}", str(path))
    if path.exists():
        path.unlink()
    return {"uninstalled": True}


def status():
    res = _launchctl("print", f"gui/{os.getuid()}/{LABEL}")
    running = res.returncode == 0 and "state = running" in res.stdout
    tail = []
    if log_path().exists():
        tail = log_path().read_text(errors="replace").splitlines()[-8:]
    state = data_dir() / "sender-bridge.json"
    waiting = json.loads(state.read_text()).get("waiting", []) if state.exists() else []
    return {"installed": plist_path().exists(), "running": running, "tests_waiting": len(waiting),
            "log": str(log_path()), "recent_log": tail}
