"""CLI entry point. No hidden network operations in setup/prepare/preview/status."""

import argparse
import getpass
import json
import os
import sys
import time
from pathlib import Path

from . import __version__, imap_sync, transport, worker
from .config import ENV_FIELDS, SafetyError, read_env_file, resolve, safe_text, save_config
from .credentials import get_password, store_password
from .message import prepare_messages
from .queue import Store


def parser():
    root = argparse.ArgumentParser(description="Approval-gated SMTP queue and read-only IMAP observer")
    root.add_argument("--version", action="version", version=__version__)
    commands = root.add_subparsers(dest="command", required=True)
    setup = commands.add_parser("setup", help="Save nonsecret configuration; no network or activation")
    setup.add_argument("--env-file", type=Path)
    commands.add_parser("credential-set", help="User-run hidden prompt; save in macOS Keychain only")
    commands.add_parser("signature-from-sent", help="Read-only: your Gmail signature from recent Sent mail (writes nothing)")
    examples = commands.add_parser("sent-examples", help="Read-only: up to 12 of your sent emails by Message-ID, as plain text")
    examples.add_argument("message_ids", nargs="+")
    doctor = commands.add_parser("doctor", help="Offline validation; --connect explicitly tests SMTP/IMAP login")
    doctor.add_argument("--connect", action="store_true")
    prepare = commands.add_parser("prepare", help="Prepare unsigned JSON batch with configured signature")
    prepare.add_argument("file", type=Path)
    for name in ["preview", "cancel"]:
        commands.add_parser(name).add_argument("batch_id")
    approve = commands.add_parser("approve")
    approve.add_argument("batch_id")
    approve.add_argument("--digest", required=True)
    approve.add_argument("--confirm", required=True, choices=["APPROVE"])
    commands.add_parser("status")
    commands.add_parser("pause")
    resume = commands.add_parser("resume")
    resume.add_argument("--confirm", required=True, choices=["RESUME"])
    suppress = commands.add_parser("suppress")
    suppress.add_argument("address")
    suppress.add_argument("--reason", required=True)
    release = commands.add_parser("release-response-hold", help="After reviewing a reply, allow future mail to that person")
    release.add_argument("address")
    release.add_argument("--confirm", required=True, choices=["RELEASE"])
    reconcile = commands.add_parser("reconcile-sent", help="Mark an UNKNOWN sent only if sync saw its exact Message-ID in Sent")
    reconcile.add_argument("message_id")
    reconcile.add_argument("--confirm", required=True, choices=["RECONCILE"])
    imported = commands.add_parser("suppression-import")
    imported.add_argument("file", type=Path)
    restored = commands.add_parser("history-import", help="Record mail this address already sent elsewhere (never sends)")
    restored.add_argument("file", type=Path)
    commands.add_parser("sync", help="Explicit read-only IMAP synchronization")
    tick = commands.add_parser("tick", help="One bounded worker run; only approved/enabled mail can send")
    tick.add_argument("--service", action="store_true", help=argparse.SUPPRESS)
    send_now = commands.add_parser("send-now", help="Ad hoc: send approved queued mail now, ignoring send hours")
    send_now.add_argument("--confirm", required=True, choices=["SEND"])
    practice_send = commands.add_parser("practice-send", help="Send one approved self-only practice batch while normal sending stays paused")
    practice_send.add_argument("batch_id")
    practice_send.add_argument("--digest", required=True)
    practice_send.add_argument("--confirm", required=True, choices=["SEND"])
    events = commands.add_parser("events")
    events.add_argument("--after", type=int, default=0)
    commands.add_parser("messages", help="List tracked messages (no bodies) for local reporting or integrations")
    for name, confirmation in [("service-install", "INSTALL"), ("service-start", "START"), ("service-stop", "STOP")]:
        command = commands.add_parser(name)
        command.add_argument("--confirm", required=True, choices=[confirmation])
    return root


# Events worth restoring: what was sent and what came back. Clock and lifecycle noise stays behind.
RESTORE_EVENTS = {"ACCEPTED", "SENT_OBSERVED", "RECONCILED_SENT", "BOUNCE_CANDIDATE", "REPLY_CANDIDATE",
                  "REPLY_REVIEW", "AUTO_REPLY"}


def restore_input(data):
    """Validate a history-import file: {"source", "messages": [...], "events": [...]}."""
    from .config import address, digest
    from .message import ID_PATTERN
    if not isinstance(data, dict) or set(data) != {"source", "messages", "events"} \
            or not isinstance(data["messages"], list) or not isinstance(data["events"], list):
        raise SafetyError("History import requires source, messages and events lists")
    source = safe_text(data["source"], "history source", 200)

    def message_id(value):
        if not isinstance(value, str) or not ID_PATTERN.fullmatch(value):
            raise SafetyError("History import needs exact Message-IDs")
        return value

    def when(value):
        if value is None:
            return None
        if not isinstance(value, (int, float)) or value < 0:
            raise SafetyError("History import times must be epoch seconds")
        return float(value)

    messages = [{"message_id": message_id(m.get("message_id")), "recipient": address(m.get("recipient")),
                 "source_id": safe_text(m.get("source_id"), "source id", 500),
                 "subject": safe_text(m.get("subject") or "(no subject)", "subject", 1000), "at": when(m.get("at"))}
                for m in data["messages"] if isinstance(m, dict)]
    events = []
    for e in data["events"]:
        if not isinstance(e, dict) or e.get("type") not in RESTORE_EVENTS:
            continue
        mid = message_id(e["message_id"]) if e.get("message_id") is not None else None
        extra = e.get("data") if isinstance(e.get("data"), dict) else {}
        incoming = extra.get("incoming_message_id")
        # The same keys the sync writes, so a restored reply or Sent copy is never observed twice.
        if isinstance(incoming, str) and ID_PATTERN.fullmatch(incoming):
            key = "imap:" + digest(incoming) + ":" + e["type"]
        elif e["type"] == "SENT_OBSERVED" and mid:
            key = "sent-observed:" + mid
        else:
            key = f"restored:{e['type']}:{mid}:{e.get('at')}"
        events.append({"key": key, "type": e["type"], "message_id": mid, "at": when(e.get("at")) or 0.0,
                       "data": {**extra, "restored_from": source}})
    return source, messages, events


def read_json(path):
    if not path.is_file() or path.stat().st_size > 2_000_000:
        raise SafetyError("Input must be a JSON file <=2 MB")
    def unique_pairs(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise SafetyError("Duplicate JSON key")
            result[key] = value
        return result
    return json.loads(path.read_text(), object_pairs_hook=unique_pairs)


def configure(args):
    if args.env_file:
        values = read_env_file(args.env_file)
    else:
        values = {}
        prompts = {"ADDRESS": "Mailbox email", "DISPLAY_NAME": "Sender display name", "TIMEZONE": "IANA timezone",
                   "SIGNATURE_TEXT_PATH": "Absolute text signature path", "SIGNATURE_HTML_PATH": "Absolute HTML signature path"}
        for field, label in prompts.items():
            values["SAFE_EMAIL_" + field] = input(label + ": ").strip()
    config = resolve(values, saved=False)
    # Identity changes must not leave an old mailbox's service silently enabled.
    try:
        old = resolve(environ={})
    except (SafetyError, FileNotFoundError):
        old = None
    if old:
        previous = Store(old.state_dir())
        try:
            with previous.lock():
                previous.pause("Configuration changed; review then resume")
        finally:
            previous.close()
    save_config(config)
    current = Store(config.state_dir())
    try:
        with current.lock():
            current.pause("Setup complete; disabled until explicit resume")
    finally:
        current.close()
    return {"configured": True, "sending_enabled": False, "credential_stored": False}


def run(args):
    now = time.time()
    if args.command == "setup":
        return configure(args)
    # Background services use only persisted config, never incidental shell overrides.
    config = resolve(environ={} if getattr(args, "service", False) else None)
    if args.command == "credential-set":
        # In a terminal, a hidden prompt; otherwise (e.g. run by Cortex Code) a macOS password window.
        if sys.stdin.isatty():
            password = getpass.getpass("New Gmail app password (hidden): ")
        else:
            from .credentials import ask_in_window
            password = ask_in_window(f"Paste the Gmail app password for {config.address}. "
                                     "It goes straight into your Mac's Keychain; nobody else sees it.")
        store_password(config, password)
        return {"stored": "macOS Keychain", "authenticated": False, "sent": 0}
    if args.command == "signature-from-sent":
        from . import signature
        try:
            return signature.from_sent(config, get_password(config))
        except SafetyError:
            raise
        except Exception:
            raise SafetyError("Couldn't read Sent mail; check the Gmail app password") from None
    if args.command == "sent-examples":
        from . import sent_examples
        try:
            return sent_examples.fetch(config, get_password(config), args.message_ids)
        except SafetyError:
            raise
        except Exception:
            raise SafetyError("Couldn't read Sent mail; check the Gmail app password") from None
    if args.command == "doctor":
        if args.connect:
            password = get_password(config)
            try:
                transport.check_login(config, password)
                imap_sync.check_login(config, password)
            except Exception:
                raise SafetyError("SMTP/IMAP diagnostic failed; verify access policy and credentials") from None
        return {"configuration": "valid", "smtp_imap_login_tested": args.connect, "sent": 0}
    store = Store(config.state_dir())
    try:
        if args.command == "practice-send":
            with store.lock(wait=30):
                row, payload = store.batch(args.batch_id)
                if row["digest"] != args.digest or row["approved_digest"] != args.digest:
                    raise SafetyError("Practice preview and approval must match the exact batch")
                if (payload["scope"] != "individual" or len(payload["messages"]) != 1
                        or payload["messages"][0]["to"] != config.address
                        or not payload["messages"][0]["source_id"].startswith("practice:self:")):
                    raise SafetyError("Practice must target your own address only")
            return worker.tick(store, config, ignore_hours=True, budget=50, lock_wait=30,
                               practice_batch_id=args.batch_id)
        if args.command == "tick":
            return worker.tick(store, config)
        if args.command == "send-now":
            # Spacing, daily caps, approvals and reply holds still apply; only the hours window is skipped.
            return worker.tick(store, config, ignore_hours=True, budget=None, lock_wait=30)
        with store.lock(wait=30):
            if args.command == "prepare":
                payload = prepare_messages(config, read_json(args.file), now)
                batch_id = store.add(payload)
                return {"batch_id": batch_id, "digest": store.batch(batch_id)[0]["digest"], "state": "PENDING_APPROVAL"}
            if args.command == "preview":
                row, payload = store.batch(args.batch_id)
                return {"batch_id": args.batch_id, "digest": row["digest"], "scope": payload["scope"],
                        "expires_at": payload["expires_at"], "eligibility": payload["eligibility"],
                        "config_matches": payload["config_hash"] == config.fingerprint(),
                        "policy": {"interval_seconds": [config.min_interval_seconds, max(config.min_interval_seconds, config.max_interval_seconds)], "max_24h": min(config.max_messages_24h, config.max_recipients_24h),
                                   "timezone": config.timezone,
                                   "hours": f"{'Mon-Fri' if config.weekdays_only else 'Every day'} "
                                            f"{config.send_start_hour:02d}:00-{config.send_end_hour:02d}:00"},
                        "messages": [{key: value for key, value in item.items() if key != "mime"} for item in payload["messages"]]}
            if args.command == "approve":
                store.approve(args.batch_id, args.digest, config, now)
                return {"approved": args.batch_id, "sending_enabled": store.get("enabled", False)}
            if args.command == "pause":
                store.pause("User paused sending")
            elif args.command == "resume":
                store.recover(now)
                if store.db.execute("SELECT 1 FROM message WHERE state='UNKNOWN'").fetchone():
                    raise SafetyError("UNKNOWN submissions block resume; reconcile before any further sending")
                get_password(config)
                with store.db:
                    store.set("enabled", True)
                    store.set("pause_reason", None)
                    store.set("clock", [now, time.monotonic()])
            elif args.command == "cancel":
                store.cancel(args.batch_id)
            elif args.command == "suppress":
                store.suppress(args.address, safe_text(args.reason, "suppression reason", 500))
            elif args.command == "release-response-hold":
                from .config import address
                with store.db:
                    store.db.execute("DELETE FROM response_hold WHERE recipient=?", (address(args.address),))
                # Previously held messages stay HELD; prepare and approve fresh content after reading the reply.
                return {"released": address(args.address), "held_messages_requeued": 0}
            elif args.command == "reconcile-sent":
                store.reconcile_sent(args.message_id, now)
                return {"reconciled": args.message_id, "state": "ACCEPTED", "resent": False}
            elif args.command == "suppression-import":
                data = read_json(args.file)
                if not isinstance(data, dict) or set(data) != {"source", "recipients"} or not isinstance(data["recipients"], list):
                    raise SafetyError("Suppression import requires source and recipients list")
                from .config import address
                reason = safe_text(data["source"], "suppression source", 500)
                recipients = [address(value) for value in data["recipients"]]
                for recipient in recipients:
                    store.suppress(recipient, reason)
            elif args.command == "history-import":
                return store.restore(*restore_input(read_json(args.file)))
            elif args.command == "sync":
                return imap_sync.sync(store, config, get_password(config), now)
            elif args.command == "messages":
                subjects = {}
                for batch_row in store.db.execute("SELECT id FROM batch").fetchall():
                    for item in store.batch(batch_row[0])[1]["messages"]:
                        subjects[item["message_id"]] = item["subject"]
                rows = store.db.execute(
                    "SELECT m.id, m.batch_id, m.source_id, m.recipient, m.state, m.attempts, m.reason, "
                    "(SELECT MAX(at) FROM attempt a WHERE a.message_id = m.id) AS last_attempt_at "
                    "FROM message m ORDER BY m.rowid").fetchall()
                return {"messages": [{**dict(row), "message_id": row["id"], "subject": subjects.get(row["id"])} for row in rows]}
            elif args.command == "events":
                rows = store.db.execute("SELECT * FROM event WHERE seq>? ORDER BY seq LIMIT 200", (args.after,)).fetchall()
                return {"events": [{**dict(row), "data": json.loads(row["data"])} for row in rows],
                        "next_after": rows[-1]["seq"] if rows else args.after}
            elif args.command == "service-install":
                store.pause("Service installed disabled; explicit resume required")
                return worker.install_service(config)
            elif args.command in {"service-start", "service-stop"}:
                if args.command == "service-stop":
                    store.pause("Service stopped")
                return worker.service_action(args.command.split("-")[1])
            return store.status()
    finally:
        store.close()


def main(argv=None):
    # Includes SQLite journals and any runtime artifacts created by dependencies.
    os.umask(0o077)
    args = parser().parse_args(argv)
    try:
        print(json.dumps(run(args), indent=2, ensure_ascii=True))
    except SafetyError as error:
        print(json.dumps({"error": str(error)}), file=sys.stderr)
        raise SystemExit(2)
    except Exception:
        # Raw server, file and Keychain exceptions may contain confidential values.
        print(json.dumps({"error": "Operation failed; inspect configuration/input locally. No automatic retry."}), file=sys.stderr)
        raise SystemExit(2)
