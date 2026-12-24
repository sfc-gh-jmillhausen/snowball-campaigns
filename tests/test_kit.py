import json
import re
import subprocess
from pathlib import Path

import pytest

from snowball_campaigns import audience, batch, config, deliverability, guardrails, history, sequence
from snowball_campaigns import spec as specs
from snowball_campaigns.copy_lint import check_message
from snowball_campaigns.render import render

ROOT = Path(__file__).resolve().parents[1]
DAY = 86400
NOW = 1_800_000_000.0  # fixed clock (a Thursday)


@pytest.fixture(autouse=True)
def kit_home(tmp_path, monkeypatch):
    monkeypatch.setenv("SNOWBALL_CAMPAIGNS_HOME", str(tmp_path))
    return tmp_path


@pytest.fixture
def profile():
    p = config.default_profile()
    p.update({"name": "Pat Example", "first_name": "Pat", "email": "pat.example@snowflake.com",
              "book": ["Avery Owner"], "mail_tester_user": "pat", "glockapps_project_id": "proj"})
    p["limits"] = config.limits(p)
    return p


@pytest.fixture
def camp(profile):
    s = specs.new("Winter webinar", "update", profile)
    s["variants"] = {
        "leader_technical": {"subject": "A quick Snowflake update", "paragraphs": ["Short note on a new feature.", "Want a walkthrough?"]},
        "default": {"subject": "A quick Snowflake update", "paragraphs": ["Short note on a new feature."]},
    }
    s["followups"] = [{"after_business_days": 3, "variants": {"default": {"paragraphs": ["Bumping this up."]}}}]
    specs.save(s)
    return s


def row(i, **kw):
    r = {"PERSON_ID": f"003X{i:04d}", "TYPE": "Contact", "FIRST_NAME": f"name{i}", "LAST_NAME": "Doe", "TITLE": "Engineer",
         "SENIORITY": "Individual Contributor", "DEPARTMENT": "Engineer", "IS_BUILDER": True,
         "EMAIL": f"p{i}@example.com", "ACCOUNT_ID": "001A", "ACCOUNT_NAME": "Example Co", "ACCOUNT_OWNER": "Avery Owner",
         "ACCOUNT_CLEAN_TYPE": "Capacity", "ACCOUNT_SDR_NAME": None, "HAS_OPTED_OUT_OF_EMAIL": False,
         "SALES_EMAIL_OPT_OUT": False, "IS_DELETED": False, "IS_SNOWFLAKE_EMPLOYEE": False, "IS_FREE_EMAIL": False,
         "IS_DISPOSABLE_EMAIL": False, "CURRENT_OUTREACH_SEQUENCE_STATUS": None}
    r.update(kw)
    return r


def hist(messages=(), events=(), dne=None):
    return history.History(list(messages), list(events), dne or {}, now=NOW)


def msg(email, source, at, state="ACCEPTED", mid=None):
    return {"recipient": email, "source_id": source, "state": state, "last_attempt_at": at,
            "message_id": mid or f"<{abs(hash((email, source)))}@x>"}


# limits ------------------------------------------------------------------------

def test_limits_can_only_get_stricter(profile):
    profile["limits"].update({"campaign_gap_days": 7, "max_followups": 9, "daily_cap": 5000, "followup_gap_business_days": 1})
    lim = config.limits(profile)
    assert lim == {**lim, "campaign_gap_days": 21, "max_followups": 3, "daily_cap": 1000, "followup_gap_business_days": 3}
    profile["limits"].update({"campaign_gap_days": 35, "daily_cap": 100})
    assert config.limits(profile)["campaign_gap_days"] == 35 and config.limits(profile)["daily_cap"] == 100
    # People per account is yours to set (25 by default); it keeps whatever you choose, even 300.
    profile["limits"]["max_per_account"] = 300
    assert config.limits(profile)["max_per_account"] == 300


def test_spec_rejects_more_than_three_followups_and_short_gaps(profile, camp):
    camp["followups"] = [{"after_business_days": 3, "variants": {"default": {"paragraphs": ["x"]}}}] * 4
    assert any("limit is 3" in p for p in specs.validate(camp, profile))
    camp["followups"] = [{"after_business_days": 1, "variants": {"default": {"paragraphs": ["x"]}}}]
    assert any("at least 3" in p for p in specs.validate(camp, profile))


# guardrails --------------------------------------------------------------------

def test_guardrails_hard_blocks_have_reasons(profile, camp):
    rows = [row(1), row(2, HAS_OPTED_OUT_OF_EMAIL=True), row(3, SALES_EMAIL_OPT_OUT=True), row(4, IS_DELETED=True),
            row(5, IS_FREE_EMAIL=True), row(6, EMAIL="x@snowflake.com"), row(7, CURRENT_OUTREACH_SEQUENCE_STATUS="active"),
            row(8, CURRENT_OUTREACH_SEQUENCE_STATUS="bounced"), row(9, EMAIL="p1@example.com"), row(10, FIRST_NAME=None)]
    inc, exc, _ = guardrails.evaluate(rows, camp, profile, hist(), NOW)
    assert [p["email"] for p in inc] == ["p1@example.com"]
    reasons = {x["email"]: x["reason"] for x in exc}
    assert reasons["p2@example.com"] == "Salesforce email opt-out"
    assert reasons["p3@example.com"] == "Salesforce sales email opt-out"
    assert reasons["p4@example.com"] == "Salesforce record deleted"
    assert reasons["p5@example.com"] == "Personal or disposable address"
    assert reasons["x@snowflake.com"] == "Snowflake employee"
    assert reasons["p7@example.com"] == "In an active Outreach sequence"
    assert reasons["p8@example.com"] == "Bounced in Outreach"
    assert reasons["p10@example.com"] == "No first name for the greeting"
    assert "Duplicate email" in reasons.values()


def test_campaign_gap_28_days_boundary(profile, camp):
    h = hist([msg("p1@example.com", "camp:other-campaign-a:1:003X0001", NOW - 27 * DAY),
              msg("p2@example.com", "snowball:old:003X0002", NOW - 29 * DAY)])
    inc, exc, _ = guardrails.evaluate([row(1), row(2)], camp, profile, h, NOW)
    assert [p["email"] for p in inc] == ["p2@example.com"]
    assert exc[0]["reason"].startswith("Got a campaign from you 27 days ago")


def test_followup_of_another_campaign_does_not_reset_gap(profile, camp):
    h = hist([msg("p1@example.com", "camp:other-campaign-a:1:003X0001", NOW - 40 * DAY),
              msg("p1@example.com", "camp:other-campaign-a:2:003X0001", NOW - 5 * DAY)])
    inc, _, _ = guardrails.evaluate([row(1)], camp, profile, h, NOW)
    assert len(inc) == 1


def test_dne_bounce_and_any_reply_block(profile, camp):
    m2 = msg("p2@example.com", "snowball:old:2", NOW - 90 * DAY, mid="<b@x>")
    m3 = msg("p3@example.com", "snowball:old:3", NOW - 90 * DAY, mid="<c@x>")
    m4 = msg("p4@example.com", "snowball:old:4", NOW - 200 * DAY, mid="<d@x>")
    m5 = msg("p5@example.com", "snowball:old:5", NOW - 200 * DAY, mid="<e@x>")
    ev = [{"type": "BOUNCE_CANDIDATE", "message_id": "<b@x>", "at": NOW - 89 * DAY},
          {"type": "REPLY_CANDIDATE", "message_id": "<c@x>", "at": NOW - 10 * DAY},
          {"type": "REPLY_CANDIDATE", "message_id": "<d@x>", "at": NOW - 150 * DAY},
          {"type": "AUTO_REPLY", "message_id": "<e@x>", "at": NOW - 150 * DAY}]
    h = hist([m2, m3, m4, m5], ev, {"p1@example.com": {"reason": "Replied unsubscribe"}})
    inc, exc, _ = guardrails.evaluate([row(1), row(2), row(3), row(4), row(5)], camp, profile, h, NOW)
    reasons = {x["email"]: x["reason"] for x in exc}
    assert reasons["p1@example.com"].startswith("Do-not-email")
    assert reasons["p2@example.com"] == "Bounced one of your emails"
    # A reply never ages out: they get a personal note, not a bulk campaign.
    assert reasons["p3@example.com"] == guardrails.REPLIED
    assert reasons["p4@example.com"] == guardrails.REPLIED
    assert [p["email"] for p in inc] == ["p5@example.com"]  # an out-of-office isn't a conversation


def test_people_you_are_talking_to_are_left_out(profile, camp):
    warm = [{"email": "P1@example.com", "why": "meeting"}, {"email": "p1@example.com", "why": "champion"},
            {"email": "p2@example.com", "why": "opportunity"}, {"email": "p3@example.com", "why": "virtual"},
            {"email": "p4@example.com", "why": "registered"}]
    h = history.History([], [], {}, now=NOW, warm=warm)
    inc, exc, _ = guardrails.evaluate([row(1), row(2), row(3), row(4)], camp, profile, h, NOW)
    reasons = {x["email"]: x["reason"] for x in exc}
    assert reasons["p1@example.com"] == "You marked them Close / champion (follow up personally)"  # strongest wins
    assert reasons["p2@example.com"] == "Opportunity logged on one of your campaigns (follow up personally)"
    assert reasons["p3@example.com"] == "You marked them Met virtually (follow up personally)"
    assert [p["email"] for p in inc] == ["p4@example.com"]  # registering for an event isn't a conversation


def test_replies_count_only_on_their_own_campaign(profile, camp):
    from snowball_campaigns import board
    other = msg("p1@example.com", "camp:2026-10-other:1:003X0001", NOW - 90 * DAY, mid="<o@x>")
    mine = msg("p1@example.com", f"camp:{camp['id']}:1:003X0001", NOW - 5 * DAY, mid="<m@x>")
    h = hist([other, mine], [{"type": "REPLY_CANDIDATE", "message_id": "<o@x>", "at": NOW - 89 * DAY}])
    assert h.replied("p1@example.com") and not h.replied("p1@example.com", campaign=camp["id"])
    assert h.replied("p1@example.com", campaign="2026-10-other")
    aud = {"included": [{"email": "p1@example.com", "first": "Pat"}]}
    card = board.compute(camp, {}, aud, h.campaign_steps(camp["id"]), h, [], {}, NOW)["cards"][0]
    assert card["stage"] == "emailed" and card["replied"] is False
    h2 = hist([other, mine], [{"type": "REPLY_CANDIDATE", "message_id": "<m@x>", "at": NOW - 4 * DAY}])
    card = board.compute(camp, {}, aud, h2.campaign_steps(camp["id"]), h2, [], {}, NOW)["cards"][0]
    assert card["stage"] == "replied" and card["replied"] is True


def test_followups_hold_for_someone_you_are_meeting(profile, camp):
    sent = msg("p1@example.com", f"camp:{camp['id']}:1:003X0001", NOW - 10 * DAY, mid="<s@x>")
    h = history.History([sent], [], {}, now=NOW, warm=[{"email": "p1@example.com", "why": "meeting"}])
    el, held = sequence.followup_candidates(camp, 2, h, profile, NOW, [{"email": "p1@example.com"}])
    assert not el and held[0]["reason"].startswith("Meeting set on one of your campaigns")


def test_persona_variant_and_account_cap(profile, camp):
    camp["audience"]["max_per_account"] = 2
    rows = [row(1, SENIORITY="VP"), row(2), row(3), row(4, SENIORITY="Director / Head of")]
    inc, exc, _ = guardrails.evaluate(rows, camp, profile, hist(), NOW)
    assert {p["email"] for p in inc} == {"p1@example.com", "p4@example.com"}  # leaders kept first
    assert {p["variant"] for p in inc} == {"leader_technical"}
    assert all(x["reason"].startswith("Over 2 people at this account") for x in exc)


def test_business_side_excluded_unless_chosen(profile, camp):
    r = row(1, IS_BUILDER=False, DEPARTMENT="Finance")
    _, exc, _ = guardrails.evaluate([r], camp, profile, hist(), NOW)
    assert exc[0]["reason"] == "Business role (you picked technical)"
    camp["audience"]["sides"] = ["technical", "business"]
    inc, _, _ = guardrails.evaluate([r], camp, profile, hist(), NOW)
    assert inc[0]["variant"] == "default"


def test_account_version_wins_for_matching_account_only(profile, camp):
    key = "account_001000000000001AAA_ic_technical"
    other_key = "account_001000000000002AAA_ic_technical"
    camp["audience"]["tiers"] = ["ic"]
    camp["variants"][key] = {"subject": "Account-specific", "paragraphs": ["A relevant example."]}
    camp["variants"][other_key] = {"subject": "Other account", "paragraphs": ["A different example."]}
    camp["account_variants"] = {"001000000000001AAA": {"ic_technical": key},
                                "001000000000002AAA": {"ic_technical": other_key}}
    camp["followups"] = []
    camp["audience"]["accounts"] = ["001000000000001AAA", "001000000000002AAA"]
    camp["links"] = [{"label": "Source", "url": "https://docs.snowflake.com/example"}]
    one = row(1, ACCOUNT_ID="001000000000001AAA")
    two = row(2, ACCOUNT_ID="001000000000002AAA")
    from snowball_campaigns import account_evidence
    import json
    from datetime import date
    from snowball_campaigns.config import write_private
    write_private(account_evidence.path(camp["id"]), json.dumps([{"account_id": one["ACCOUNT_ID"],
        "confidence": "verified", "kind": "feature", "as_of": date.today().isoformat(),
        "source_as_of": date.today().isoformat(), "source_snapshots": {},
        "public_source": "https://docs.snowflake.com/example", "fit": "Verified report work",
        "other_source": {"system": "salesforce_use_case", "reference": "sample-use-case-1",
                         "last_modified_at": date.today().isoformat()}, "local_sources": []}]))
    included, excluded, _ = guardrails.evaluate([one, two], camp, profile, hist(), NOW)
    assert {p["email"]: p["variant"] for p in included} == {"p1@example.com": key}
    assert excluded[0]["email"] == "p2@example.com" and "evidence" in excluded[0]["reason"]
    from snowball_campaigns.spec import variant_for
    assert variant_for(camp, two["ACCOUNT_ID"], "ic", "technical") == other_key
    assert not specs.validate(camp, profile)
    assert any("invalid Salesforce account ID" in p for p in specs.validate(
        {**camp, "account_variants": {"Example Co": {"default": key}}}, profile))


def test_account_specific_copy_without_evidence_is_held(profile, camp):
    key = "account_001000000000001AAA_ic_technical"
    camp["variants"][key] = {"subject": "Account-specific", "paragraphs": ["A relevant example."]}
    camp["account_variants"] = {"001000000000001AAA": {"ic_technical": key}}
    camp["followups"] = []
    camp["audience"]["accounts"] = ["001000000000001AAA"]
    included, excluded, _ = guardrails.evaluate([row(1, ACCOUNT_ID="001000000000001AAA")],
                                                camp, profile, hist(), NOW)
    assert not included
    assert excluded[0]["reason"] == "Account-specific email needs verified local evidence"


def test_account_pilot_requires_copy_for_each_selected_role(profile, camp):
    key = "account_001000000000001AAA_ic_technical"
    camp["audience"]["tiers"] = ["ic"]
    camp["variants"][key] = {"subject": "Account-specific", "paragraphs": ["A relevant example."]}
    camp["account_variants"] = {"001000000000001AAA": {"ic_technical": key}}
    camp["followups"] = []
    camp["links"] = [{"label": "Source", "url": "https://docs.snowflake.com/example"}]
    camp["audience"]["accounts"] = ["001000000000001AAA"]
    assert not any("account_variants" in issue for issue in specs.validate(camp, profile))
    camp["audience"]["tiers"] = ["ic", "leader"]
    assert any("lacks account-specific copy for leader_technical" in issue
               for issue in specs.validate(camp, profile))


def test_bdr_is_a_warning_not_a_block(profile, camp):
    inc, _, warn = guardrails.evaluate([row(1, ACCOUNT_SDR_NAME="Sam BDR")], camp, profile, hist(), NOW)
    assert len(inc) == 1 and "Sam BDR" in warn[0]


# audience ----------------------------------------------------------------------

def test_audience_sql_quotes_and_filters(camp):
    camp["audience"].update({"owners": ["O'Brien"], "segments": ["customer", "prospect"], "include_leads": True})
    sql = audience.build_sql(camp, pad=True)
    assert "'O''Brien'" in sql and "'Churned'" in sql and "'Lead'" in sql and "_PAD" in sql


def test_load_rows_tool_format(tmp_path):
    p = tmp_path / "r.json"
    p.write_text(json.dumps({"columns": [{"name": c} for c in ["PERSON_ID", "EMAIL", "ACCOUNT_ID", "IS_BUILDER", "_PAD"]],
                             "rows": [["1", " A@Example.com ", "001", "true", "xxxx"]]}))
    r = audience.load_rows(p)[0]
    assert r["EMAIL"] == "a@example.com" and r["IS_BUILDER"] is True and "_PAD" not in r


def test_first_name_cleanup():
    assert audience.first_name({"FIRST_NAME": "MARY ann"}) == "Mary"
    assert audience.first_name({"FIRST_NAME": "DeShawn"}) == "DeShawn"


def test_company_names_drop_legal_suffixes():
    assert audience.company("Example, Inc.") == "Example"
    assert audience.company("Example Music Group LLC") == "Example Music Group"
    assert audience.company("Example Co., Ltd.") == "Example"
    assert audience.company("Incredible Labs") == "Incredible Labs"


def test_system_and_placeholder_contacts_blocked(profile, camp):
    rows = [row(1, FIRST_NAME="Example", LAST_NAME="Admin"), row(2, FIRST_NAME="Metabase", LAST_NAME="Metabase"),
            row(3, FIRST_NAME="Sigma", LAST_NAME="Rc"), row(4, FIRST_NAME="", LAST_NAME="UNSPECIFIED"), row(5, EMAIL="data@example.com"),
            row(6, EMAIL="info2@example.com"), row(7, FIRST_NAME="Dana", LAST_NAME="Lee"),
            row(8, FIRST_NAME="Martin", LAST_NAME="UNSPECIFIED", ACCOUNT_ID="001B")]  # real lead, placeholder last name
    inc, exc, _ = guardrails.evaluate(rows, camp, profile, hist(), NOW)
    assert [(p["first"], p["last"]) for p in inc] == [("Dana", "Lee"), ("Martin", None)]
    assert {x["reason"] for x in exc} == {"Shared, system or placeholder contact", "No first name for the greeting"}


# render + lint -----------------------------------------------------------------

def test_render_has_greeting_signoff_no_footer_and_thread_subject(profile, camp):
    subject, text, body = render(camp, 1, "default", "Alex", profile)
    assert text.startswith("Hi Alex!") and text.endswith("\n\nPat") and body.endswith("<p>Pat</p></div>")
    assert "unsubscribe" not in text.lower() and config.DEFAULT_ADDRESS not in text
    s2, _, _ = render(camp, 2, "leader_technical", "Alex", profile)
    assert s2 == "Re: A quick Snowflake update"


def test_product_update_source_link_stays_out_of_email(profile, camp):
    camp["links"] = [{"label": "Release notes", "url": "https://docs.snowflake.com/en/release-notes/example"}]
    camp["type"] = "update"
    camp["email_links"] = False
    _, text, body = render(camp, 1, "default", "Alex", profile)
    assert "https://" not in text and "href=" not in body
    camp["variants"]["default"]["paragraphs"].append("See https://docs.snowflake.com/updates")
    assert any("source-only" in issue for issue in specs.validate(camp, profile))
    camp["variants"]["default"]["paragraphs"].pop()
    del camp["email_links"]  # previously approved copy still renders exactly as it did
    _, text, body = render(camp, 1, "default", "Alex", profile)
    assert "Release notes: https://" in text and "href=" in body
    camp["type"] = "event"
    _, text, body = render(camp, 1, "default", "Alex", profile)
    assert "Release notes: https://" in text and "href=" in body


def test_new_product_update_keeps_sources_out_but_event_keeps_registration(profile):
    update = specs.new("Source-only product update", "update", profile)
    assert update["email_links"] is False
    event = specs.new("Event registration", "event", profile)
    assert event["email_links"] is True
    event["email_links"] = False
    assert "Event invitations need their registration link in the email" in specs.validate(event, profile)


def test_event_registration_url_is_rendered_without_duplicate_links(profile, camp):
    event = {**camp, "type": "event", "event": {"url": "https://events.snowflake.com/example"}, "links": [],
             "email_links": True}
    _, text, html = render(event, 1, "default", "Alex", profile)
    assert text.count("https://events.snowflake.com/example") == 1
    assert html.count("href=") == 1
    event["links"] = [{"label": "Register", "url": "https://events.snowflake.com/example"}]
    _, text, html = render(event, 1, "default", "Alex", profile)
    assert text.count("https://events.snowflake.com/example") == 1
    assert html.count("href=") == 1


def test_lint_catches_rules_and_spam():
    def items(subject, text):
        return [m for _, m in check_message(subject, text, "<p>x</p>")]
    assert any("em/en dash" in m for m in items("Hello", "This \u2014 that"))
    assert any("negative framing" in m for m in items("Hello", "This is hard"))
    assert any("watching" in m for m in items("Hello", "We noticed your team"))
    assert any("spam-trigger" in m for m in items("Act now for a free trial", "x"))
    assert any("exclamation" in m for m in items("Big news!", "x"))
    assert not any(level == "error" for level, _ in check_message("Hello", "Hi Alex!\n\nNice.", "<p>Nice</p>"))


def test_lint_link_rules():
    body = "".join(f'<a href="https://example.com/{i}">l</a>' for i in range(4))
    assert any("4 links" in m for _, m in check_message("Hi", "x", body))
    assert any("shorteners" in m for _, m in check_message("Hi", "x", '<a href="https://bit.ly/x">l</a>'))


# deliverability gate -----------------------------------------------------------

def test_gate_requires_all_tests_on_current_copy(profile, camp):
    profile["required_tests"] = ["lint", "mail_tester", "glockapps"]
    assert deliverability.gate(camp, 1, ["default"], profile)  # nothing run
    deliverability.run_lint(camp, 1, "default", profile)
    deliverability.record(camp, 1, "default", profile, "mail_tester", {"score": 7.5})
    assert any("below" in p for p in deliverability.gate(camp, 1, ["default"], profile))
    deliverability.record(camp, 1, "default", profile, "mail_tester", {"score": 9.2})
    assert any("GlockApps" in p for p in deliverability.gate(camp, 1, ["default"], profile))
    deliverability.record(camp, 1, "default", profile, "glockapps", {"inbox_rate": 0.82})
    assert deliverability.gate(camp, 1, ["default"], profile) == []
    camp["variants"]["default"]["paragraphs"] = ["Edited copy."]  # any edit invalidates the tests
    assert any("current copy" in p for p in deliverability.gate(camp, 1, ["default"], profile))


def test_mail_tester_score_parsing():
    assert deliverability.mail_tester_score({"displayedMark": "9.5/10", "mark": -0.5}) == 9.5
    assert deliverability.mail_tester_score({"mark": -2}) == 8.0
    assert deliverability.mail_tester_score({"status": False, "title": "not found"}) is None


def test_glockapps_rates_accept_percent_or_fraction():
    assert deliverability._rate(82) == 0.82 and deliverability._rate(0.82) == 0.82


# follow-ups --------------------------------------------------------------------

def test_business_days_skip_weekends():
    # 2027-01-01 is a Friday; Monday is 1 business day later, Wednesday 3.
    fri = 1798790400.0 + 12 * 3600
    assert sequence.business_days_between(fri, fri + 3 * DAY, "UTC") == 1
    assert sequence.business_days_between(fri, fri + 5 * DAY, "UTC") == 3


def test_followup_rules(profile, camp):
    cid = camp["id"]
    people = [{"email": f"p{i}@example.com", "person_id": f"003X{i:04d}", "first": "A", "variant": "default"} for i in range(1, 6)]
    msgs = [msg(p["email"], f"camp:{cid}:1:{p['person_id']}", NOW - 7 * DAY, mid=f"<m{i}@x>") for i, p in enumerate(people, 1)]
    msgs[4]["last_attempt_at"] = NOW - 1 * DAY  # too recent
    msgs.append(msg("p2@example.com", f"camp:{cid}:2:003X0002", NOW - DAY, mid="<f2@x>"))  # already followed up
    ev = [{"type": "REPLY_CANDIDATE", "message_id": "<m3@x>", "at": NOW - 2 * DAY},
          {"type": "AUTO_REPLY", "message_id": "<m4@x>", "at": NOW - 2 * DAY}]
    h = history.History(msgs, ev, {}, now=NOW)
    eligible, held = sequence.followup_candidates(camp, 2, h, profile, NOW, people)
    assert [p["email"] for p in eligible] == ["p1@example.com"]
    assert eligible[0]["in_reply_to"] == "<m1@x>" and eligible[0]["references"] == "<m1@x>"
    reasons = {x["email"]: x["reason"] for x in held}
    assert reasons["p3@example.com"] == "Replied" and reasons["p4@example.com"].startswith("Auto-reply")
    assert reasons["p5@example.com"].startswith("Only")
    with pytest.raises(config.KitError):
        sequence.followup_candidates(camp, 3, h, profile, NOW, people)  # only one follow-up defined


# batch -------------------------------------------------------------------------

def test_send_batch_matches_sender_schema(profile, camp):
    people = [{"email": "p1@example.com", "person_id": "003X0001", "first": "Ana", "variant": "default",
               "in_reply_to": "<m1@x>", "references": "<m1@x>"}]
    b1 = batch.send_batch(camp, 1, people, profile, NOW)
    assert set(b1) == {"scope", "eligibility", "messages"} and b1["scope"] == "campaign"
    assert set(b1["eligibility"]) == {"source", "checked_at", "valid_until", "allowed_recipients"}
    assert len(b1["eligibility"]["source"]) <= 500
    m = b1["messages"][0]
    assert m["source_id"] == f"camp:{camp['id']}:1:003X0001" and "in_reply_to" not in m
    b2 = batch.send_batch(camp, 2, people, profile, NOW)
    assert b2["messages"][0]["in_reply_to"] == "<m1@x>"
    assert history.parse_source(b2["messages"][0]["source_id"])[1:3] == (camp["id"], 2)


def test_html_passes_vendored_sender_validator(profile, camp):
    import sys
    sys.path.insert(0, str(ROOT / "vendor" / "safe-email-send" / "src"))
    from safe_email_send.message import validate_html
    camp["variants"]["default"]["paragraphs"] = ["See [the docs](https://docs.snowflake.com/x) & more."]
    camp["links"] = [{"label": "Register", "url": "https://www.snowflake.com/event"}]
    _, _, body = render(camp, 1, "default", "Alex", profile, extra_line="glock-id-123")
    validate_html(body)


# privacy -----------------------------------------------------------------------

def test_repo_contains_no_personal_or_customer_data():
    files = subprocess.run(["git", "ls-files", "--cached", "--others", "--exclude-standard"], cwd=ROOT,
                           capture_output=True, text=True).stdout.split()
    banned = re.compile(r"jordan|millhausen|amanda drury|wasiq|floqast|xplor|skechers|simplepractice|logicmonitor|"  # scan-pattern
                        r"[A-Za-z0-9._%+-]+@(?!(\w+\.)?example(\.(com|org|net))?\b|snowflake\.com\b|srv\d+\.mail-tester\.com\b)[A-Za-z0-9-]+\.[A-Za-z]{2,}", re.I)
    hits = []
    for f in files:
        path = ROOT / f
        if path.suffix in {".png", ".lock"} or not path.is_file():
            continue
        for n, line in enumerate(path.read_text(errors="ignore").splitlines(), 1):
            line = line.replace("github.com/sfc-gh-jmillhausen/snowball-campaigns", "")  # the repo's own URL
            line = line.replace("TEMP.JMILLHAUSEN", "")  # the app's own schema
            m = banned.search(line)
            if m and "scan-pattern" not in line:
                hits.append(f"{f}:{n}: {m.group(0)}")
    assert not hits, "\n".join(hits[:20])


def test_mail_tester_free_address_when_no_account(profile):
    profile["mail_tester_user"] = ""
    token, address = deliverability.mail_tester_address(profile)
    assert re.fullmatch(r"test-[a-z0-9]{9}", token) and address == f"{token}@srv1.mail-tester.com"
    seen = []
    def get(url):
        seen.append(url)
        if "?format" in url:
            raise config.KitError("HTTP 404")
        return {"displayedMark": "9.1/10", "title": "ok"}
    assert deliverability.mail_tester_fetch(profile, token, get=get) == (9.1, "ok")
    assert seen == [f"https://www.mail-tester.com/{token}?format=json", f"https://www.mail-tester.com/{token}&format=json"]


def test_init_with_a_connection_links_to_the_app():
    from snowball_campaigns import service
    service.init(name="Pat Example", email="pat.example@snowflake.com", book="Avery Owner", snowflake_connection="snowhouse")
    assert config.load_profile()["state_schema"] == config.APP_STATE_SCHEMA


def test_init_without_a_connection_stays_local():
    from snowball_campaigns import service
    service.init(name="Pat Example", email="pat.example@snowflake.com", book="Avery Owner")
    assert not config.load_profile().get("state_schema")


def test_first_init_writes_a_private_placeholder_signature():
    from snowball_campaigns import service
    out = service.init(name="Pat <Example>", email="pat.example@snowflake.com", book="Avery Owner")
    html_path, text_path = config.config_dir() / "signature.html", config.config_dir() / "signature.txt"
    assert out["sender_env_file"] and html_path.read_text() == "<div>Pat &lt;Example&gt;<br>pat.example@snowflake.com</div>\n"
    assert text_path.read_text() == "Pat <Example>\npat.example@snowflake.com\n"
    assert all(p.stat().st_mode & 0o777 == 0o600 for p in (html_path, text_path))
    # Later runs (a new intro, say) leave the signature and the sender settings alone.
    html_path.write_text("<div>real</div>")
    assert service.init(intro="Short and friendly.")["sender_env_file"] is None
    assert html_path.read_text() == "<div>real</div>"


def test_feature_ideas_come_with_the_app():
    from snowball_campaigns import service
    service.init(name="Pat Example", email="pat.example@snowflake.com", book="Avery Owner")
    assert "features_sql" not in service.ideas_sql()
    service.init(snowflake_connection="snowhouse")
    sql = service.ideas_sql()["features_sql"]
    assert f"{config.APP_STATE_SCHEMA}.SC_FEATURES" in sql and "'Avery Owner'" in sql
