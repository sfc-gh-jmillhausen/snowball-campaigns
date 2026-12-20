"""Campaign file rules a new user hit in onboarding tests: leaving accounts out, typos in field names,
per-type follow-up caps, event details, and reasons shown in plain words."""
import json

import pytest

from snowball_campaigns import audience, guardrails, history
from snowball_campaigns import spec as specs

NOW = 1_800_000_000.0


@pytest.fixture(autouse=True)
def home(tmp_path, monkeypatch):
    monkeypatch.setenv("SNOWBALL_CAMPAIGNS_HOME", str(tmp_path))


@pytest.fixture
def profile():
    return {"name": "Avery Owner", "email": "avery.owner@snowflake.com", "book": ["Avery Owner"],
            "limits": {"campaign_gap_days": 28, "max_followups": 3, "followup_gap_business_days": 3,
                       "daily_cap": 300, "max_per_account": 25}}


def camp(profile, kind="update"):
    s = specs.new("Winter note", kind, profile)
    s["variants"] = {"default": {"subject": "A quick Snowflake update", "paragraphs": ["Short note."]}}
    s["links"] = [{"label": "Docs", "url": "https://docs.snowflake.com/en/"}]
    return s


def row(i, account_id="001A", account="Acme", **kw):
    r = {"PERSON_ID": f"003X{i:04d}", "TYPE": "Contact", "FIRST_NAME": f"name{i}", "LAST_NAME": "Doe",
         "TITLE": "Engineer", "SENIORITY": "Individual Contributor", "DEPARTMENT": "Engineer", "IS_BUILDER": True,
         "EMAIL": f"p{i}@example.com", "ACCOUNT_ID": account_id, "ACCOUNT_NAME": account,
         "ACCOUNT_OWNER": "Avery Owner", "ACCOUNT_CLEAN_TYPE": "Capacity", "ACCOUNT_SDR_NAME": None,
         "HAS_OPTED_OUT_OF_EMAIL": False, "SALES_EMAIL_OPT_OUT": False, "IS_DELETED": False,
         "IS_SNOWFLAKE_EMPLOYEE": False, "IS_FREE_EMAIL": False, "IS_DISPOSABLE_EMAIL": False,
         "CURRENT_OUTREACH_SEQUENCE_STATUS": None}
    r.update(kw)
    return r


def hist():
    return history.History([], [], {}, now=NOW)


def test_exclude_accounts_by_id_or_name_in_sql_and_guardrails(profile):
    s = camp(profile)
    s["audience"]["exclude_accounts"] = ["001B", "Contoso Ltd"]
    # Not filtered in the query, so the left-out people are reported with a reason.
    assert "001B" not in audience.build_sql(s)
    rows = [row(1), row(2, "001B", "Northwind"), row(3, "001C", "Contoso Ltd")]
    inc, exc, _ = guardrails.evaluate(rows, s, profile, hist(), NOW)
    assert [p["email"] for p in inc] == ["p1@example.com"]
    assert {x["reason"] for x in exc} == {"Account you asked to leave out"}


def test_unknown_fields_are_errors_not_silently_ignored(profile):
    s = camp(profile)
    s["audience"]["exclude_acounts"] = ["001B"]
    s["start"] = "2027-01-04"
    problems = specs.validate(s, profile)
    assert any(p.startswith("unknown field audience.exclude_acounts") for p in problems)
    assert any(p.startswith("unknown field start ") for p in problems)
    del s["audience"]["exclude_acounts"], s["start"]
    s["send_on"] = "2027-01-04"
    assert specs.validate(s, profile) == []
    s["send_on"] = "next Monday"
    assert "send_on must be a date like 2027-01-04" in specs.validate(s, profile)


def test_followup_cap_per_type(profile):
    s = camp(profile, "checkin")
    s["theme"] = "Reconnecting after the holidays"
    f = {"after_business_days": 3, "variants": {"default": {"paragraphs": ["Bumping this."]}}}
    s["followups"] = [f, dict(f, after_business_days=6)]
    assert "2 follow-ups; the limit is 1 for Check-in" in specs.validate(s, profile)
    s["followups"] = [f]
    assert specs.validate(s, profile) == []
    # Follow-ups already sent before an import never count against the lower cap.
    s["followups"] = [dict(f, locked=True), dict(f, locked=True)]
    assert not any("follow-ups; the limit" in p for p in specs.validate(s, profile))


def test_event_url_required_and_missing_time_warned(profile):
    s = camp(profile, "event")
    s["links"] = []
    s["event"].update(name="Data day", date="2027-01-14")
    assert specs.type_problems(s) == ["Add the registration link (https)"]
    s["event"]["url"] = "https://www.snowflake.com/events/"
    assert specs.type_problems(s) == []
    assert specs.type_warnings(s) == ["Add the event start time", "Add the event time zone",
                                      "Add where it is: the venue and city, or Virtual"]
    s["event"].update(time="10:00", timezone="America/Los_Angeles", where="Virtual")
    assert specs.type_warnings(s) == []


def test_reasons_and_bdr_names_read_plainly(profile):
    s = camp(profile)
    s["audience"]["tiers"] = ["leader"]
    rows = [row(1), row(2, SENIORITY="VP", ACCOUNT_SDR_NAME="Jane Doe-BDR")]
    inc, exc, warnings = guardrails.evaluate(rows, s, profile, hist(), NOW)
    assert exc[0]["reason"] == "Not a manager or above (you picked leaders)"
    assert warnings == ["Acme: Jane Doe is the BDR there; give them a heads-up"]
    assert guardrails.bdr_name("Sam Lee - MGR") == "Sam Lee"


def test_type_definitions_match_campaign_file_fields():
    types = json.loads(open(specs.Path(specs.__file__).with_name("campaign_types.json")).read())
    for t in types["types"]:
        for path in t["required"] + t["recommended"]:
            head, _, tail = path.partition(".")
            if tail:
                assert head == "event" and tail in specs.EVENT_FIELDS, path
            else:
                assert path in types["checks"], path
        assert isinstance(t["max_followups"], int)


def test_never_accounts_apply_to_every_campaign(profile):
    profile["never_accounts"] = ["Northwind"]
    s = camp(profile)
    inc, exc, _ = guardrails.evaluate([row(1), row(2, "001B", "Northwind")], s, profile, hist(), NOW)
    assert [p["email"] for p in inc] == ["p1@example.com"]
    assert exc[0]["reason"] == "Account you never email"


def test_sender_refuses_owners_outside_the_synced_book(profile):
    from snowball_campaigns import agent
    s = camp(profile)
    s["audience"]["owners"] = ["Avery Owner", "Someone Else"]
    assert agent.outside_book(s, profile) == ["Someone Else"]
    with pytest.raises(agent.KitError, match="Someone Else isn't in your book"):
        agent.job_audience(None, {"payload": {"spec": s}}, profile)
    with pytest.raises(agent.KitError, match="Someone Else isn't in your book"):
        agent.job_batch(None, {"payload": {"spec": s, "step": 1}}, profile)
