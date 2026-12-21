"""Daily self-update: fast-forward a clean copy, skip anything with local work, roll back if it won't start."""
import subprocess
from pathlib import Path

from snowball_campaigns import update


def git(repo, *args):
    return subprocess.run(["git", "-C", str(repo), *args], check=True, capture_output=True, text=True).stdout.strip()


def setup(tmp_path):
    """origin (bare) and a clone of it on main, like a user's ~/.snowball-campaigns."""
    origin, work, mine = tmp_path / "origin.git", tmp_path / "work", tmp_path / "mine"
    subprocess.run(["git", "init", "--bare", "-b", "main", str(origin)], check=True, capture_output=True)
    subprocess.run(["git", "clone", "-q", str(origin), str(work)], check=True)
    for r in (work,):
        git(r, "config", "user.email", "t@example.com")
        git(r, "config", "user.name", "t")
        git(r, "checkout", "-q", "-b", "main")
    (work / "a.txt").write_text("1")
    (work / "pyproject.toml").write_text("[project]\n")
    git(work, "add", ".")
    git(work, "commit", "-qm", "one")
    git(work, "push", "-q", "origin", "main")
    subprocess.run(["git", "clone", "-q", str(origin), str(mine)], check=True)
    git(mine, "config", "user.email", "m@example.com")
    git(mine, "config", "user.name", "m")
    return work, mine


def publish(work, name="a.txt", text="2"):
    (work / name).write_text(text)
    git(work, "commit", "-qam", f"change {name}")
    git(work, "push", "-q", "origin", "main")
    return git(work, "rev-parse", "HEAD")


def no_install(_):
    raise AssertionError("should not reinstall")


def test_fast_forwards_and_asks_for_restart(tmp_path):
    work, mine = setup(tmp_path)
    new = publish(work)
    out = update.update(mine, starts=lambda _: True, install=no_install)
    assert out["restart"] and not out["reinstalled"]
    assert git(mine, "rev-parse", "HEAD") == new


def test_already_current(tmp_path):
    _, mine = setup(tmp_path)
    assert "current" in update.update(mine, starts=lambda _: True, install=no_install)


def test_leaves_local_edits_and_commits_alone(tmp_path):
    work, mine = setup(tmp_path)
    publish(work)
    (mine / "a.txt").write_text("my edit")
    assert update.update(mine, starts=lambda _: True, install=no_install) == {"skipped": "local changes"}
    git(mine, "commit", "-qam", "mine")
    before = git(mine, "rev-parse", "HEAD")
    assert update.update(mine, starts=lambda _: True, install=no_install) == {"skipped": "local commits"}
    assert git(mine, "rev-parse", "HEAD") == before


def test_rolls_back_when_new_code_wont_start(tmp_path):
    work, mine = setup(tmp_path)
    old = git(mine, "rev-parse", "HEAD")
    publish(work)
    out = update.update(mine, starts=lambda _: False, install=no_install)
    assert "rolled_back" in out and not out.get("restart")
    assert git(mine, "rev-parse", "HEAD") == old
    assert (mine / "a.txt").read_text() == "1"


def test_reinstalls_only_when_dependencies_change(tmp_path):
    work, mine = setup(tmp_path)
    publish(work, "pyproject.toml", "[project]\nname='x'\n")
    ran = []
    out = update.update(mine, starts=lambda _: True, install=lambda r: ran.append(r) or True)
    assert out["reinstalled"] and out["restart"] and len(ran) == 1


def test_failed_reinstall_rolls_back_and_reinstalls_old(tmp_path):
    work, mine = setup(tmp_path)
    old = git(mine, "rev-parse", "HEAD")
    publish(work, "pyproject.toml", "[project]\nname='x'\n")
    ran = []
    out = update.update(mine, starts=lambda _: True, install=lambda r: ran.append(git(r, "rev-parse", "HEAD")) or False)
    assert "rolled_back" in out
    assert git(mine, "rev-parse", "HEAD") == old and ran[-1] == old


def test_other_branch_is_left_alone(tmp_path):
    work, mine = setup(tmp_path)
    publish(work)
    git(mine, "checkout", "-qb", "experiment")
    assert update.update(mine, starts=lambda _: True, install=no_install) == {"skipped": "not on main"}


def test_checks_at_most_once_a_day(monkeypatch):
    calls = []
    monkeypatch.setattr(update, "update", lambda: calls.append(1) or {"current": "abc"})
    st = {}
    assert update.maybe_update(st, 1_000_000) == {"current": "abc"}
    assert update.maybe_update(st, 1_000_000 + 3600) is None
    assert update.maybe_update(st, 1_000_000 + update.UPDATE_SECONDS) == {"current": "abc"}
    assert update.maybe_update({}, 1_000_000, enabled=False) is None
    assert len(calls) == 2


def test_kit_only_leaves_out_the_app_code_and_stays_clean(tmp_path):
    repo = tmp_path / "kit"
    for f in ("src/a.py", "skills/s/SKILL.md", "web/app.ts", "sql/schema.sql", "README.md"):
        (repo / f).parent.mkdir(parents=True, exist_ok=True)
        (repo / f).write_text("x\n")
    run = lambda *a: subprocess.run(["git", "-C", str(repo), *a], check=True, capture_output=True, text=True)
    run("init", "-q", "-b", "main")
    run("-c", "user.email=a@example.com", "-c", "user.name=A", "add", "-A")
    run("-c", "user.email=a@example.com", "-c", "user.name=A", "commit", "-q", "-m", "init")
    script = Path(__file__).resolve().parents[1] / "scripts" / "kit-only.sh"
    subprocess.run(["sh", str(script), str(repo)], check=True)
    assert not (repo / "web").exists() and not (repo / "sql").exists()
    assert (repo / "src/a.py").exists() and (repo / "skills/s/SKILL.md").exists() and (repo / "README.md").exists()
    # A trimmed copy reads as clean, so the daily update still runs on it.
    assert run("status", "--porcelain", "--untracked-files=no").stdout == ""
    subprocess.run(["sh", str(script), str(repo)], check=True)  # safe to run again


def test_kit_only_never_trims_a_copy_with_app_work(tmp_path):
    repo = tmp_path / "full"
    for f in ("src/a.py", "web/app.ts", "sql/schema.sql"):
        (repo / f).parent.mkdir(parents=True, exist_ok=True)
        (repo / f).write_text("x\n")
    run = lambda *a: subprocess.run(["git", "-C", str(repo), *a], check=True, capture_output=True, text=True)
    run("init", "-q", "-b", "main")
    run("-c", "user.email=a@example.com", "-c", "user.name=A", "add", "-A")
    run("-c", "user.email=a@example.com", "-c", "user.name=A", "commit", "-q", "-m", "init")
    script = Path(__file__).resolve().parents[1] / "scripts" / "kit-only.sh"
    (repo / "web/app.ts").write_text("edited\n")  # unsaved app work
    subprocess.run(["sh", str(script), str(repo)], check=True, capture_output=True)
    assert (repo / "web/app.ts").read_text() == "edited\n" and (repo / "sql/schema.sql").exists()
    run("checkout", "--", "web/app.ts")
    (repo / "web/node_modules").mkdir()  # the app's packages are installed here
    subprocess.run(["sh", str(script), str(repo)], check=True, capture_output=True)
    assert (repo / "web/app.ts").exists() and (repo / "sql/schema.sql").exists()
