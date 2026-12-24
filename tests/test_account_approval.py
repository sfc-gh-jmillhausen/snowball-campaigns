"""Changing a selected pilot audience invalidates an earlier preview before sender startup."""
import json
import pytest

from snowball_campaigns import agent, config, guardrails
from snowball_campaigns import spec as specs
from snowball_campaigns.config import KitError


def test_approval_rechecks_pilot_recipient_after_audience_refresh(tmp_path, monkeypatch):
    monkeypatch.setenv("SNOWBALL_CAMPAIGNS_HOME", str(tmp_path))
    profile = config.default_profile()
    profile.update(email="pat@example.com", book=["Avery Owner"])
    campaign = specs.new("Pilot", "update", profile)
    account_id = "001000000000001AAA"
    version = f"account_{account_id}_ic_technical"
    campaign["audience"].update(accounts=[account_id], tiers=["ic"])
    campaign["links"] = [{"label": "Source", "url": "https://docs.snowflake.com/example"}]
    campaign["variants"] = {version: {"subject": "Note", "paragraphs": ["Hello"]}}
    campaign["account_variants"] = {account_id: {"ic_technical": version}}
    specs.save(campaign)
    specs.write_json(campaign["id"], "audience.json", {"fingerprint": guardrails.audience_fingerprint(campaign), "included": []})
    msg = {"to": "missing@example.com", "subject": "Note", "text": "Hi Alex!", "html": "<p>Hi Alex!</p>",
           "source_id": "camp:pilot:1:x", "account_id": account_id, "variant": version}
    batch = {"campaign_id": campaign["id"], "step": 1, "messages": [msg], "digest": agent.digest([msg])}
    monkeypatch.setattr(agent.History, "load", staticmethod(lambda _p: type("History", (), {
        "dne": set(), "sends": lambda self, email: [],
        "last_first_email": lambda self, email, exclude_campaign: None,
        "replied": lambda self, email: False, "bounced": lambda self, email: False,
        "warm_reason": lambda self, email: None})()))
    monkeypatch.setattr(agent, "ensure_worker", lambda _p: pytest.fail("must block before starting worker"))
    with pytest.raises(KitError, match="Account or recipient changed"):
        agent.send_approved(None, batch, profile)


def test_approval_rejects_a_different_sender_address(tmp_path, monkeypatch):
    monkeypatch.setenv("SNOWBALL_CAMPAIGNS_HOME", str(tmp_path))
    profile = config.default_profile()
    profile.update(email="pat@example.com", book=["Avery Owner"])
    campaign = specs.new("Pilot mailbox", "update", profile)
    account_id = "001000000000001AAA"
    version = f"account_{account_id}_ic_technical"
    campaign["audience"].update(accounts=[account_id], tiers=["ic"])
    campaign["variants"] = {version: {"subject": "Note", "paragraphs": ["Hello"]}}
    campaign["account_variants"] = {account_id: {"ic_technical": version}}
    specs.save(campaign)
    specs.write_json(campaign["id"], "audience.json", {"fingerprint": guardrails.audience_fingerprint(campaign),
        "included": [{"email": "present@example.com", "account_id": account_id, "variant": version}]})
    msg = {"to": "present@example.com", "subject": "Note", "text": "Hi Alex!", "html": "<p>Hi Alex!</p>",
           "source_id": "camp:pilot:1:x", "account_id": account_id, "variant": version}
    batch = {"campaign_id": campaign["id"], "step": 1, "messages": [msg], "digest": agent.digest([msg])}
    monkeypatch.setattr(agent.History, "load", staticmethod(lambda _p: type("History", (), {
        "dne": set(), "sends": lambda self, email: [],
        "last_first_email": lambda self, email, exclude_campaign: None,
        "replied": lambda self, email: False, "bounced": lambda self, email: False,
        "warm_reason": lambda self, email: None})()))
    monkeypatch.setattr(agent, "ensure_worker", lambda _p: pytest.fail("must not start worker"))
    monkeypatch.setattr("snowball_campaigns.account_evidence.verified", lambda *args: True)
    sender_config = tmp_path / ".config/safe-email-send/config.json"
    sender_config.parent.mkdir(parents=True)
    sender_config.write_text(json.dumps({"address": "wrong@example.com"}))
    monkeypatch.setattr(agent.Path, "home", staticmethod(lambda: tmp_path))
    with pytest.raises(KitError, match="Sender email does not match"):
        agent.send_approved(None, batch, profile)