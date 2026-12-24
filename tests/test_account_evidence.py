import pytest
from datetime import date

from snowball_campaigns import account_context, account_evidence
from snowball_campaigns.config import KitError


@pytest.fixture(autouse=True)
def home(tmp_path, monkeypatch):
    monkeypatch.setenv("SNOWBALL_CAMPAIGNS_HOME", str(tmp_path))
    monkeypatch.setattr(account_context.Path, "home", staticmethod(lambda: tmp_path))


def test_verified_evidence_requires_exact_account_source(tmp_path):
    account_id = "001000000000001AAA"
    root = tmp_path / "notes"
    root.mkdir()
    note = root / f"{account_id}.md"
    note.write_text("Private customer evidence")
    account_context.configure([str(root)])
    info = account_context.candidates(account_id)["files"][0]
    record = {"account_id": account_id, "kind": "feature", "confidence": "verified",
              "public_source": "https://docs.snowflake.com/example", "fit": "A confirmed reporting workflow",
              "as_of": date.today().isoformat(), "source_as_of": date.today().isoformat(),
              "local_sources": [str(note)], "source_snapshots": {str(note): {"mtime_ns": info["mtime_ns"], "size": info["size"]}}}
    result = account_evidence.save("2026-12-pilot", [record])
    assert result["accounts"] == 1
    assert account_evidence.load("2026-12-pilot") == [record]
    assert account_evidence.path("2026-12-pilot").stat().st_mode & 0o777 == 0o600
    with pytest.raises(KitError, match="indexed"):
        account_evidence.validate({**record, "local_sources": [str(tmp_path / "other.md")]})
    note.write_text("Changed since it was reviewed")
    assert not account_evidence.verified("2026-12-pilot", account_id, record["public_source"])


def test_telemetry_match_alone_is_not_verified(tmp_path):
    research = tmp_path / "research"
    research.mkdir()
    account_context.configure([str(research)])
    record = {"account_id": "001000000000001AAA", "kind": "feature", "confidence": "verified",
              "public_source": "https://docs.snowflake.com/example", "fit": "Potential fit",
              "as_of": date.today().isoformat(), "source_as_of": date.today().isoformat(),
              "local_sources": [], "source_snapshots": {}}
    with pytest.raises(KitError, match="account-specific"):
        account_evidence.validate(record)
    assert account_evidence.validate({**record, "confidence": "candidate"})["confidence"] == "candidate"


def test_unattributed_free_text_does_not_verify_account(tmp_path):
    research = tmp_path / "research"
    research.mkdir()
    account_context.configure([str(research)])
    record = {"account_id": "001000000000001AAA", "kind": "feature", "confidence": "verified",
              "public_source": "https://docs.snowflake.com/example", "fit": "Potential fit",
              "as_of": date.today().isoformat(), "source_as_of": date.today().isoformat(),
              "local_sources": [], "source_snapshots": {}, "other_source": "Someone confirmed this"}
    with pytest.raises(KitError, match="attributable"):
        account_evidence.validate(record)