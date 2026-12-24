"""Approving sends in Cortex Code: only the exact preview, only with --confirm, recorded in the app."""
import copy
import json

import pytest

from snowball_campaigns import approvals, deliverability
from snowball_campaigns import spec as specs
from snowball_campaigns.config import KitError


def _campaign(tmp_path, monkeypatch):
    from snowball_campaigns import config
    monkeypatch.setenv("SNOWBALL_CAMPAIGNS_HOME", str(tmp_path))
    p = config.default_profile()
    p.update({"name": "Pat Example", "first_name": "Pat", "email": "pat.example@snowflake.com", "book": ["Avery Owner"],
              "app_url": "https://snowball.example.com"})
    p["limits"] = config.limits(p)
    s = specs.new("Winter webinar", "update", p)
    s["variants"] = {"default": {"subject": "A quick Snowflake update", "paragraphs": ["Short note on a new feature."]}}
    s["followups"] = [{"after_business_days": 3, "variants": {"default": {"paragraphs": ["Bumping this up."]}}}]
    s["links"] = [{"label": "Docs", "url": "https://docs.snowflake.com/x"}]
    specs.save(s)
    specs.write_json(s["id"], "audience.json", {"included": [
        {"email": "a@example.com", "first": "Alex", "last": "Doe", "account": "Example Co", "variant": "default"}]})
    batch = tmp_path / "b.json"
    batch.write_text(json.dumps({"messages": [{"to": "a@example.com", "subject": "A quick Snowflake update",
                                               "text": "Hi Alex!", "html": "<p>Hi Alex!</p>", "source_id": "s"}]}))
    monkeypatch.setattr(approvals, "load_profile", lambda: p)
    monkeypatch.setattr(approvals.service, "build_batch", lambda cid, step: {"batch": str(batch), "held": 2,
                                                                             "held_by_reason": {"Replied recently": 2}})
    monkeypatch.setattr(approvals.service, "verify_audience", lambda cid: {"verified": 1, "kept": 1, "dropped": 0,
                                                                          "dropped_by_status": {}})
    sent = []
    monkeypatch.setattr(approvals.agent, "send_approved", lambda sh, b, p: sent.append(b["batch_id"]) or {"sender_batch_id": "local1"})
    return s, p, sent


class FakeSh:
    def __init__(self, remote):
        self.remote, self.pushed = remote, []

    def call(self, proc, payload=None):
        assert proc == "SC_AGENT_CAMPAIGN"
        return {"spec": self.remote}

    def push(self, payload):
        self.pushed.append(json.loads(json.dumps(payload)))


def test_prepare_shows_the_preview_and_sends_nothing(tmp_path, monkeypatch):
    s, p, sent = _campaign(tmp_path, monkeypatch)
    sh = FakeSh(copy.deepcopy(s))
    out = approvals.prepare(s["id"], sh=sh)
    assert out["emails"] == 1 and out["accounts"] == 1 and out["held_by_reason"] == {"Replied recently": 2}
    assert out["sample"][0]["name"] == "Alex Doe" and out["versions"][0]["subject"] == "A quick Snowflake update"
    assert out["followups"][0]["follow_up"] == 1 and out["every_recipient"].endswith(f"/campaigns/{s['id']}")
    assert out["ask"] == "Send 1 email and schedule 1 follow-up(s)?"
    assert sh.pushed == [] and sent == []


def test_prepare_refuses_when_this_mac_and_the_app_differ(tmp_path, monkeypatch):
    s, p, _ = _campaign(tmp_path, monkeypatch)
    remote = copy.deepcopy(s)
    remote["variants"]["default"]["subject"] = "Changed in the app"
    with pytest.raises(KitError, match="differs from the app"):
        approvals.prepare(s["id"], sh=FakeSh(remote))


def test_prepare_refuses_changed_account_routing(tmp_path, monkeypatch):
    s, p, _ = _campaign(tmp_path, monkeypatch)
    remote = copy.deepcopy(s)
    remote["account_variants"] = {"001000000000001AAA": {"ic_technical": "default"}}
    with pytest.raises(KitError, match="differs from the app"):
        approvals.prepare(s["id"], sh=FakeSh(remote))


def test_approve_needs_confirm_and_the_previewed_digest(tmp_path, monkeypatch):
    s, p, sent = _campaign(tmp_path, monkeypatch)
    sh = FakeSh(copy.deepcopy(s))
    out = approvals.prepare(s["id"], sh=sh)
    with pytest.raises(KitError, match="--confirm APPROVE"):
        approvals.approve(s["id"], out["batch_id"], out["digest"], "yes", sh=sh)
    with pytest.raises(KitError, match="aren't the emails"):
        approvals.approve(s["id"], out["batch_id"], "0" * 64, "APPROVE", sh=sh)
    assert sent == [] and sh.pushed == []


def test_approve_queues_records_and_schedules_followups(tmp_path, monkeypatch):
    s, p, sent = _campaign(tmp_path, monkeypatch)
    sh = FakeSh(copy.deepcopy(s))
    out = approvals.prepare(s["id"], sh=sh)
    res = approvals.approve(s["id"], out["batch_id"], out["digest"], "APPROVE", sh=sh)
    assert res["queued"] == 1 and res["followups_scheduled"] == 1 and sent == [out["batch_id"]]
    push = sh.pushed[0]
    assert push["approved_batches"][0]["state"] == "QUEUED"
    assert push["approved_batches"][0]["detail"]["approved_in"] == "Cortex Code"
    steps = push["series_updates"][0]["series"]["steps"]
    assert steps == {"2": {"default": deliverability.content_hash(s, 2, "default", p)}}
    assert approvals.sender_batch_id(out["batch_id"]) == "local1"
    # The preview is used up: a second yes can't send it twice.
    with pytest.raises(KitError, match="No preview"):
        approvals.approve(s["id"], out["batch_id"], out["digest"], "APPROVE", sh=sh)


def test_approve_refuses_stale_previews_and_changed_followups(tmp_path, monkeypatch):
    s, p, sent = _campaign(tmp_path, monkeypatch)
    sh = FakeSh(copy.deepcopy(s))
    out = approvals.prepare(s["id"], sh=sh)
    sh.remote["followups"][0]["variants"]["default"]["paragraphs"] = ["Edited after the preview."]
    with pytest.raises(KitError, match="follow-ups changed"):
        approvals.approve(s["id"], out["batch_id"], out["digest"], "APPROVE", sh=sh)
    path = approvals._pending_path(s["id"], out["batch_id"])
    b = json.loads(path.read_text())
    path.write_text(json.dumps({**b, "created_at": b["created_at"] - 21 * 3600}))
    with pytest.raises(KitError, match="20 hours old"):
        approvals.approve(s["id"], out["batch_id"], out["digest"], "APPROVE", sh=sh)
    assert sent == [] and sh.pushed == []


def test_edited_followups_need_their_own_yes(tmp_path, monkeypatch):
    s, p, _ = _campaign(tmp_path, monkeypatch)
    remote = copy.deepcopy(s)
    remote["series"] = {"steps": {"2": {"default": deliverability.content_hash(s, 2, "default", p)}}}
    sh = FakeSh(remote)
    assert approvals.followups(s["id"], sh=sh) == {"waiting": 0}
    remote["followups"][0]["variants"]["default"]["paragraphs"] = ["A better nudge."]
    shown = approvals.followups(s["id"], sh=sh)
    assert shown["waiting"] == 1 and shown["followups"][0]["versions"][0]["text"].startswith("Hi Alex!")
    with pytest.raises(KitError, match="--confirm APPROVE"):
        approvals.approve_followups(s["id"], shown["digest"], "no", sh=sh)
    with pytest.raises(KitError, match="changed since"):
        approvals.approve_followups(s["id"], "nope", "APPROVE", sh=sh)
    assert approvals.approve_followups(s["id"], shown["digest"], "APPROVE", sh=sh) == {"scheduled": 1}
    assert sh.pushed[0]["series_updates"][0]["series"]["steps"]["2"] == {"default": deliverability.content_hash(remote, 2, "default", p)}


def test_stop_followups_clears_the_series(tmp_path, monkeypatch):
    s, p, _ = _campaign(tmp_path, monkeypatch)
    sh = FakeSh(copy.deepcopy(s))
    approvals.stop_followups(s["id"], sh=sh)
    assert sh.pushed == [{"series_updates": [{"campaign_id": s["id"], "series": None}]}]


def test_cancel_only_batches_queued_here(tmp_path, monkeypatch):
    s, p, _ = _campaign(tmp_path, monkeypatch)
    with pytest.raises(KitError, match="wasn't queued from this Mac"):
        approvals.cancel("abc123", sh=FakeSh(s))
    calls = []
    monkeypatch.setattr(approvals, "sender", lambda p, *args: calls.append(args) or {"cancelled": 1})
    approvals._remember("abc123", "local9")
    sh = FakeSh(s)
    approvals.cancel("abc123", sh=sh)
    assert calls == [("cancel", "local9")] and sh.pushed == [{"batches": [{"batch_id": "abc123", "state": "CANCELLED"}]}]
