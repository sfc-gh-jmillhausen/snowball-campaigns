"""One bounded worker tick; service launch is a separate explicit action."""

import json
import os
import plistlib
import random
import subprocess
import sys
import time
from pathlib import Path

from . import imap_sync, transport
from .config import SafetyError, config_path, private_dir, write_private
from .credentials import get_password

LABEL = "local.safe-email-send.worker"


def tick(store, config, now=None, *, ignore_hours=False, budget=50, lock_wait=0, practice_batch_id=None):
    """Send approved mail one message at a time, spaced by the configured interval.

    `now` (tests) sends at most one message. `budget` bounds a scheduled tick in
    seconds; None drains until the queue, daily cap or a stop condition is reached.
    The lock is held per message so cancel can act between sends.
    """
    supplied = now is not None
    started = time.monotonic()
    password = session = None
    sent = 0
    result = None
    try:
        while True:
            with store.lock(wait=lock_wait):
                current = now if supplied else time.time()
                store.recover(current)
                if store.get("stop_reason"):
                    result = {"state": "STOPPED", "reason": store.get("stop_reason"), "network": sent > 0}
                    break
                if practice_batch_id:
                    # Only this one batch; never drains other approvals.
                    row, payload = store.batch(practice_batch_id)
                    messages = payload["messages"]
                    if (row["approved_at"] is None or payload["scope"] != "individual" or len(messages) != 1
                            or messages[0]["to"] != config.address
                            or not messages[0]["source_id"].startswith("practice:self:")):
                        raise SafetyError("Only an approved self-addressed practice batch may be sent")
                elif not store.db.execute("SELECT 1 FROM message WHERE state='QUEUED' LIMIT 1").fetchone():
                    # Nothing approved is waiting: no password, no Gmail.
                    result = {"state": "IDLE", "network": sent > 0}
                    break
                if password is None:
                    try:
                        password = get_password(config)
                    except SafetyError:
                        store.stop("Credential unavailable; review required")
                        raise
                # Sync first: if it fails or is catching up, send nothing more this run.
                if current - store.get("last_sync", 0) >= 300:
                    sync_ok = False
                    for attempt in range(3):
                        try:
                            progress = imap_sync.sync(store, config, password, current)
                            sync_ok = True
                            break
                        except SafetyError:
                            if attempt < 2:
                                time.sleep(5 * (attempt + 1))
                            else:
                                store.stop("IMAP failed after 3 attempts; sending stopped pending review")
                                raise
                    assert sync_ok
                    if not progress["complete"]:
                        result = {"state": "SYNC_CATCHUP", **progress}
                        break
                    current = now if supplied else time.time()
                item = store.claim(config, current, monotonic=time.monotonic(), ignore_hours=ignore_hours,
                                   practice_batch_id=practice_batch_id)
                if item is None:
                    result = {"state": "IDLE", **store.status()}
                    break
                session = session or transport.Session(config, password)
                outcome = session.send(item)
                store.finish(item, outcome, now if supplied else time.time())
                if outcome.state == "ACCEPTED":
                    sent += 1
                if outcome.state != "ACCEPTED" or supplied or practice_batch_id:
                    result = {"state": outcome.state, "message_id": item["message_id"], "reason": outcome.reason}
                    break
            wait = gap(config) + 0.05
            if budget is not None and time.monotonic() - started + wait > budget:
                result = {"state": "BUDGET_REACHED"}
                break
            time.sleep(wait)
    finally:
        if session is not None:
            session.close()
    return {**result, "sent_this_run": sent}


def gap(config):
    """Seconds to wait before the next send: random between the configured min and max."""
    return random.uniform(config.min_interval_seconds, max(config.min_interval_seconds, config.max_interval_seconds))


def service_path():
    return Path.home() / "Library" / "LaunchAgents" / f"{LABEL}.plist"


def install_service(config):
    if sys.platform != "darwin" or config.credential_backend != "keychain":
        raise SafetyError("Built-in service installation requires macOS and Keychain")
    # Resolve the actual interpreter, not a shell, project cwd or user's aliases.
    program = str(Path(sys.executable).absolute())
    if not Path(program).is_file():
        raise SafetyError("Python interpreter unavailable")
    path = service_path()
    if path.exists():
        raise SafetyError("Service definition already exists; stop/remove it explicitly before replacing")
    document = {"Label": LABEL, "ProgramArguments": [program, "-m", "safe_email_send", "tick", "--service"],
                "StartInterval": 60, "RunAtLoad": False, "ProcessType": "Background"}
    private_dir(path.parent)
    write_private(path, plistlib.dumps(document).decode())
    return {"installed": str(path), "loaded": False,
            "note": "Definition only. Once started it sends approved mail within send hours."}


def service_action(action):
    if sys.platform != "darwin":
        raise SafetyError("LaunchAgent controls require macOS")
    path = service_path()
    if not path.exists():
        raise SafetyError("Service definition not installed")
    command = ["/bin/launchctl", "bootstrap" if action == "start" else "bootout",
               f"gui/{os.getuid()}", str(path)]
    result = subprocess.run(command, capture_output=True, timeout=15, check=False)
    if result.returncode:
        raise SafetyError("launchctl failed; inspect service registration locally")
    return {"service": action, "note": "Only approved mail sends"}
