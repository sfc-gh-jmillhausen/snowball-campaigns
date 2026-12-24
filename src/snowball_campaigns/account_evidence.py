"""Private, reviewable account research used to justify a campaign variant.

Never store raw telemetry, transcripts or customer notes in the shared campaign spec.
Evidence is a local decision record, not recipient-facing email copy.
"""
import json
from datetime import date
import re
from pathlib import Path

from .account_context import ACCOUNT_ID, candidates
from .config import KitError, data_dir, write_private

KINDS = {"feature", "event"}
LEVELS = {"verified", "candidate", "insufficient"}


def path(campaign_id):
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{2,60}", campaign_id or ""):
        raise KitError("Invalid campaign ID")
    return data_dir() / "campaigns" / campaign_id / "account-evidence.json"


def validate(record):
    account_id = record.get("account_id", "")
    if not isinstance(account_id, str) or not ACCOUNT_ID.fullmatch(account_id):
        raise KitError("Evidence needs an exact Salesforce account ID")
    if record.get("kind") not in KINDS or record.get("confidence") not in LEVELS:
        raise KitError("Evidence needs a campaign kind and confidence")
    if not isinstance(record.get("public_source"), str) or not record["public_source"].startswith("https://"):
        raise KitError("Evidence needs a verified public feature or event URL")
    if not isinstance(record.get("fit"), str) or not record["fit"].strip():
        raise KitError("Evidence needs a concrete reason this fits the account")
    if record["confidence"] == "verified":
        try:
            age = (date.today() - date.fromisoformat(record["as_of"])).days
        except (KeyError, TypeError, ValueError):
            raise KitError("Verified account evidence needs an as_of date") from None
        if age < 0 or age > 90:
            raise KitError("Account evidence is stale; refresh it before personalizing")
        if not isinstance(record.get("source_as_of"), str):
            raise KitError("Verified account evidence needs a dated account-specific source")
        try:
            source_age = (date.today() - date.fromisoformat(record["source_as_of"])).days
        except (TypeError, ValueError):
            raise KitError("Verified account evidence needs a dated account-specific source") from None
        if source_age < 0 or source_age > 90:
            raise KitError("Account-specific source is stale; confirm current work before personalizing")
        if not record.get("local_sources") and not (
                isinstance(record.get("other_source"), dict)
                and record["other_source"].get("system") == "salesforce_use_case"
                and isinstance(record["other_source"].get("reference"), str)
                and record["other_source"]["reference"].strip()
                and record["other_source"].get("last_modified_at") == record["source_as_of"]):
            raise KitError("Verified fit needs a dated, attributable account-specific source")
    indexed = {item["path"]: item for item in candidates(account_id)["files"]}
    sources = record.get("local_sources", [])
    if not isinstance(sources, list) or any(source not in indexed for source in sources):
        raise KitError("Local evidence must point to indexed files for this account")
    snapshots = record.get("source_snapshots", {})
    if not isinstance(snapshots, dict) or set(snapshots) != set(sources):
        raise KitError("Evidence needs a snapshot of each local source")
    for file in sources:
        info = indexed[file]
        if snapshots[file] != {"mtime_ns": info["mtime_ns"], "size": info["size"]}:
            raise KitError("A local source changed; review it again before personalizing")
    return record


def save(campaign_id, records):
    """Local only. Call after reviewing specific indexed files; never push this to Snowflake."""
    if not isinstance(records, list) or len({r.get("account_id") for r in records}) != len(records):
        raise KitError("One evidence record per account")
    for record in records:
        validate(record)
    target = path(campaign_id)
    write_private(target, json.dumps(records, indent=2))
    return {"accounts": len(records), "file": str(target)}


def load(campaign_id):
    target = path(campaign_id)
    return json.loads(target.read_text()) if target.exists() else []


def verified(campaign_id, account_id, source_url=None):
    """Fail closed when the private proof, account-work date, or source file expired."""
    try:
        record = next((item for item in load(campaign_id) if item.get("account_id") == account_id), None)
    except (OSError, ValueError, TypeError):
        return False
    if not record or record.get("confidence") != "verified":
        return False
    if source_url and record.get("public_source") != source_url:
        return False
    try:
        validate(record)
    except (KitError, OSError, ValueError, TypeError):
        return False
    return True