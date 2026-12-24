"""Who can get this campaign's first email, and why everyone else can't.

Hard blocks, no override flag anywhere in the kit:
  Salesforce opt-outs, deleted records, Snowflake employees, free/disposable addresses,
  people in an active Outreach sequence or bounced there, anyone on your do-not-email
  list, anyone who ever replied to or bounced one of your emails, anyone you're already
  talking to (a meeting or opportunity logged, or a relationship you set: Met virtually,
  Met in person, Close / champion), and anyone who got a first email from you in the last
  `campaign_gap_days` (default 28). A reply never ages out: someone who wrote back gets a
  personal note from you, not a bulk campaign.
ZeroBounce runs after this (verify step) so credits are only spent on people still in.
"""
import re
import hashlib
import json
from collections import Counter

from .audience import PLACEHOLDER, company, first_name, looks_like_system, persona
from .spec import variant_for

DAY = 86400
REPLIED = "Replied to one of your emails (follow up personally)"
SEQ_BLOCK = {"active": "In an active Outreach sequence", "pending": "In an active Outreach sequence",
             "bounced": "Bounced in Outreach"}


def audience_fingerprint(spec):
    """A change to recipients or version routing invalidates a previously selected audience."""
    fields = {key: spec.get(key) for key in ("audience", "account_variants", "variants")}
    return hashlib.sha256(json.dumps(fields, sort_keys=True).encode()).hexdigest()[:16]


def person_from_row(r, email=None):
    tier, side = persona(r)
    last = r.get("LAST_NAME")
    return {"person_id": r["PERSON_ID"], "type": r.get("TYPE"), "email": email or r["EMAIL"], "first": first_name(r),
            "last": None if (last or "").strip().lower() in PLACEHOLDER else last, "title": r.get("TITLE"),
            "account_id": r["ACCOUNT_ID"],
            "account": company(r.get("ACCOUNT_NAME")), "owner": r.get("ACCOUNT_OWNER"),
            "segment": r.get("ACCOUNT_CLEAN_TYPE"), "tier": tier, "side": side}


def evaluate(rows, spec, profile, history, now):
    a = spec["audience"]
    gap = profile["limits"]["campaign_gap_days"]
    per_account = min(int(a.get("max_per_account") or profile["limits"]["max_per_account"]),
                      profile["limits"]["max_per_account"])
    variants = spec.get("variants") or {}
    included, excluded, warnings = [], [], []
    per_acct = Counter()
    seen = set()
    left_out = {x.strip().lower() for x in a.get("exclude_accounts") or [] if x.strip()}
    never = {x.strip().lower() for x in profile.get("never_accounts") or [] if x.strip()}
    # Leaders first so the per-account cap keeps the most senior people.
    rows = sorted(rows, key=lambda r: (r.get("ACCOUNT_ID") or "", persona(r)[0] != "leader", r.get("PERSON_ID") or ""))
    for r in rows:
        email = r["EMAIL"]
        tier, side = persona(r)
        person = person_from_row(r)
        reason = _block(r, email, tier, side, a, history, gap, now, spec["id"], seen)
        acct = {(r.get("ACCOUNT_ID") or "").lower(), (r.get("ACCOUNT_NAME") or "").strip().lower()}
        if acct & never:
            reason = "Account you never email"
        elif acct & left_out:
            reason = "Account you asked to leave out"
        if reason is None and not person["first"]:
            reason = "No first name for the greeting"
        if reason is None and variants:
            person["variant"] = variant_for(spec, r.get("ACCOUNT_ID"), tier, side)
            if person["variant"] is None:
                reason = f"No email variant for {tier}/{side}"
        if reason is None and person.get("variant", "").startswith("account_"):
            from .account_evidence import verified
            if not verified(spec["id"], r["ACCOUNT_ID"], (spec.get("links") or [{}])[0].get("url")):
                reason = "Account-specific email needs verified local evidence"
        if reason is None and per_acct[r["ACCOUNT_ID"]] >= per_account:
            reason = f"Over {per_account} people at this account (most senior kept)"
        if reason:
            excluded.append({**person, "reason": reason})
            continue
        seen.add(email)
        per_acct[r["ACCOUNT_ID"]] += 1
        if r.get("ACCOUNT_SDR_NAME"):
            person["bdr"] = r["ACCOUNT_SDR_NAME"]
            warnings.append(f"{person['account']}: {bdr_name(r['ACCOUNT_SDR_NAME'])} is the BDR there; give them a heads-up")
        included.append(person)
    return included, excluded, sorted(set(warnings))


def _block(r, email, tier, side, a, history, gap, now, campaign_id, seen):
    if not email or "@" not in email:
        return "No usable email"
    if email in seen:
        return "Duplicate email"
    return (salesforce_block(r, email) or history_block(email, history, gap, now, campaign_id)
            or persona_block(tier, side, a))


def salesforce_block(r, email):
    if r["IS_DELETED"]:
        return "Salesforce record deleted"
    if r["HAS_OPTED_OUT_OF_EMAIL"]:
        return "Salesforce email opt-out"
    if r["SALES_EMAIL_OPT_OUT"]:
        return "Salesforce sales email opt-out"
    if r["IS_SNOWFLAKE_EMPLOYEE"] or email.endswith("@snowflake.com"):
        return "Snowflake employee"
    if r["IS_FREE_EMAIL"] or r["IS_DISPOSABLE_EMAIL"]:
        return "Personal or disposable address"
    if looks_like_system(r):
        return "Shared, system or placeholder contact"
    seq = (r.get("CURRENT_OUTREACH_SEQUENCE_STATUS") or "").lower()
    if seq in SEQ_BLOCK:
        return SEQ_BLOCK[seq]
    return None


def history_block(email, history, gap, now, campaign_id):
    """Checks against your own sends. Rerun at batch time since sends happen after the audience load."""
    if email in history.dne:
        return f"Do-not-email: {history.dne[email].get('reason', 'listed')}"
    if history.bounced(email):
        return "Bounced one of your emails"
    if history.replied(email):
        return REPLIED
    warm = history.warm_reason(email)
    if warm:
        return f"{warm} (follow up personally)"
    if any(s["campaign"] == campaign_id for s in history.sends(email)):
        return "Already in this campaign"
    last = history.last_first_email(email, exclude_campaign=campaign_id)
    if last is not None and now - last < gap * DAY:
        days = int((now - last) // DAY)
        return f"Got a campaign from you {days} days ago (limit: one per {gap} days)"
    return None


def persona_block(tier, side, a):
    # Plain words: these reasons are shown to the user as is.
    if tier not in (a.get("tiers") or []):
        return "Not a manager or above (you picked leaders)" if tier == "ic" else "Manager or above (you picked individual contributors)"
    if side not in (a.get("sides") or []):
        return "Business role (you picked technical)" if side == "business" else "Technical role (you picked business)"
    return None


def bdr_name(name):
    """Salesforce user names carry a role suffix ("Jane Doe-BDR", "Sam Lee-MGR"); people don't."""
    return re.sub(r"\s*-\s*(BDR|SDR|MGR|ADR)\s*$", "", str(name or "").strip(), flags=re.I)


def summary(included, excluded):
    reasons = Counter("Emailed by you too recently (campaign gap)" if x["reason"].startswith("Got a campaign")
                      else x["reason"] for x in excluded)
    by_variant = Counter(p.get("variant") for p in included)
    return {"included": len(included), "excluded": len(excluded),
            "excluded_by_reason": dict(reasons.most_common()),
            "by_variant": dict(by_variant.most_common()),
            "by_account": {p["account_id"]: p["account"] for p in included if p.get("account_id")},
            "accounts": len({p["account_id"] for p in included})}
