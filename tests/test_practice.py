import json
from pathlib import Path

import pytest

from snowball_campaigns import practice
from snowball_campaigns.config import KitError, default_profile, save_profile


@pytest.fixture(autouse=True)
def isolated_home(tmp_path, monkeypatch):
    monkeypatch.setenv("SNOWBALL_CAMPAIGNS_HOME", str(tmp_path))


def test_practice_batch_is_self_only_private_and_never_sends():
    p = default_profile()
    p.update({"name": "Avery Seller", "first_name": "Avery", "email": "avery.seller@snowflake.com"})
    save_profile(p)
    result = practice.build()
    batch = json.loads(Path(result["batch"]).read_text())
    assert result["recipient"] == "avery.seller@snowflake.com"
    assert result["messages"] == 1 and result["sent"] is False and result["customer_data_used"] is False
    assert batch["scope"] == "individual"
    assert len(batch["messages"]) == 1
    assert batch["messages"][0]["to"] == p["email"]
    assert batch["messages"][0]["source_id"].startswith("practice:self:")
    assert "unsubscribe" not in batch["messages"][0]["text"].lower()
    assert Path(result["batch"]).stat().st_mode & 0o777 == 0o600
    assert practice.build()["batch"] == result["batch"]
    assert json.loads(Path(result["batch"]).read_text())["messages"][0]["source_id"] != batch["messages"][0]["source_id"]


def test_practice_requires_own_lowercase_snowflake_address():
    p = default_profile()
    p.update({"name": "Avery Seller", "email": "avery@example.com"})
    save_profile(p)
    with pytest.raises(KitError, match="own lowercase"):
        practice.build()