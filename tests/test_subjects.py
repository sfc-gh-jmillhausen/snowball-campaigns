"""Subject checks: the kit and the app (web/__tests__/lib/subject.test.ts) give the same answers."""
import pytest

from snowball_campaigns import config
from snowball_campaigns import spec as specs
from snowball_campaigns.copy_lint import check_message

TEXT, HTML = "Hi Alex!\nShort note.", "<p>Short note.</p>"
CASES = [
    ("A way to reuse report calculations", []),
    ("Quick question about your pipelines",
     [("warn", "subject: generic ('Quick question'); say what's in it for them")]),
    ("Re: Checking in", [("warn", "subject: generic ('Checking in'); say what's in it for them")]),
    ("Re: Hello", [("warn", "subject: generic ('Hello'); say what's in it for them")]),
    ("Materialized virtual columns are now generally available for every team",
     [("warn", "subject is 71 characters; phones cut it off around 60")]),
]


@pytest.mark.parametrize("subject,expected", CASES)
def test_subject_checks(subject, expected):
    assert check_message(subject, TEXT, HTML) == expected


@pytest.fixture(autouse=True)
def kit_home(tmp_path, monkeypatch):
    monkeypatch.setenv("SNOWBALL_CAMPAIGNS_HOME", str(tmp_path))


@pytest.mark.parametrize("subject", ["Re: your data team", "FWD: an idea", " fw: notes"])
def test_first_email_cannot_pose_as_a_reply(subject):
    p = config.default_profile()
    p.update({"book": ["Avery Owner"]})
    p["limits"] = config.limits(p)
    s = specs.new("Update", "update", p)
    s["variants"] = {"default": {"subject": subject, "paragraphs": ["Short note."]}}
    assert any("can't start with Re: or Fwd:" in x for x in specs.validate(s, p))
