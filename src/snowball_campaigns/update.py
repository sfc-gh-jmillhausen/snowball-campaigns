"""Keep this Mac's kit current without anyone thinking about it.

Once a day the background sender fast-forwards its git copy to GitHub's main, reinstalls if a
dependency changed, checks the new code starts, and restarts on it. It never touches a copy with
local edits or local commits, and if the new code won't start it goes back to the commit it came from.
"""
import subprocess
import sys
from pathlib import Path

UPDATE_SECONDS = 24 * 3600
BRANCH = "main"
# A change to these needs the tools reinstalled, not just the code pulled (the kit is an editable install).
DEPENDENCY_FILES = ("pyproject.toml", "uv.lock", "vendor/safe-email-send/pyproject.toml", "scripts/install.sh")


def repo_dir():
    """The git copy this code runs from: src/snowball_campaigns/ -> the repo root."""
    return Path(__file__).resolve().parents[2]


def _git(repo, *args, timeout=60):
    return subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True, timeout=timeout)


def commit(repo=None):
    """Short commit and its date, e.g. 'a1b2c3d 2026-12-19', or None outside a git copy."""
    try:
        res = _git(repo or repo_dir(), "log", "-1", "--format=%h %cs", timeout=10)
    except (OSError, subprocess.SubprocessError):
        return None
    return (res.stdout.strip() or None) if res.returncode == 0 else None


def _starts(repo):
    """The new code imports and the CLI answers. Catches a broken pull before the sender restarts on it."""
    try:
        res = subprocess.run([sys.executable, "-c", "import snowball_campaigns.agent, snowball_campaigns.cli"],
                             cwd=str(repo), capture_output=True, text=True, timeout=120)
    except (OSError, subprocess.SubprocessError):
        return False
    return res.returncode == 0


def _install(repo):
    try:
        res = subprocess.run(["sh", str(Path(repo) / "scripts" / "install.sh")], capture_output=True, text=True, timeout=900)
    except (OSError, subprocess.SubprocessError):
        return False
    return res.returncode == 0


def update(repo=None, starts=_starts, install=_install):
    """Fast-forward to origin/main if it's safe. Returns what happened; 'restart' means the code changed."""
    repo = Path(repo or repo_dir())
    if not (repo / ".git").exists():
        return {"skipped": "not a git copy"}
    if _git(repo, "rev-parse", "--abbrev-ref", "HEAD").stdout.strip() != BRANCH:
        return {"skipped": f"not on {BRANCH}"}
    if _git(repo, "status", "--porcelain", "--untracked-files=no").stdout.strip():
        return {"skipped": "local changes"}
    fetched = _git(repo, "fetch", "--quiet", "origin", BRANCH)
    if fetched.returncode:
        return {"skipped": "couldn't reach GitHub", "detail": fetched.stderr.strip()[-300:]}
    old = _git(repo, "rev-parse", "HEAD").stdout.strip()
    new = _git(repo, "rev-parse", f"origin/{BRANCH}").stdout.strip()
    if old == new:
        return {"current": old[:7]}
    if _git(repo, "merge-base", "--is-ancestor", "HEAD", f"origin/{BRANCH}").returncode:
        return {"skipped": "local commits"}
    changed = _git(repo, "diff", "--name-only", old, new, "--", *DEPENDENCY_FILES).stdout.split()
    if _git(repo, "merge", "--ff-only", "--quiet", f"origin/{BRANCH}").returncode:
        return {"skipped": "couldn't fast-forward"}
    if (not changed or install(repo)) and starts(repo):
        return {"updated": f"{old[:7]}..{new[:7]}", "reinstalled": bool(changed), "restart": True}
    # The tree was clean before the fast-forward, so going back only undoes it.
    _git(repo, "reset", "--hard", "--quiet", old)
    if changed:
        install(repo)
    return {"rolled_back": f"{new[:7]} didn't start; staying on {old[:7]}"}


def maybe_update(st, now, enabled=True):
    """update() at most once a day; the last check is kept in the sender's state."""
    if not enabled or now - st.get("update_checked", 0) < UPDATE_SECONDS:
        return None
    st["update_checked"] = now
    try:
        return update()
    except (OSError, subprocess.SubprocessError) as e:
        return {"skipped": f"update check failed: {e}"}
