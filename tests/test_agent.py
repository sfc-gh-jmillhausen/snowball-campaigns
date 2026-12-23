"""Sender bridge: what gets approved, and that display-only fields never reach the sender."""
from snowball_campaigns import agent, audience


def test_digest_ignores_display_fields_and_key_order():
    m = {"to": "a@example.com", "subject": "Hi", "text": "t", "html": "<p>t</p>", "source_id": "camp:x:1:p"}
    shown = {**m, "name": "Alex", "account": "Example Co", "variant": "default"}
    assert agent.digest([m]) == agent.digest([shown]) == agent.digest([dict(reversed(list(m.items())))])
    assert agent.digest([{**m, "subject": "Hi!"}]) != agent.digest([m])


def test_normalize_rows_matches_file_loading():
    rows = audience.normalize_rows([{"person_id": "003x", "email": " A@Example.COM ", "account_id": "001x",
                                     "is_deleted": "false", "has_opted_out_of_email": 1, "_pad": "x"}])
    assert rows == [{"PERSON_ID": "003x", "EMAIL": "a@example.com", "ACCOUNT_ID": "001x", "IS_DELETED": False,
                     "HAS_OPTED_OUT_OF_EMAIL": True, "IS_BUILDER": False, "SALES_EMAIL_OPT_OUT": False,
                     "IS_SNOWFLAKE_EMPLOYEE": False, "IS_FREE_EMAIL": False, "IS_DISPOSABLE_EMAIL": False}]


def test_state_schema_is_required(monkeypatch):
    import pytest
    from snowball_campaigns.config import KitError

    class Fake:
        @staticmethod
        def connect(**_):
            raise AssertionError("should not connect without a schema")

    import sys
    import types
    mod = types.ModuleType("snowflake.connector")
    mod.connect = Fake.connect
    monkeypatch.setitem(sys.modules, "snowflake", types.ModuleType("snowflake"))
    monkeypatch.setitem(sys.modules, "snowflake.connector", mod)
    with pytest.raises(KitError, match="state_schema"):
        agent.Snowhouse({"state_schema": "not a schema; drop"})


def _fake_sender(monkeypatch, status, *, installed=True, loaded=True):
    calls = []

    def fake(_p, *args):
        calls.append(args)
        return dict(status) if args[0] == "status" else {}

    monkeypatch.setattr(agent, "sender", fake)
    monkeypatch.setattr(agent.launch, "worker_path", lambda: type("P", (), {"exists": lambda self: installed})())
    monkeypatch.setattr(agent.launch, "worker_loaded", lambda: loaded)
    return calls


def test_before_approving_the_worker_is_started(monkeypatch):
    calls = _fake_sender(monkeypatch, {"stopped": None}, installed=False, loaded=False)
    agent.ensure_worker({})
    assert [c[0] for c in calls] == ["status", "service-install", "service-start"]


def test_safety_stops_are_never_cleared(monkeypatch):
    import pytest
    from snowball_campaigns.config import KitError
    calls = _fake_sender(monkeypatch, {"stopped": "Interrupted submission requires reconciliation"})
    with pytest.raises(KitError, match="stopped for safety"):
        agent.ensure_worker({})
    assert [c[0] for c in calls] == ["status"]


def test_there_is_no_on_off_switch():
    import inspect
    src = inspect.getsource(agent)
    assert '"pause"' not in src and '"resume"' not in src


# scheduled follow-ups ---------------------------------------------------------

def _series_campaign(tmp_path, monkeypatch):
    from snowball_campaigns import config, deliverability
    from snowball_campaigns import spec as specs
    monkeypatch.setenv("SNOWBALL_CAMPAIGNS_HOME", str(tmp_path))
    p = config.default_profile()
    p.update({"name": "Pat Example", "first_name": "Pat", "email": "pat.example@snowflake.com", "book": ["Avery Owner"]})
    p["limits"] = config.limits(p)
    s = specs.new("Winter webinar", "update", p)
    s["variants"] = {"default": {"subject": "A quick Snowflake update", "paragraphs": ["Short note on a new feature."]}}
    s["followups"] = [{"after_business_days": 3, "variants": {"default": {"paragraphs": ["Bumping this up."]}}},
                      {"after_business_days": 3, "variants": {"default": {"paragraphs": ["Last note."]}}}]
    s["series"] = {"steps": {"2": {"default": deliverability.content_hash(s, 2, "default", p)},
                             "3": {"default": deliverability.content_hash(s, 3, "default", p)}}}
    return s, p


def test_followups_send_only_on_the_copy_that_was_approved(tmp_path, monkeypatch):
    s, p = _series_campaign(tmp_path, monkeypatch)
    assert agent.due_followups(s, p, "2026-12-10") == ([2, 3], {})
    s["followups"][1]["variants"]["default"]["paragraphs"] = ["Edited after approval."]
    assert agent.due_followups(s, p, "2026-12-10") == ([2], {3: "Edited since it was approved"})
    del s["series"]["steps"]["2"]
    assert agent.due_followups(s, p, "2026-12-10")[0] == []


def test_no_event_followups_after_the_event(tmp_path, monkeypatch):
    s, p = _series_campaign(tmp_path, monkeypatch)
    s.update(type="event", event={"name": "Holidata", "date": "2026-12-10", "url": "https://example.com"})
    assert agent.due_followups(s, p, "2026-12-10")[0] == []
    assert agent.due_followups(s, p, "2026-12-09")[0] == [2, 3]


def test_due_followups_are_queued_through_the_normal_checks(tmp_path, monkeypatch):
    from snowball_campaigns import spec as specs
    s, p = _series_campaign(tmp_path, monkeypatch)
    specs.save(s)
    specs.write_json(s["id"], "audience.json", {"included": [{"email": "a@example.com", "first": "Alex", "variant": "default"}]})
    batch = tmp_path / "b.json"
    batch.write_text('{"messages": [{"to": "a@example.com", "subject": "Re: x", "text": "t", "html": "h", "source_id": "s"}]}')
    built = []
    monkeypatch.setattr(agent.service, "build_batch", lambda cid, step: built.append(step) or {"batch": str(batch)})
    sent = []
    monkeypatch.setattr(agent, "send_approved", lambda sh, b, p: sent.append(b["step"]) or {"sender_batch_id": "local1"})
    st = {}
    out = agent.send_followups(None, p, st, [s], now=1796940000)
    assert built == sent == [2, 3]
    assert {b["state"] for b in out} == {"QUEUED"} and all(b["detail"]["scheduled"] for b in out)

    # A failure is reported once, then retried hours later rather than every cycle.
    def boom(sh, b, p):
        raise agent.KitError("Sending stopped for safety: x")
    monkeypatch.setattr(agent, "send_approved", boom)
    out = agent.send_followups(None, p, {}, [s], now=1796940000)
    assert [b["state"] for b in out] == ["FAILED", "FAILED"]
    st2 = {"series_failed": {f"{s['id']}:2": 1796940000, f"{s['id']}:3": 1796940000}}
    assert agent.send_followups(None, p, st2, [s], now=1796940000 + 60) == []


# campaigns written in Cortex Code ---------------------------------------------------

class FakeSh:
    def __init__(self, remote=None):
        self.remote, self.pushed = remote, []

    def call(self, proc, payload=None):
        assert proc == "SC_AGENT_CAMPAIGN"
        return {"spec": self.remote}

    def push(self, payload):
        self.pushed.append(payload)


def test_publish_sends_new_campaigns_and_keeps_app_approvals(tmp_path, monkeypatch):
    import copy
    from snowball_campaigns import spec as specs
    s, p = _series_campaign(tmp_path, monkeypatch)
    s["links"] = [{"label": "Docs", "url": "https://docs.snowflake.com/x"}]
    monkeypatch.setattr(agent, "load_profile", lambda: p)
    monkeypatch.setattr(agent.History, "load", staticmethod(lambda p: type("H", (), {"campaign_steps": lambda self, cid: {}})()))
    specs.save(s)
    sh = FakeSh()
    assert agent.publish_campaign(s["id"], sh)["new"] is True
    assert "series" not in sh.pushed[0]["campaign_updates"][0]

    remote = copy.deepcopy(s)
    s["followups"][0]["variants"]["default"]["paragraphs"] = ["A better nudge."]
    specs.save(s)
    sh = FakeSh(remote)
    assert agent.publish_campaign(s["id"], sh)["new"] is False


def test_publish_keeps_a_name_changed_in_the_app(tmp_path, monkeypatch):
    import copy
    from snowball_campaigns import spec as specs
    s, p = _series_campaign(tmp_path, monkeypatch)
    monkeypatch.setattr(agent, "load_profile", lambda: p)
    monkeypatch.setattr(agent.History, "load", staticmethod(lambda p: type("H", (), {"campaign_steps": lambda self, cid: {}})()))
    specs.save(s)
    remote = {**copy.deepcopy(s), "name": "Renamed in the app", "renamed_at": 1797960000}
    sh = FakeSh(remote)
    agent.publish_campaign(s["id"], sh)
    assert sh.pushed[0]["campaign_updates"][0]["name"] == "Renamed in the app"
    assert specs.load(s["id"])["name"] == "Renamed in the app"  # the local copy follows
    # A rename from chat after that (name and renamed_at together) wins the next time.
    local = specs.load(s["id"])
    local.update(name="Renamed in chat", renamed_at=1797970000)
    specs.save(local)
    sh = FakeSh(remote)
    agent.publish_campaign(s["id"], sh)
    assert sh.pushed[0]["campaign_updates"][0]["name"] == "Renamed in chat"


def test_publish_refuses_changes_to_a_step_that_went_out(tmp_path, monkeypatch):
    import copy
    import pytest
    from snowball_campaigns import spec as specs
    s, p = _series_campaign(tmp_path, monkeypatch)
    s["links"] = [{"label": "Docs", "url": "https://docs.snowflake.com/x"}]
    remote = copy.deepcopy(s)
    s["variants"]["default"]["subject"] = "A different subject"
    specs.save(s)
    monkeypatch.setattr(agent, "load_profile", lambda: p)
    sent = {"a@example.com": {1: {"step": 1, "sent": True}}}
    monkeypatch.setattr(agent.History, "load", staticmethod(lambda p: type("H", (), {"campaign_steps": lambda self, cid: sent})()))
    with pytest.raises(agent.KitError, match="already went out"):
        agent.publish_campaign(s["id"], FakeSh(remote))


def test_campaign_types_come_from_one_file(tmp_path, monkeypatch):
    from snowball_campaigns import spec as specs
    s, p = _series_campaign(tmp_path, monkeypatch)
    assert specs.TYPES == {"event", "event_followup", "update", "content", "checkin", "meeting"}
    assert specs.type_problems(s) == ["Add the public link this is about (https)"]
    s["type"] = "campaign"
    specs.save(s)
    assert specs.load(s["id"])["type"] == "content"


# Gmail signature and connection ---------------------------------------------------

def _sig_env(tmp_path, monkeypatch, status, found, doctor_ok=True):
    import json as _json
    home = tmp_path / "home"
    (home / ".config" / "safe-email-send").mkdir(parents=True)
    html, text = tmp_path / "sig.html", tmp_path / "sig.txt"
    html.write_text("old html pat@example.com"), text.write_text("old text pat@example.com")
    (home / ".config" / "safe-email-send" / "config.json").write_text(
        _json.dumps({"signature_html_path": str(html), "signature_text_path": str(text)}))
    monkeypatch.setattr(agent.Path, "home", staticmethod(lambda: home))
    calls = []

    def fake(_p, *args):
        calls.append(args[0])
        if args[0] == "status":
            return status
        if args[0] == "signature-from-sent":
            return found
        if args[0] == "doctor" and not doctor_ok:
            raise agent.KitError("safe-email-send doctor failed: bad signature")
        return {}

    monkeypatch.setattr(agent, "sender", fake)
    return html, text, calls


def test_signature_waits_while_mail_is_queued(tmp_path, monkeypatch):
    html, _, calls = _sig_env(tmp_path, monkeypatch, {"messages": {"QUEUED": 3}}, {"found": True})
    assert agent.import_signature({})["waiting"] is True
    assert "signature-from-sent" not in calls and html.read_text().startswith("old")


def test_signature_is_applied_and_rolled_back_if_the_sender_rejects_it(tmp_path, monkeypatch):
    sig = {"found": True, "html": "<b>Pat</b> pat@example.com", "text": "Pat\npat@example.com"}
    html, text, _ = _sig_env(tmp_path, monkeypatch, {"messages": {}}, sig)
    assert agent.import_signature({})["applied"] and "<b>Pat</b>" in html.read_text()
    html, text, _ = _sig_env(tmp_path / "b", monkeypatch, {"messages": {}}, sig, doctor_ok=False)
    import pytest
    with pytest.raises(agent.KitError, match="previous one is still in use"):
        agent.import_signature({})
    assert html.read_text().startswith("old") and text.read_text().startswith("old")


def test_unchanged_signature_is_left_alone(tmp_path, monkeypatch):
    sig = {"found": True, "html": "same html pat@example.com", "text": "same text pat@example.com"}
    html, text, calls = _sig_env(tmp_path, monkeypatch, {"messages": {}}, sig)
    html.write_text(sig["html"] + "\n"), text.write_text(sig["text"] + "\n")
    assert agent.import_signature({}) == {"applied": False, "unchanged": True}
    assert "doctor" not in calls


def test_signature_is_rechecked_daily_after_it_is_applied(monkeypatch):
    tries = []
    monkeypatch.setattr(agent, "import_signature", lambda p: tries.append(1) or {"applied": True, "html": "", "text": "", "imported_at": ""})
    st = {}
    agent.maybe_import_signature({}, st, now=10**9)
    agent.maybe_import_signature({}, st, now=10**9 + 3600)  # an hour later: settled, so no re-check
    agent.maybe_import_signature({}, st, now=10**9 + agent.SIGNATURE_REFRESH_SECONDS + 1)
    assert len(tries) == 2 and st["signature"]["applied"]


def test_gmail_check_runs_every_six_hours_and_explains_failures(monkeypatch):
    calls = []

    def fake(_p, *args):
        calls.append(args)
        raise agent.KitError("safe-email-send doctor failed: SMTP/IMAP diagnostic failed; verify access policy and credentials")

    monkeypatch.setattr(agent, "sender", fake)
    st = {}
    g = agent.check_gmail({"email": "pat@example.com"}, st, now=100000)
    assert g["sending_ok"] is False and "app password" in g["error"]
    agent.check_gmail({"email": "pat@example.com"}, st, now=100000 + 3600)
    assert len(calls) == 1  # not again within 6 hours


def test_team_key_comes_from_the_app_and_is_reused_for_an_hour(monkeypatch):
    from snowball_campaigns import verify

    calls = []

    class Sh:
        def call(self, proc, payload=None):
            calls.append((proc, payload))
            return {"key": "team-key-123"}

    monkeypatch.setattr(agent, "_team_keys", {})
    monkeypatch.setattr(verify, "_team_key", None)
    sh = Sh()
    verify.use_team_key(lambda: agent.team_key(sh))
    local = {"keychain": {"zerobounce": "zerobounce-api"}}
    monkeypatch.setattr(verify, "keychain", lambda s: (_ for _ in ()).throw(AssertionError("local key used")))
    assert verify.api_key(local) == "team-key-123" == verify.api_key(local)
    assert calls == [("SC_AGENT_KEY", {"name": "zerobounce"})]


def test_no_team_key_falls_back_to_this_macs_key(monkeypatch):
    from snowball_campaigns import verify

    class Sh:
        def call(self, proc, payload=None):
            raise RuntimeError("proc not granted yet")

    monkeypatch.setattr(agent, "_team_keys", {})
    monkeypatch.setattr(verify, "_team_key", None)
    verify.use_team_key(lambda: agent.team_key(Sh()))
    monkeypatch.setattr(verify, "keychain", lambda s: f"local:{s}")
    assert verify.api_key({"keychain": {"zerobounce": "zerobounce-api"}}) == "local:zerobounce-api"


def test_share_key_binds_the_key_server_side(monkeypatch):
    from snowball_campaigns import config, verify

    seen = {}

    class Cur:
        def execute(self, sql, params):
            seen["sql"], seen["params"] = sql, params

        def close(self):
            pass

    class Sh:
        def __init__(self, p, role=None, qmark=False):
            seen["role"], seen["qmark"], self.schema = role, qmark, "DB.SC"
            self.conn = type("C", (), {"cursor": lambda s: Cur()})()

    monkeypatch.setattr(agent, "load_profile", lambda: {"keychain": {"zerobounce": "zerobounce-api"}})
    monkeypatch.setattr(config, "keychain", lambda s: "a1b2c3d4e5f6")
    monkeypatch.setattr(verify, "_call", lambda path, params: {"Credits": "10"})
    out = agent.share_key("zerobounce", role="OWNER_RL", connect=Sh)
    assert seen["qmark"] and seen["role"] == "OWNER_RL" and seen["params"] == ["zerobounce", "a1b2c3d4e5f6"]
    assert "a1b2c3d4e5f6" not in seen["sql"] and "a1b2c3d4e5f6" not in str(out)


def test_sign_in_asks_first_and_later_waits_two_hours(tmp_path, monkeypatch):
    import webbrowser
    import pytest

    monkeypatch.setattr(agent, "data_dir", lambda: tmp_path)
    opened, answers = [], iter([False, True])
    monkeypatch.setattr(webbrowser, "open", lambda url, *a, **k: opened.append(url) or True)
    agent.gate_sign_in(ask=lambda: next(answers))
    with pytest.raises(agent.SignInLater):
        webbrowser.open("https://login")  # Later: no tab, and no stdin prompt
    assert not opened and agent.sign_in_waiting()
    assert not agent.sign_in_waiting(now=__import__("time").time() + agent.SIGN_IN_LATER_SECONDS + 1)
    with pytest.raises(agent.SignInLater):
        webbrowser.open("https://login")  # still waiting: not even asked again
    agent.clear_sign_in()
    assert webbrowser.open("https://login") and opened == ["https://login"]  # Sign in
    assert agent.sign_in_waiting()  # don't ask again for a while if they don't finish
    agent.clear_sign_in()
    assert not agent.sign_in_waiting()


def test_sign_in_window_reads_the_button(monkeypatch):
    from types import SimpleNamespace as NS

    run = lambda out, code=0: (lambda *a, **k: NS(returncode=code, stdout=out))
    assert agent.ask_to_sign_in(run("button returned:Sign in, gave up:false\n"))
    assert not agent.ask_to_sign_in(run("button returned:Later, gave up:false\n"))
    assert not agent.ask_to_sign_in(run("button returned:, gave up:true\n"))
    assert not agent.ask_to_sign_in(run("", 1))


def test_missing_team_key_says_why_instead_of_asking_for_a_local_key(monkeypatch):
    import pytest

    from snowball_campaigns import verify
    from snowball_campaigns.config import KitError

    class Sh:
        def call(self, proc, payload=None):
            raise KitError("Open the Snowball app once to set up your profile")

    monkeypatch.setattr(agent, "_team_keys", {})
    monkeypatch.setattr(agent, "_team_key_problems", {})
    monkeypatch.setattr(verify, "_team_key", None)
    verify.use_team_key(lambda: agent.team_key(Sh()))
    monkeypatch.setattr(verify, "keychain", lambda s: (_ for _ in ()).throw(KitError("No zerobounce key saved")))
    with pytest.raises(KitError) as e:
        verify.api_key({"state_schema": "DB.SC", "keychain": {"zerobounce": "zerobounce-api"}})
    assert "Open the Snowball app once" in str(e.value) and "keys set" not in str(e.value)


def test_publish_accepts_a_draft_missing_its_link_and_sends_the_audience(tmp_path, monkeypatch):
    from snowball_campaigns import spec as specs
    s, p = _series_campaign(tmp_path, monkeypatch)
    s["links"] = []
    monkeypatch.setattr(agent, "load_profile", lambda: p)
    monkeypatch.setattr(agent.History, "load", staticmethod(lambda p: type("H", (), {"campaign_steps": lambda self, cid: {}})()))
    specs.save(s)
    specs.write_json(s["id"], "audience.json", {"included": [{"email": "a@example.com", "variant": "default", "account_id": "001A", "account": "Example Co"}], "excluded": []})
    sh = FakeSh()
    out = agent.publish_campaign(s["id"], sh)
    assert out["still_needed"] and "can't be sent" in out["note"]
    assert sh.pushed[0]["audiences"][0]["campaign_id"] == s["id"]
    assert sh.pushed[0]["audiences"][0]["data"]["summary"]["included"] == 1


def test_browser_sign_in_asks_for_a_refresh_token(monkeypatch):
    from snowflake.connector import config_manager

    conns = {"browser": {"authenticator": "OAUTH_AUTHORIZATION_CODE"},
             "already": {"authenticator": "oauth_authorization_code", "oauth_scope": "refresh_token"},
             "keypair": {"authenticator": "snowflake_jwt"}}
    monkeypatch.setattr(config_manager, "CONFIG_MANAGER", {"connections": conns})
    assert agent._keep_signed_in("browser") == {"oauth_scope": "refresh_token"}
    assert agent._keep_signed_in("already") == {} and agent._keep_signed_in("keypair") == {}
    assert agent._keep_signed_in("missing") == {}


def test_sign_in_is_kept_in_a_private_file_not_the_keychain(tmp_path, monkeypatch):
    import os
    import stat

    from snowflake.connector import token_cache as tc

    monkeypatch.setattr(agent, "data_dir", lambda: tmp_path)
    monkeypatch.setattr(tc.TokenCache, "make", tc.TokenCache.make)
    monkeypatch.delenv("SF_TEMPORARY_CREDENTIAL_CACHE_DIR", raising=False)
    try:
        agent._private_sign_in_cache()
        cache = tc.TokenCache.make()
        assert isinstance(cache, tc.FileTokenCache)
        folder = tmp_path / "snowflake-sign-in"
        assert stat.S_IMODE(folder.stat().st_mode) == 0o700
        key = tc.TokenKey("example.snowflakecomputing.com", "PAT", tc.TokenType.OAUTH_REFRESH_TOKEN)
        cache.store(key, "refresh-123")
        assert cache.retrieve(key) == "refresh-123"
        files = list(folder.iterdir())
        assert files and all(stat.S_IMODE(f.stat().st_mode) == 0o600 for f in files if f.is_file())
        # If the private file can't be used, it never falls back to the Keychain (a macOS password prompt).
        monkeypatch.setattr(tc.FileTokenCache, "make", staticmethod(lambda *_: None))
        assert isinstance(tc.TokenCache.make(), tc.NoopTokenCache)
    finally:
        os.environ.pop("SF_TEMPORARY_CREDENTIAL_CACHE_DIR", None)
        if hasattr(tc.TokenCache, "_snowball_private"):
            del tc.TokenCache._snowball_private


def test_examples_job_reads_the_picked_sent_emails_and_returns_them_by_step(monkeypatch):
    calls = []

    def fake(p, *args):
        calls.append(args)
        return {"examples": [{"message_id": "<a@x.example.com>", "found": True, "subject": "Hi", "text": "Hello"}], "sent": 0}

    monkeypatch.setattr(agent, "sender", fake)
    job = {"payload": {"picks": [{"message_id": "<a@x.example.com>", "step": 1}, {"message_id": "<b@x.example.com>", "step": 2}, {"step": 3}]}}
    extra, result = agent.job_examples(None, job, {})
    assert calls == [("sent-examples", "<a@x.example.com>", "<b@x.example.com>")] and extra == {}
    assert result["examples"][0] == {"message_id": "<a@x.example.com>", "found": True, "subject": "Hi", "text": "Hello", "step": 1}
    assert result["examples"][1] == {"message_id": "<b@x.example.com>", "found": False, "step": 2}
    assert agent.job_examples(None, {"payload": {}}, {}) == ({}, {"examples": []})
    assert agent.HANDLERS["examples"] is agent.job_examples
