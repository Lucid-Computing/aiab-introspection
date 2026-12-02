import asyncio
import subprocess
import time

from server import deploystatus as ds
from server import publish
from server.config import load_settings


def test_key_summary_names_the_github_failure():
    info = {k: None for k in ("ui", "production", "box", "submitted", "pr", "check", "release")}
    label, tone, busy = ds._key_summary(info, False, "HTTP 401, token rejected for /x")
    assert "401" in label and "copy" in label
    assert tone == "bad" and not busy


def test_no_token_asks_github_nothing_and_says_nothing(monkeypatch):
    monkeypatch.setattr(ds, "_has_token", False)
    monkeypatch.setattr(ds, "_answers", {})

    async def boom(*args, **kwargs):
        raise AssertionError("GitHub was asked without a token")

    monkeypatch.setattr(ds, "_fetch", boom)
    settings = load_settings()
    keys = asyncio.run(ds.keys(settings, {"lab": "L", "auditor": "A"}, None))
    assert not keys["github"]
    for party, info in keys["parties"].items():
        assert info["label"] == "" and info["tone"] == "" and not info["busy"]
        assert info["ui"] == {"lab": "L", "auditor": "A"}[party]
    assert keys["ready"]


def test_production_trust_cached_reads_the_last_answer(monkeypatch):
    settings = load_settings()
    monkeypatch.setattr(ds, "_answers", {})
    assert ds.production_trust_cached(settings) is None
    key = (
        f"/repos/{settings.repo}/contents/static/aiab/baked/trust.json",
        (("ref", settings.deploy_base),),
        True,
    )
    ds._answers[key] = (time.monotonic(), '{"lab_key": "k"}')
    assert ds.production_trust_cached(settings) == {"lab_key": "k"}


def _git(*args, cwd):
    subprocess.run(
        ["git", "-c", "user.name=t", "-c", "user.email=t@x", *args],
        cwd=cwd,
        check=True,
        capture_output=True,
        text=True,
    )


def test_pull_now_says_why_it_did_not_move(tmp_path):
    origin = tmp_path / "origin"
    origin.mkdir()
    _git("init", "-q", "-b", "main", cwd=origin)
    _git("commit", "-q", "--allow-empty", "-m", "one", cwd=origin)
    copy = tmp_path / "copy"
    _git("clone", "-q", str(origin), str(copy), cwd=tmp_path)
    (copy / "note.txt").write_text("local\n")
    assert publish.pull_now(copy) is False
    assert "local change" in publish.last_pull["error"]
    status = publish.copy_status(copy)
    assert status["branch"] == "main" and status["dirty"] == 1

    (copy / "note.txt").unlink()
    _git("commit", "-q", "--allow-empty", "-m", "two", cwd=origin)
    assert publish.pull_now(copy) is True
    assert publish.last_pull["error"] is None
    assert publish.copy_status(copy)["behind"] == 0


def test_forget_keys_drops_only_the_key_related_answers(monkeypatch):
    monkeypatch.setattr(ds, "_answers", {})
    now = time.monotonic()
    ds._answers[("/repos/o/r/pulls", (), False)] = (now, [])
    ds._answers[("/repos/o/r/contents/static/aiab/baked/trust.json", (("ref", "p"),), True)] = (
        now,
        "{}",
    )
    ds._answers[("/repos/o/r/actions/runs", (("head_sha", "x"),), False)] = (now, {})
    ds._answers[("/repos/o/r/branches/p", (), False)] = (now, {})
    ds.forget_keys()
    assert list(ds._answers) == [("/repos/o/r/branches/p", (), False)]


def test_set_aside_stashes_local_changes_so_the_copy_can_catch_up(tmp_path):
    origin = tmp_path / "origin"
    origin.mkdir()
    _git("init", "-q", "-b", "main", cwd=origin)
    (origin / "a.txt").write_text("one\n")
    _git("add", "a.txt", cwd=origin)
    _git("commit", "-q", "-m", "one", cwd=origin)
    copy = tmp_path / "copy"
    _git("clone", "-q", str(origin), str(copy), cwd=tmp_path)
    (copy / "a.txt").write_text("edited\n")
    (copy / "new.txt").write_text("untracked\n")
    assert publish.copy_status(copy)["changes"] == ["M a.txt", "?? new.txt"]
    note = publish.set_aside(copy)
    assert "set aside" in note or "Saved" in note
    assert publish.copy_status(copy)["dirty"] == 0
    assert (copy / "a.txt").read_text() == "one\n" and not (copy / "new.txt").exists()
    assert (
        "set aside by the agreement UI"
        in subprocess.run(["git", "stash", "list"], cwd=copy, capture_output=True, text=True).stdout
    )
