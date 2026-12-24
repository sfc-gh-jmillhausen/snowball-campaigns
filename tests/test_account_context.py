import json
import os

import pytest

from snowball_campaigns import account_context as context
from snowball_campaigns.config import KitError


@pytest.fixture(autouse=True)
def home(tmp_path, monkeypatch):
    monkeypatch.setenv("SNOWBALL_CAMPAIGNS_HOME", str(tmp_path))
    monkeypatch.setattr(context.Path, "home", staticmethod(lambda: tmp_path))


def test_exact_account_id_only_and_refresh(tmp_path):
    root = tmp_path / "research"
    root.mkdir()
    account = "001000000000001AAA"
    file = root / f"{account}.json"
    file.write_text('{"private": "never copied to index"}')
    (root / f"{account}-ledger.json").write_text("secret")
    (root / "contacts.json").write_text("secret")
    backup = root / "bootcamp-backups"
    backup.mkdir()
    (backup / f"{account}.json").write_text("old version")
    (root / "Second Account.md").write_text("ambiguous account name")
    (root / "link.md").symlink_to(file)
    assert context.configure([str(root), str(tmp_path / "absent")])["missing"] == [str(tmp_path / "absent")]
    result = context.candidates(account)
    assert [entry["path"] for entry in result["files"]] == [str(file)]
    index = context._index().read_text()
    assert "never copied" not in index and "secret" not in index and "Second Account" not in index
    file.unlink()
    assert context.candidates(account)["files"] == []


def test_no_symlink_roots_or_ambiguous_ids(tmp_path):
    root = tmp_path / "research"
    root.mkdir()
    with pytest.raises(KitError, match="entire home"):
        context.configure([str(tmp_path)])
    alias = tmp_path / "alias"
    alias.symlink_to(root)
    with pytest.raises(KitError, match="symlink"):
        context.configure([str(alias)])
    (root / "001000000000001AAA-001000000000002AAA.md").write_text("ambiguous")
    context.configure([str(root)])
    assert context.candidates("001000000000001AAA")["files"] == []
    with pytest.raises(KitError, match="exact"):
        context.candidates("Example Co")


def test_index_is_private_and_bound_to_selected_root(tmp_path):
    root = tmp_path / "accounts"
    root.mkdir()
    (root / "001000000000001AAA.txt").write_text("sample")
    result = context.configure([str(root)])
    assert result["indexed"] == 1
    assert os.stat(context._index()).st_mode & 0o777 == 0o600
    assert json.loads(context._index().read_text())["roots"] == [str(root)]