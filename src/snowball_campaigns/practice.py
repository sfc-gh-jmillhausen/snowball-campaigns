"""Prepare a fictional one-recipient campaign exercise; never send from this module."""
import json
import secrets

from .config import KitError, data_dir, load_profile, write_private
from .copy_lint import check_message
from .render import render


def build():
    profile = load_profile()
    address = (profile.get("email") or "").strip().lower()
    if not address.endswith("@snowflake.com") or address != profile.get("email"):
        raise KitError("Set your own lowercase @snowflake.com address in the profile first")
    spec = {
        "id": "practice-self-only", "type": "update", "name": "Practice campaign",
        "links": [], "variants": {"default": {
            "subject": "Practice: a Snowflake workshop invitation",
            "paragraphs": [
                "This is a practice email to your own inbox, not a customer campaign.",
                "Imagine inviting your data team to a Snowflake workshop. Would you like a short walkthrough?",
            ],
        }}, "followups": [],
    }
    subject, text, html = render(spec, 1, "default", profile.get("first_name") or profile["name"].split()[0], profile)
    problems = [message for level, message in check_message(subject, text, html) if level == "error"]
    if problems:
        raise KitError("Practice copy failed its checks: " + "; ".join(problems))
    path = data_dir() / "practice-self-only.json"
    batch = {"scope": "individual", "messages": [{
        "to": address, "subject": subject, "text": text, "html": html,
        "source_id": f"practice:self:{secrets.token_hex(8)}",
    }]}
    write_private(path, json.dumps(batch, indent=2))
    return {"batch": str(path), "recipient": address, "messages": 1, "subject": subject,
            "sent": False, "customer_data_used": False}