"""Per-user profile, paths, limits and Keychain access.

Everything personal lives outside the repo:
  ~/.config/snowball-campaigns/profile.json   who you are, your book, keys' Keychain names, limits
  ~/.local/share/snowball-campaigns/          campaigns, verification cache, do-not-email list
SNOWBALL_CAMPAIGNS_HOME points both at one folder (tests, or a second profile).
"""
import json
import os
import subprocess
from pathlib import Path


class KitError(Exception):
    """A rule or input problem the user must fix. Never bypassed automatically."""


def home():
    base = os.environ.get("SNOWBALL_CAMPAIGNS_HOME")
    if base:
        return Path(base) / "config", Path(base) / "data"
    return Path.home() / ".config" / "snowball-campaigns", Path.home() / ".local" / "share" / "snowball-campaigns"


def config_dir():
    return home()[0]


def data_dir():
    return home()[1]


def profile_path():
    return config_dir() / "profile.json"


# Limits: default, floor/ceiling. Users can make them stricter, never looser.
LIMITS = {
    "campaign_gap_days": (28, 21, None),        # a person gets at most one new campaign per N days
    "max_followups": (3, 0, 3),                 # follow-ups per campaign after the first email
    "followup_gap_business_days": (3, 3, None),  # business days between steps
    "daily_cap": (300, 1, 1000),               # emails per mailbox per rolling 24h
    "max_per_account": (25, 1, 25),             # people per account per campaign (more is looser, so 25 is a ceiling)
}

DEFAULT_TESTS = ["lint"]
MIN_MAIL_TESTER_SCORE = 8.0
MIN_GLOCKAPPS_INBOX_RATE = 0.7

# SEC EDGAR business address (checked 2026-11-12). Commercial email needs a postal address.
DEFAULT_ADDRESS = "Snowflake Inc., 135 Constitution Drive, Menlo Park, CA 94025"


DEFAULT_KEYCHAIN = {"zerobounce": "zerobounce-api", "glockapps": "glockapps-api"}

# Where the Snowball app keeps its shared tables (its SC_STATE_SCHEMA). There is one app, so the kit knows it.
APP_STATE_SCHEMA = "TEMP.JMILLHAUSEN"


def default_profile():
    return {
        "name": "",
        "first_name": "",
        "email": "",
        "role": "SE",
        "intro": "",
        "book": [],
        "timezone": "America/Los_Angeles",
        "footer_address": DEFAULT_ADDRESS,
        "limits": {k: v[0] for k, v in LIMITS.items()},
        "required_tests": list(DEFAULT_TESTS),
        "mail_tester_user": "",
        "mail_tester_domain": "srv1.mail-tester.com",
        "min_mail_tester_score": MIN_MAIL_TESTER_SCORE,
        "glockapps_project_id": "",
        "min_glockapps_inbox_rate": MIN_GLOCKAPPS_INBOX_RATE,
        "keychain": dict(DEFAULT_KEYCHAIN),
        "verification_cache": str(data_dir() / "email-verification-cache.json"),
        "sender_cmd": "safe-email-send",
        "snowflake_connection": "",
    }


def limits(profile):
    """Apply floors and ceilings so a profile can only be stricter than the defaults."""
    out = {}
    for key, (default, floor, ceiling) in LIMITS.items():
        value = int(profile.get("limits", {}).get(key, default))
        if floor is not None:
            value = max(value, floor)
        if ceiling is not None:
            value = min(value, ceiling)
        out[key] = value
    return out


def load_profile(required=True):
    path = profile_path()
    if not path.exists():
        if required:
            raise KitError("No profile yet. Run `snowball-campaigns init` first (see the setup skill).")
        return default_profile()
    profile = default_profile()
    profile.update(json.loads(path.read_text()))
    profile["limits"] = limits(profile)
    if "lint" not in profile["required_tests"]:
        profile["required_tests"] = ["lint", *profile["required_tests"]]
    return profile


def save_profile(profile):
    path = profile_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(profile, indent=1))
    tmp.chmod(0o600)
    tmp.replace(path)


def write_private(path, text):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(text)
    tmp.chmod(0o600)
    tmp.replace(path)


def keychain(service):
    """Read a secret from the macOS Keychain. Never printed or logged."""
    try:
        return subprocess.run(["security", "find-generic-password", "-s", service, "-w"],
                              check=True, capture_output=True, text=True).stdout.strip()
    except (subprocess.CalledProcessError, FileNotFoundError):
        name = next((k for k, v in DEFAULT_KEYCHAIN.items() if v == service), service)
        raise KitError(f'No {name} key saved on this Mac yet. Run `snowball-campaigns keys set {name}`; '
                       "it opens a window to paste it into.") from None


def ask_in_window(prompt, title="Snowball Campaigns"):
    """A native macOS window with a hidden text field. The value comes straight back to this process,
    so a chat assistant running the command never sees it and nobody needs Terminal."""
    import sys

    if sys.platform != "darwin":
        raise KitError("The key window requires macOS")
    quote = lambda t: t.replace("\\", "\\\\").replace('"', '\\"')
    script = (f'display dialog "{quote(prompt)}" default answer "" with hidden answer with title "{quote(title)}" '
              'buttons {"Cancel", "Save"} default button "Save" cancel button "Cancel"\n'
              'text returned of result')
    try:
        res = subprocess.run(["/usr/bin/osascript", "-e", script], capture_output=True, text=True, timeout=600)
    except subprocess.TimeoutExpired:
        raise KitError("The key window timed out; run the command again") from None
    if res.returncode:
        raise KitError("Cancelled; nothing was saved")
    return res.stdout.strip()


def store_keychain(service, value):
    """Save a secret to the login Keychain through the Security framework (never on a command line)."""
    import getpass

    from keyring.backends.macOS import Keyring

    try:
        Keyring().set_password(service, getpass.getuser(), value)
    except Exception:
        raise KitError("Could not save to the macOS Keychain") from None
