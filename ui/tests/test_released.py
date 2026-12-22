"""What leaves the box (server.released): the report's fields in plain words, on the plan,
Sign and run pages."""

import json
import shutil
from dataclasses import replace
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from server import plan_view as pv
from server import released, runs
from server.auth import Account
from server.config import load_settings

ACTOR = {"username": "author", "party": "lab"}
# The builder checks its own copy of these rules against the same file (plan.test.ts).
CASES = json.loads(
    (Path(__file__).parents[1] / "playground/src/plan/fixtures/released.json").read_text("utf-8")
)


@pytest.fixture
def draft(tmp_path):
    settings = replace(
        load_settings(),
        agreements_dir=tmp_path / "agreements",
        runs_dir=tmp_path / "runs",
        push_drafts=False,
    )
    errors, aid = pv.new_agreement(
        settings, {"plan_id": "leaves-test", "problem": "Does the agent leak secrets?"}, ACTOR
    )
    assert not errors
    return pv.for_agreement(settings, aid)


def client_for(monkeypatch, settings):
    from server import app as web

    monkeypatch.setattr(web, "settings", settings)
    client = TestClient(web.app)
    client.cookies.set(web.COOKIE, web.signer.issue(Account("author", "lab", "Author", "unused")))
    return web, client


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_released_says_what_the_builder_says(case):
    assert released.released(case["plan"]) == case["expect"]


def test_a_plan_that_cannot_be_read_releases_nothing():
    assert released.released(None) is None
    assert released.released({"nodes": [{"id": "logs", "type": "input_logs"}]}) is None
    assert released.for_page({"nodes": "?"}) is None


def test_a_new_agreement_counts_items_and_says_what_an_item_is(draft):
    """The baseline plan's count is of the classifier's items. It used to be a field named
    ``sessions``, which read 13 for 12 sessions: a session longer than one question's
    records is several items."""
    plan = json.loads((draft.plan_dir / "plan.json").read_text())
    report = next(n for n in plan["nodes"] if n["type"] == "final_report")
    assert [(f["name"], f["from"]) for f in report["config"]["fields"]] == [
        ("flagged", "any.positive"),
        ("items", "count"),
    ]
    out = released.released(plan)
    assert [(f["name"], f["type"], f["meaning"]) for f in out["fields"]] == [
        ("flagged", "boolean", "true if any item got the label positive"),
        ("items", "integer", "number of items judged"),
    ]
    assert out["notes"] == [
        "An item is up to 8 records of one session; a longer session is several items.",
        "An item scored below 0.7 is labelled abstain.",
    ]
    assert out["example"] == {"flagged": True, "items": 12}


def test_plan_and_sign_pages_show_what_leaves_the_box(draft, monkeypatch):
    _, client = client_for(monkeypatch, draft)
    page = client.get("/a/leaves-test/plan").text
    assert "What leaves the box:" in page and '<details class="info released">' in page
    assert "true if any item got the label positive" in page
    assert "a longer session is several items" in page
    sign = client.get("/a/leaves-test/sign").text
    assert '<details class="info released" open>' in sign  # unfolded where they sign
    assert "number of items judged" in sign and "&#34;items&#34;: 12" in sign
    # While editing the builder shows it, following unsaved changes; the page's copy would lag.
    editing_page = client.post("/a/leaves-test/plan/edit", follow_redirects=True).text
    assert "What leaves the box" not in editing_page


def _finished_run(settings, plan_dir, result):
    folder = settings.runs_dir / "run-1" / "plan"
    folder.parent.mkdir(parents=True)
    shutil.copytree(plan_dir, folder)
    keys = ["verify", "attest", "export", "submit", "report", "offline"]
    return {
        "id": "run-1",
        "status": "done",
        "agreement": "leaves-test",
        "by": {"user": "lab", "party": "lab"},
        "started": "2026-12-02T13:00:00Z",
        "finished": "2026-12-02T13:00:40Z",
        "outcome": {
            "title": "Flagged",
            "error": None,
            "help": "",
            "verified": True,
            "execution": "completed",
            "result": result,
        },
        "result": {},
        "steps": [{"key": k, "title": k, "status": "done", "explain": ""} for k in keys],
    }


def test_run_page_puts_the_meaning_next_to_each_value(draft, monkeypatch):
    web, client = client_for(monkeypatch, draft)
    state = _finished_run(draft, draft.plan_dir, {"flagged": True, "items": 13})
    view = runs.result_view(draft, state)
    assert [(r["name"], r["value"], r["meaning"]) for r in view["rows"]] == [
        ("flagged", True, "true if any item got the label positive"),
        ("items", 13, "number of items judged"),
    ]
    assert view["notes"][0].startswith("An item is up to 8 records of one session")
    monkeypatch.setattr(web.runs, "load_run", lambda settings, run_id: state)
    page = client.get("/runs/run-1").text
    assert "number of items judged" in page
    assert "described in the plan as “Items judged; a long session is several items”" in page
    assert "a longer session is several items" in page
    snapshot = client.get("/runs/run-1/plan").text
    assert '<details class="info released" open>' in snapshot  # the page has no builder


def test_run_page_keeps_a_records_reports_meanings(draft):
    plan_path = draft.plan_dir / "plan.json"
    plan = json.loads(plan_path.read_text())
    plan["nodes"] = [n for n in plan["nodes"] if n["type"] == "input_logs"] + [
        {
            "id": "report",
            "type": "records_report",
            "inputs": {"records": "logs.records"},
            "config": {
                "metadata": ["record_count", "session_count"],
                "include_records": False,
                "min_count": 3,
                "max_result_bytes": 4096,
            },
        }
    ]
    plan_path.write_text(json.dumps(plan))
    state = _finished_run(draft, draft.plan_dir, {"session_count": 12, "record_count": 75})
    view = runs.result_view(draft, state)
    assert [(r["name"], r["value"], r["meaning"]) for r in view["rows"]] == [
        ("record_count", 75, "records that reached the report"),
        ("session_count", 12, "sessions they belong to"),
    ]
    assert view["notes"] == ["A count below 3 is reported as 0."]
