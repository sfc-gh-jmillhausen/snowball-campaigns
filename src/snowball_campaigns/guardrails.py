"""Who can get this campaign's first email, and why everyone else can't.

Hard blocks, no override flag anywhere in the kit:
  Salesforce opt-outs, deleted records, Snowflake employees, free/disposable addresses,
  people in an active Outreach sequence or bounced there, anyone on your do-not-email
  list, anyone who replied to or bounced one of your emails, and anyone who got a
  first email from you in the last `campaign_gap_days` (default 28).
ZeroBounce runs after this (verify step) so credits are only spent on people still in.
"""
from collections import Counter

from .audience import PLACEHOLDER, company, first_name, looks_like_system, persona, variant_key

DAY = 86400
REPLY_COOLDOWN_DAYS = 60
SEQ_BLOCK = {"active": "In an active Outreach sequence", "pending": "In an active Outreach sequence",
             "bounced": "Bounced in Outreach"}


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
    # Leaders first so the per-account cap keeps the most senior people.
    rows = sorted(rows, key=lambda r: (r.get("ACCOUNT_ID") or "", persona(r)[0] != "leader", r.get("PERSON_ID") or ""))
    for r in rows:
        email = r["EMAIL"]
        tier, side = persona(r)
        person = person_from_row(r)
        reason = _block(r, email, tier, side, a, history, gap, now, spec["id"], seen)
        if reason is None and not person["first"]:
            reason = "No first name for the greeting"
        if reason is None and variants:
            person["variant"] = variant_key(tier, side, variants)
            if person["variant"] is None:
                reason = f"No email variant for {tier}/{side}"
        if reason is None and per_acct[r["ACCOUNT_ID"]] >= per_account:
            reason = f"Account cap ({per_account} per account)"
        if reason:
            excluded.append({**person, "reason": reason})
            continue
        seen.add(email)
        per_acct[r["ACCOUNT_ID"]] += 1
        if r.get("ACCOUNT_SDR_NAME"):
            person["bdr"] = r["ACCOUNT_SDR_NAME"]
            warnings.append(f"{person['account']}: BDR {r['ACCOUNT_SDR_NAME']} is assigned; give them a heads-up")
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
    if history.replied(email, within_days=REPLY_COOLDOWN_DAYS):
        return f"Replied to you in the last {REPLY_COOLDOWN_DAYS} days (follow up by hand)"
    if any(s["campaign"] == campaign_id for s in history.sends(email)):
        return "Already in this campaign"
    last = history.last_first_email(email, exclude_campaign=campaign_id)
    if last is not None and now - last < gap * DAY:
        days = int((now - last) // DAY)
        return f"Got a campaign from you {days} days ago (limit: one per {gap} days)"
    return None


def persona_block(tier, side, a):
    if tier not in (a.get("tiers") or []):
        return f"Not in chosen tiers ({tier})"
    if side not in (a.get("sides") or []):
        return f"Not in chosen sides ({side})"
    return None


def summary(included, excluded):
    reasons = Counter("Emailed by you too recently (campaign gap)" if x["reason"].startswith("Got a campaign")
                      else x["reason"] for x in excluded)
    by_variant = Counter(p.get("variant") for p in included)
    return {"included": len(included), "excluded": len(excluded),
            "excluded_by_reason": dict(reasons.most_common()),
            "by_variant": dict(by_variant.most_common()),
            "accounts": len({p["account_id"] for p in included})}
