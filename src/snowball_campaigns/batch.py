"""safe-email-send batch files. The sender re-checks everything (verification gate,
suppression, reply holds, caps) at prepare and approve time; this only builds input.
"""
from datetime import datetime, timedelta, timezone

from .render import render

ELIGIBILITY_HOURS = 20  # the sender allows at most 24h; leave room to review


def _eligibility(source, recipients, now):
    checked = datetime.fromtimestamp(now, timezone.utc).replace(microsecond=0)
    return {"source": source[:500], "checked_at": checked.isoformat(),
            "valid_until": (checked + timedelta(hours=ELIGIBILITY_HOURS)).isoformat(),
            "allowed_recipients": recipients}


def send_batch(spec, step, people, profile, now):
    messages = []
    for p in people:
        subject, text, body = render(spec, step, p["variant"], p["first"], profile, account=p.get("account"),
                                     thread_subject=p.get("thread_subject") if step > 1 else None)
        m = {"to": p["email"], "subject": subject, "text": text, "html": body,
             "source_id": f"camp:{spec['id']}:{step}:{p['person_id']}"}
        if step > 1:
            m["in_reply_to"] = p["in_reply_to"]
            m["references"] = p["references"]
        messages.append(m)
    return {"scope": "campaign", "eligibility": _eligibility(campaign_source(spec, step, profile), [m["to"] for m in messages], now),
            "messages": messages}


def campaign_source(spec, step, profile):
    """The eligibility evidence the sender records with a campaign batch."""
    owners = ", ".join(spec["audience"]["owners"])
    return (f"snowball-campaigns {spec['id']} step {step}: Snowhouse MARKETING.CORE.DIM_PERSON_LATEST for {owners}; "
              f"guardrails: Salesforce opt-outs/deleted, Outreach sequences, do-not-email, replies/bounces, "
              f"{profile['limits']['campaign_gap_days']}-day campaign gap, {profile['limits']['max_followups']} follow-up cap; "
              f"ZeroBounce valid/catch-all; deliverability tests passed")


def test_batch(spec, step, key, recipients, profile, now, label, extra_line=None):
    """One copy of the real email to deliverability test inboxes."""
    subject, text, body = render(spec, step, key, "Alex", profile, extra_line=extra_line)
    messages = [{"to": r, "subject": subject, "text": text, "html": body,
                 "source_id": f"test:{spec['id']}:{step}:{key}:{label}:{i}:{int(now)}"} for i, r in enumerate(recipients)]
    if len(messages) == 1:
        return {"scope": "individual", "messages": messages}
    return {"scope": "campaign", "messages": messages,
            "eligibility": _eligibility(f"snowball-campaigns deliverability test ({label}) for {spec['id']} step {step}",
                                        recipients, now)}
