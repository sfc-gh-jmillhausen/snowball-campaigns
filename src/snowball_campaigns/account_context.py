"""Owner-local, metadata-only index of account research files.

No file contents, contact exports, or secrets are indexed. A name match is only a
candidate; an account ID in a path is the only automatic match.
"""
import json
import os
import re
import stat
from pathlib import Path

from .config import KitError, config_dir, write_private

ACCOUNT_ID = re.compile(r"(?<![A-Za-z0-9])001[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?(?![A-Za-z0-9])")
SAFE_EXT = {".md", ".txt", ".json", ".pdf", ".docx"}
SKIP = re.compile(r"(?:^|[-_. ])(?:raw|contacts?|emails?|drafts?|batches?|ledger|tokens?|secrets?|"
                  r"passwords?|credentials?|keychain|logs?|audit|backups?|archives?|cache|suggestions?|"
                  r"drafts?)(?:$|[-_. ])", re.I)
MAX_DEPTH = 4
MAX_FILES = 10000


def _settings():
    return config_dir() / "account-context-roots.json"


def _index():
    return config_dir() / "account-context-index.json"


def roots():
    try:
        return json.loads(_settings().read_text()).get("roots", [])
    except (OSError, ValueError):
        return []


def configure(paths):
    """Explicit, per-user roots. Missing directories are reported, never replaced by a wider search."""
    selected, missing = [], []
    for value in paths:
        path = Path(value).expanduser().absolute()
        if path.is_symlink():
            raise KitError(f"Root is a symlink; choose the actual folder: {path}")
        if not path.is_dir():
            missing.append(str(path))
        elif path.resolve() == Path.home().resolve():
            raise KitError("Choose a specific account folder, not your entire home directory")
        elif not path.resolve().is_relative_to(Path.home().resolve()):
            raise KitError(f"Choose a folder inside your home directory: {path}")
        elif str(path) not in selected:
            selected.append(str(path))
    write_private(_settings(), json.dumps({"roots": selected}, indent=2))
    return {**refresh(), "roots": selected, "missing": missing}


def refresh():
    """Bounded refresh; returns paths only, never reads research contents."""
    entries, missing = [], []
    for root_text in roots():
        root = Path(root_text)
        if not root.is_dir() or root.is_symlink():
            missing.append(root_text)
            continue
        root = root.resolve()
        for directory, folders, files in os.walk(root, followlinks=False):
            current = Path(directory)
            if not current.resolve().is_relative_to(root):
                folders[:] = []
                continue
            depth = len(current.relative_to(root).parts)
            folders[:] = sorted(folder for folder in folders if depth < MAX_DEPTH
                                and not (current / folder).is_symlink() and not folder.startswith(".")
                                and not SKIP.search(folder))
            if depth > MAX_DEPTH:
                folders[:] = []
                continue
            for filename in sorted(files):
                path = current / filename
                if path.is_symlink() or path.suffix.lower() not in SAFE_EXT or SKIP.search(filename):
                    continue
                ids = set(ACCOUNT_ID.findall(str(path.relative_to(root))))
                if len(ids) != 1:  # No guessing from names; no ambiguous multi-account files.
                    continue
                if not path.resolve().is_relative_to(root):
                    continue
                info = path.lstat()
                if not stat.S_ISREG(info.st_mode):
                    continue
                entries.append({"account_id": ids.pop(), "path": str(path), "mtime_ns": info.st_mtime_ns,
                                "size": info.st_size})
                if len(entries) > MAX_FILES:
                    raise KitError("Too many account files to index; choose a narrower folder")
    write_private(_index(), json.dumps({"roots": roots(), "entries": entries}, indent=1))
    return {"indexed": len(entries), "missing": missing}


def candidates(account_id):
    """Only exact account IDs; revalidate identity and freshness before returning a path to review."""
    if not ACCOUNT_ID.fullmatch(account_id):
        raise KitError("Supply an exact Salesforce account ID")
    result = refresh()
    if result["missing"]:
        raise KitError("An account context folder is unavailable; restore it or reconfigure the index")
    saved = json.loads(_index().read_text())
    return {"account_id": account_id, "files": [entry for entry in saved["entries"]
                                               if entry["account_id"] == account_id]}