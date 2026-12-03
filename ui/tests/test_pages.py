"""Every page renders with one agreement on disk and no deploy slot, box or GitHub."""

import json
import re
import shutil
from dataclasses import replace

import pytest
from fastapi.testclient import TestClient

from server import app as ui
from server import deploystatus
from server.config import REPO_ROOT, load_settings, log_sources_from_env

LAB = {"username": "lab", "party": "lab", "display_name": "Lab"}
FIXTURE = REPO_ROOT / "static/tests/fixtures/graph-plan"


@pytest.fixture
def client(tmp_path, monkeypatch):
    agreements = tmp_path / "agreements"
    shutil.copytree(FIXTURE, agreements / "bio", ignore=shutil.ignore_patterns("trust.json"))
    settings = replace(
        load_settings(),
        agreements_dir=agreements,
        trust_file=FIXTURE / "trust.json",
        trust_follows_production=False,
        box_url=None,
        runs_dir=tmp_path / "runs",
        logs_dir=tmp_path / "logs",
        log_sources=log_sources_from_env({"AIAB_LOG_KEY": "p", "AIAB_PROXY_KEY": "t"}),
        release_file=REPO_ROOT / "static/deploy/tinfoil/audit/release.json",
        demo_keys_dir=tmp_path / "keys",
    )
    monkeypatch.setattr(ui, "settings", settings)
    monkeypatch.setattr(ui, "user_of", lambda request: LAB)

    async def no_github(_settings):
        return None

    monkeypatch.setattr(deploystatus, "production_trust", no_github)
    return TestClient(ui.app, follow_redirects=False)


@pytest.mark.parametrize(
    "path",
    [
        "/how",
        "/agreements",
        "/agreements/new",
        "/runs",
        "/runs?agreement=bio",
        "/a/bio/plan",
        "/a/bio/sign",
    ],
)
def test_page_renders(client, path):
    response = client.get(path)
    assert response.status_code == 200, response.text[-500:]


def test_runs_page_offers_the_signed_agreement_and_names_what_is_missing(client):
    html = client.get("/runs").text
    # The agreement is picked from a dropdown; the chosen one is selected.
    assert '<select name="agreement" aria-label="Agreement" onchange="this.form.submit()">' in html
    assert '<option value="bio" selected>' in html
    assert "Plan to send" in html and "Start the run" in html
    assert "Left out" not in html and "See them on Logs" not in html
    assert "sha256:9b16420a35b9eea517ef88e6715726425d20387967ea40ff7e22f401cc2fcc9e" in html
    assert "lab.token in" in html  # the demo keys are missing, so the run is off


def test_legacy_routes_go_to_agreements(client):
    assert client.get("/plan").headers["location"] == "/agreements"
    assert client.get("/deployed").status_code == 404
    assert client.post("/a/bio/deploy").status_code == 404


def test_run_refuses_without_an_agreement(client):
    response = client.post("/runs/start", data={"session": "x"})
    assert response.status_code == 303 and "Pick%20an%20agreement" in response.headers["location"]


def _record(who, text, session="shared"):
    import json

    return (
        json.dumps(
            {
                "id": f"{who}-1",
                "time": 1_700_000_000.0,
                "who": who,
                "path": "/v1/messages",
                "request_headers": {"x-claude-code-session-id": session},
                "request_raw": {
                    "text": json.dumps(
                        {"model": "m", "messages": [{"role": "user", "content": text}]}
                    )
                },
                "response_raw": {"text": "{}"},
            }
        )
        + "\n"
    )


def test_runs_page_and_run_start_follow_the_chosen_log_source(client, tmp_path, monkeypatch):
    """Prod and dev can hold a session with the same id: the Runs page lists the chosen
    source's sessions and a run started from it sends that source's records."""
    logs = tmp_path / "logs"
    for who in ("prod", "dev"):
        (logs / who).mkdir(parents=True)
        (logs / who / "live.jsonl").write_text(_record(f"{who}-user", f"{who} prompt"))

    # An agreement that names no session sends none: the page says so.
    page = client.get("/runs?agreement=bio").text
    assert "names no session" in page and 'name="session"' not in page
    named = {"shared"}
    monkeypatch.setattr(ui.runs, "plan_sessions", lambda folder: named)

    page = client.get("/runs?agreement=bio").text  # default: Dev Agent Logs
    assert 'name="logs" value="dev"' in page and 'name="logs" value="prod"' not in page
    assert 'class="srcsel"' not in page  # the log is the agreement's choice, not the page's
    page = client.get("/runs?agreement=bio&logs=prod").text
    assert 'name="logs" value="prod"' in page and 'name="logs" value="dev"' not in page

    started = {}

    async def ready(_folder):
        return {"ok": True, "missing": [], "release": None, "plan_digest": "x"}

    def fake_start(settings, user, agreement, folder, records, label=None, sent=None):
        # The run's records come as a file, one a line, which the run takes for its own.
        lines = records.read_text().splitlines()
        started.update(records=[json.loads(line) for line in lines], label=label)
        return "run-1"

    monkeypatch.setattr(ui, "_run_preflight", ready)
    monkeypatch.setattr(ui.runs, "start_run", fake_start)
    monkeypatch.setattr(ui.pv, "record_change", lambda *a, **k: None)

    # And a start is refused when no session is named.
    named.clear()
    response = client.post(
        "/runs/start", data={"agreement": "bio", "logs": "prod", "session": "shared"}
    )
    assert "names%20no%20session" in response.headers["location"] and not started
    named.add("shared")
    response = client.post(
        "/runs/start", data={"agreement": "bio", "logs": "prod", "session": "shared"}
    )
    assert response.status_code == 303 and response.headers["location"] == "/runs/run-1"
    # The chosen source's records come first. A session named by the agreement is sent from
    # every source that holds one of that id, so the other's follow.
    assert [r["content"] for r in started["records"]] == ["prod prompt", "dev prompt"]
    assert "from Prod Agent Logs" in started["label"]
    response = client.post("/runs/start", data={"agreement": "bio", "session": "shared"})
    assert [r["content"] for r in started["records"]] == ["dev prompt", "prod prompt"]
    assert "from Dev Agent Logs" in started["label"]

    # The builder is told each session's size and the most a run can send.
    listing = client.get("/logs/sessions.json?logs=prod").json()
    assert listing["limit"] == 50 << 20 and listing["sessions"][0]["bytes"] > 0

    # Over the most a run may send (sizes change after an agreement is signed): a start is
    # refused and nothing of it is left in the runs folder.
    small = replace(ui.settings, max_send_mb=0.00001)  # about 10 bytes
    monkeypatch.setattr(ui, "settings", small)
    assert ui._named_bytes({"shared"}) > 10
    started.clear()
    response = client.post(
        "/runs/start", data={"agreement": "bio", "logs": "prod", "session": "shared"}
    )
    assert "run%20can%20send" in response.headers["location"].replace("+", "%20")
    assert not started and not list(small.runs_dir.glob(".incoming-*"))


def test_a_plant_session_is_sent_to_the_box_as_the_plant_wrote_it(client, tmp_path, monkeypatch):
    export = tmp_path / "plant" / "run-1" / "records"
    export.mkdir(parents=True)
    rows = [
        {
            "stream": "proxy",
            "batch": 0,
            "offset": i,
            "agent_id": "agt-1",
            "session_id": "s1",
            "ts": f"2026-01-01T10:0{i}:00Z",
            "kind": kind,
            "content": f"text {i}",
        }
        for i, kind in enumerate(["request", "tool_call", "tool_result", "response"])
    ]
    (export / "s1.jsonl").write_text("".join(json.dumps(r) + "\n" for r in rows))
    env = {"AIAB_PROXY_KEY": "t", "AIAB_PLANT_EXPORT": str(tmp_path / "plant")}
    monkeypatch.setattr(ui, "settings", replace(ui.settings, log_sources=log_sources_from_env(env)))
    started = {}

    async def ready(_folder):
        return {"ok": True, "missing": [], "release": None, "plan_digest": "x"}

    def fake_start(settings, user, agreement, folder, records, label=None, sent=None):
        # The run's records come as a file, one a line, which the run takes for its own.
        lines = records.read_text().splitlines()
        started.update(records=[json.loads(line) for line in lines], label=label)
        return "run-1"

    monkeypatch.setattr(ui, "_run_preflight", ready)
    monkeypatch.setattr(ui.runs, "start_run", fake_start)
    monkeypatch.setattr(ui.pv, "record_change", lambda *a, **k: None)
    monkeypatch.setattr(ui.runs, "plan_sessions", lambda folder: {"s1"})
    assert 'name="logs" value="plant"' in client.get("/runs?agreement=bio&logs=plant").text
    response = client.post(
        "/runs/start", data={"agreement": "bio", "logs": "plant", "session": "s1"}
    )
    assert response.status_code == 303
    assert started["records"] == rows and "from Plant Logs, 4 records" in started["label"]


def test_sign_page_is_two_things_per_party_sign_and_the_root_key(client, tmp_path):
    (tmp_path / "agreements/bio/signatures/lab.sig").unlink()  # the fixture is already signed
    html = client.get("/a/bio/sign").text
    assert '<script src="/assets/sign.js" defer></script>' in html
    assert 'class="browser-key" data-party="lab" data-digest="sha256:' in html
    assert "Set up signing" in html and "Use this key file" not in html  # no terminal needed
    assert 'id="key-form-lab"' in html and "Submit root key" in html
    # The card hides buttons with the hidden attribute, which .btn's display would override.
    css = (REPO_ROOT / "ui/assets/aiab.css").read_text()
    assert ".browser-key [hidden] { display: none !important; }" in css
    # No pasted signatures and no commands on the page; the upload route itself stays.
    # The browser's own Sign posts through a hidden form; nothing to paste, no commands.
    assert 'id="upload-form-lab" method="post" action="/a/bio/sign/upload" hidden' in html
    assert 'id="sig-lab"' in html and 'id="cert-lab"' in html and "openssl" not in html
    assert "sign_digest.py" not in html
    assert 'data-party="auditor"' not in html  # only your own party's card has the key block


def test_started_run_records_and_links_the_plan_version_it_sent(client, tmp_path, monkeypatch):
    """A flag must be traceable to the wiring that produced it: the run records the digest
    of the copy it sends, and its page links to that copy, read only."""
    monkeypatch.setattr(ui.runs, "_execute", lambda *a: None)  # no CLI, no box
    settings = ui.settings
    digest = ui.runs.preflight(settings, tmp_path / "agreements/bio")["plan_digest"]
    assert digest
    run_id = ui.runs.start_run(
        settings, LAB, "bio", tmp_path / "agreements/bio", [{"content": "hello"}]
    )
    state = json.loads((settings.runs_dir / run_id / "state.json").read_text())
    assert state["plan"] == {
        "agreement": "bio",
        "digest": digest,
        "signed": True,
        "checked": "at start",
    }

    # Editing the agreement afterwards does not change what the run points at.
    plan = tmp_path / "agreements/bio/plan.json"
    plan.write_text(plan.read_text().replace('"title"', '"title" ', 1))

    page = client.get(f"/runs/{run_id}").text
    assert f'href="/runs/{run_id}/plan"' in page
    assert digest[7:19] in page and "signed by both parties" in page
    listing = client.get("/runs").text
    assert f'href="/runs/{run_id}/plan"' in listing

    snapshot = client.get(f"/runs/{run_id}/plan")
    assert snapshot.status_code == 200, snapshot.text[-500:]
    assert digest in snapshot.text and "Read only" in snapshot.text
    assert "/plan/edit" not in snapshot.text and "/sign" not in snapshot.text
    assert "audit-plan-playground" not in snapshot.text
    assert client.get("/runs/20260101T000000Z-abcdef/plan").status_code == 303


def test_past_runs_are_filtered_and_paged(client, tmp_path, monkeypatch):
    """Past runs come 20 to a page, newest first; the search box narrows them and the pager
    keeps the agreement and the filters."""
    monkeypatch.setattr(ui.runs, "_execute", lambda *a: None)  # no CLI, no box
    for i in range(25):
        ui.runs.start_run(
            ui.settings,
            LAB,
            "bio",
            tmp_path / "agreements/bio",
            [{"content": "hello"}],
            label="benign session" if i < 3 else f"session {i}",
        )
    rows = 'class="btn btn--ghost btn--sm" href="/runs/'
    page = client.get("/runs?agreement=bio").text
    assert page.count(rows) == 20 and "page 1 of 2 · 25 runs" in page
    assert 'href="/runs?rpage=2&amp;agreement=bio&amp;logs=' in page
    assert client.get("/runs?agreement=bio&rpage=2").text.count(rows) == 5

    found = client.get("/runs?agreement=bio&rq=BENIGN").text
    assert found.count(rows) == 3 and "logs-pager" not in found
    assert client.get("/runs?rby=nobody").text.count(rows) == 0
    assert "No run matches." in client.get("/runs?rq=zzz").text


def test_sign_is_one_step_from_the_plan_and_the_list_and_the_sign_screen_is_the_fallback(
    client, tmp_path
):
    """Sign on the plan and agreements pages signs in the browser when its key is trusted;
    only a browser that is not set up lands on the Sign screen, told what is missing."""
    (tmp_path / "agreements/bio/signatures/lab.sig").unlink()  # the fixture is already signed
    plan = client.get("/a/bio/plan").text
    assert '<script src="/assets/sign.js" defer></script>' in plan
    assert 'quick-sign" href="/a/bio/sign" data-party="lab" data-digest="sha256:' in plan
    assert 'data-upload="/a/bio/sign/upload" data-next="/a/bio/plan"' in plan
    assert "Waiting for the lab · Signed by the auditor." in plan
    assert 'href="/a/bio/plan/bundle.zip" download>plan.zip</a> · the plan files' in plan
    assert "Keys and signatures" not in plan
    listing = client.get("/agreements").text
    assert '<script src="/assets/sign.js" defer></script>' in listing
    assert 'quick-sign" href="/a/bio/sign" data-party="lab"' in listing
    assert 'data-upload="/a/bio/sign/upload" data-next="/agreements"' in listing
    assert 'aria-label="Waiting for the lab"' in listing
    assert 'aria-label="Signed by the auditor"' in listing
    assert 'disabled title="needs both signatures">Run' in listing
    assert '<code class="hash" title="sha256:' in listing
    fallback = client.get("/a/bio/sign?why=none").text
    assert "Signing is not set up in this browser yet" in fallback
    assert "cannot make Ed25519 keys" in client.get("/a/bio/sign?why=unsupported").text


def test_a_signed_plan_offers_re_sign_and_signature_actions_return_to_the_button_page(
    client,
):
    plan = client.get("/a/bio/plan").text
    assert 'action="/a/bio/sign/remove"' in plan and 'name="next" value="/a/bio/plan"' in plan
    assert "quick-sign" not in plan and "Signed by the lab · Signed by the auditor." in plan
    assert 'title="You signed this version">Signed</a>' in client.get("/agreements").text

    removed = client.post("/a/bio/sign/remove", data={"party": "lab", "next": "/a/bio/plan"})
    assert removed.status_code == 303
    assert removed.headers["location"].startswith("/a/bio/plan?msg=")
    # A problem always shows on the Sign screen, whatever page the button was on.
    bad = client.post(
        "/a/bio/sign/upload",
        data={"party": "lab", "signature": "not a signature", "next": "/a/bio/plan"},
    )
    assert bad.headers["location"].startswith("/a/bio/sign?err=")
    # Only a path on this site is a return target.
    assert ui._sign_next("bio", "https://example.com/") == "/a/bio/sign"
    assert ui._sign_next("bio", "//example.com/") == "/a/bio/sign"
    assert ui._sign_next("bio", "") == "/a/bio/sign"


def test_in_edit_mode_sign_goes_to_the_sign_screen_because_the_builder_saves_in_its_frame(
    client, tmp_path
):
    (tmp_path / "agreements/bio/signatures/lab.sig").unlink()
    assert client.post("/a/bio/plan/edit", data={"next": "/a/bio/plan"}).status_code == 303
    plan = client.get("/a/bio/plan?edit=1").text
    assert "quick-sign" not in plan and 'href="/a/bio/sign">Sign</a>' in plan
    ui.editing.clear("bio")


def test_a_new_agreement_can_copy_another_plan(client, tmp_path):
    """ "Copy from" takes the plan only: the nodes as they were, a new name, no auditor
    signature and a history that starts with the copy."""
    bio = json.loads((tmp_path / "agreements/bio/plan.json").read_text())
    page = client.get("/agreements/new").text
    assert 'name="copy_from"' in page and '<option value="bio"' in page
    response = client.post(
        "/agreements/new",
        data={
            "plan_id": "bio-copy",
            "problem": "same question",
            "source": "copy",
            "copy_from": "bio",
        },
        follow_redirects=False,
    )
    assert response.status_code == 303, response.text[-300:]
    copy = json.loads((tmp_path / "agreements/bio-copy/plan.json").read_text())
    assert copy["nodes"] == bio["nodes"] and copy["plan_id"] == "bio-copy"
    assert copy["description"] == "same question"
    assert not (tmp_path / "agreements/bio-copy/signatures/auditor.sig").exists()
    assert "copied from bio" in (tmp_path / "agreements/bio-copy/history.jsonl").read_text()
    refused = client.post(
        "/agreements/new",
        data={"plan_id": "x2", "problem": "q", "source": "copy", "copy_from": "nope"},
    )
    assert "copy from: pick an existing agreement" in refused.text


def test_a_run_reads_the_log_source_the_input_filter_names(client, tmp_path, monkeypatch):
    """When the agreement's Log Source names one of the server's log sources, the Runs page
    offers no selector and a run reads that source, whatever the form says."""
    import server.app as ui

    plan_file = tmp_path / "agreements/bio/plan.json"
    plan = json.loads(plan_file.read_text())
    source = next(n for n in plan["nodes"] if n["type"] == "input_logs")["config"]
    source["source"] = "prod"
    source["filter"]["sessions"] = ["shared"]
    plan_file.write_text(json.dumps(plan))
    # Only prod holds the session named: one of the same id in dev would be sent as well.
    logs = tmp_path / "logs"
    (logs / "prod").mkdir(parents=True, exist_ok=True)
    (logs / "prod" / "live.jsonl").write_text(_record("prod-user", "prod prompt"))
    # The edit above broke the signatures; Start the run shows only for a runnable agreement.
    monkeypatch.setattr(ui, "_runnable", lambda rows: rows)
    page = client.get("/runs?agreement=bio&logs=dev").text
    assert 'name="logs" value="prod"' in page and 'name="logs" value="dev"' not in page
    assert 'class="srcsel"' not in page
    started = {}

    async def ready(_folder):
        return {"ok": True, "missing": [], "release": None, "plan_digest": "x"}

    def fake_start(settings, user, agreement, folder, records, label=None, sent=None):
        # The run's records come as a file, one a line, which the run takes for its own.
        lines = records.read_text().splitlines()
        started.update(records=[json.loads(line) for line in lines], label=label)
        return "run-1"

    monkeypatch.setattr(ui, "_run_preflight", ready)
    monkeypatch.setattr(ui.runs, "start_run", fake_start)
    monkeypatch.setattr(ui.pv, "record_change", lambda *a, **k: None)
    client.post("/runs/start", data={"agreement": "bio", "logs": "dev", "session": "shared"})
    assert [r["content"] for r in started["records"]] == ["prod prompt"]


def test_the_input_filter_can_name_sessions_and_the_runs_page_follows(client, tmp_path):
    """Sessions named in the agreement's Log Source are the only ones a run takes; the
    builder reads the list of sessions from /logs/sessions.json."""
    logs = tmp_path / "logs" / "dev"
    logs.mkdir(parents=True, exist_ok=True)
    (logs / "live.jsonl").write_text(_record("dev-user", "dev prompt"))
    listing = client.get("/logs/sessions.json?logs=dev").json()
    assert listing["source"] == "dev" and len(listing["sessions"]) == 1
    session = listing["sessions"][0]
    assert session["records"] >= 1 and "prompt" not in json.dumps(listing)

    plan_file = tmp_path / "agreements/bio/plan.json"
    plan = json.loads(plan_file.read_text())
    source = next(n for n in plan["nodes"] if n["type"] == "input_logs")
    source["config"]["filter"]["sessions"] = ["some-other-session"]
    plan_file.write_text(json.dumps(plan))
    import server.runs as runs_module

    assert runs_module.plan_sessions(tmp_path / "agreements/bio") == {"some-other-session"}


def test_a_logged_out_button_press_comes_back_to_a_page_not_to_the_button(client, monkeypatch):
    """After the session ends, pressing a button goes to the login page and then back to the
    page the button was on. The button's own address takes only a form post, so returning
    there with a GET would answer Method Not Allowed."""
    monkeypatch.setattr(ui, "user_of", lambda request: None)  # the session has ended
    r = client.post(
        "/a/bio/plan/edit",
        headers={"referer": "http://testserver/a/bio/plan"},
        follow_redirects=False,
    )
    assert r.headers["location"] == "/login?next=/a/bio/plan"
    r = client.post("/a/bio/plan/edit", follow_redirects=False)
    assert r.headers["location"] == "/login?next=/agreements"
    elsewhere = {"referer": "https://evil.example/a/bio/plan"}
    r = client.post("/a/bio/plan/edit", headers=elsewhere, follow_redirects=False)
    assert r.headers["location"] == "/login?next=/agreements"
    assert client.get("/runs", follow_redirects=False).headers["location"] == "/login?next=/runs"


def test_a_button_address_opened_as_a_page_goes_to_its_page(client):
    def to(path):
        return client.get(path, follow_redirects=False).headers.get("location")

    assert to("/a/bio/plan/edit") == "/a/bio/plan"
    assert to("/a/bio/sign/upload") == "/a/bio/sign"
    assert to("/a/bio/delete") == "/a/bio/plan"
    assert to("/runs/start").startswith("/runs")  # an existing page route takes it
    assert to("/agreements/nothing/here") is None  # a page that does not exist is still a 404


def test_an_auditor_sees_only_the_sessions_sent_as_them(client, tmp_path, monkeypatch):
    """The lab sees every session of an agent log. An auditor sees only the sessions whose
    sender is their username, or a name AIAB_LOG_OWNERS gives them: on the Logs page, in
    the session picker, on the Runs page, and a run cannot be started on the others."""
    logs = tmp_path / "logs" / "dev"
    logs.mkdir(parents=True)
    (logs / "live.jsonl").write_text(
        _record("dev-user", "dev prompt", "s-dev") + _record("auditor1", "my prompt", "s-mine")
    )
    assert len(client.get("/logs/sessions.json?logs=dev").json()["sessions"]) == 2  # the lab
    lab_page = client.get("/logs?logs=dev").text
    assert 'name="who"' in lab_page and "sent as" not in lab_page

    auditor = {"username": "Auditor1", "party": "auditor", "display_name": "Auditor 1"}
    monkeypatch.setattr(ui, "user_of", lambda request: auditor)
    listing = client.get("/logs/sessions.json?logs=dev").json()["sessions"]
    assert [s["who"] for s in listing] == ["auditor1"]
    page = client.get("/logs?logs=dev").text
    assert "s-mine" in page and "s-dev" not in page and "dev-user" not in page
    assert 'name="who"' not in page and "1 requests on disk, sent as auditor1" in page
    assert "dev prompt" not in client.get("/logs?logs=dev&session=s-dev").text
    # The agreement names both sessions: a run sends the ones named, and of those an
    # auditor only their own.
    monkeypatch.setattr(ui.runs, "plan_sessions", lambda folder: {"s-dev", "s-mine"})
    runs_page = client.get("/runs?agreement=bio&logs=dev").text
    assert 'value="s-mine"' in runs_page and "s-dev" not in runs_page

    started = {}

    async def ready(_folder):
        return {"ok": True, "missing": [], "release": None, "plan_digest": "x"}

    def fake_start(settings, user, agreement, folder, records, label=None, sent=None):
        # The run's records come as a file, one a line.
        started.update(records=[json.loads(x) for x in records.read_text().splitlines()])
        return "run-1"

    monkeypatch.setattr(ui, "_run_preflight", ready)
    monkeypatch.setattr(ui.runs, "start_run", fake_start)
    monkeypatch.setattr(ui.pv, "record_change", lambda *a, **k: None)
    response = client.post(
        "/runs/start", data={"agreement": "bio", "logs": "dev", "session": "s-dev"}
    )
    assert response.status_code == 303 and not started
    client.post("/runs/start", data={"agreement": "bio", "logs": "dev", "session": "s-mine"})
    assert [r["content"] for r in started["records"]] == ["my prompt"]

    owners = replace(ui.settings, log_owners={"auditor1": ("dev-user",)})
    monkeypatch.setattr(ui, "settings", owners)
    assert len(client.get("/logs/sessions.json?logs=dev").json()["sessions"]) == 2


def test_log_owners_come_from_the_environment():
    from server.config import log_owners_from_env

    env = {"AIAB_LOG_OWNERS": "auditor1=tester+alex-test3, Auditor2=caleb,broken,=x,y="}
    assert log_owners_from_env(env) == {
        "auditor1": ("tester", "alex-test3"),
        "auditor2": ("caleb",),
    }
    assert log_owners_from_env({}) == {}


def test_the_header_links_run_from_how_it_works_to_runs(client):
    html = client.get("/runs").text
    links = [
        '<a class="nav-link " href="/how">How it works</a>',
        '<a class="nav-link " href="/logs">Logs</a>',
        '<a class="nav-link " href="/agreements">Agreements</a>',
        '<a class="nav-link active" href="/runs">Runs</a>',
    ]
    at = [html.index(link) for link in links]
    assert at == sorted(at)


def test_editing_puts_save_before_sign_and_loads_the_leave_guard(client, tmp_path):
    """While editing, the plan page's Save button drives the builder frame (plan.js) and
    leaving with unsaved changes asks first; the frame itself shows no Save button."""
    (tmp_path / "agreements/bio/signatures/lab.sig").unlink()
    (tmp_path / "agreements/bio/signatures/auditor.sig").unlink()
    page = client.post("/a/bio/plan/edit", follow_redirects=True).text
    assert '<script src="/assets/plan.js?v=' in page
    save = page.index('<button class="btn btn--primary" id="plan-save" disabled>Save</button>')
    sign = page.index('<a class="btn btn--primary" href="/a/bio/sign">Sign</a>')
    assert save < sign
    assert 'id="plan-save-note" role="status"' in page
    assert client.get("/assets/plan.js").status_code == 200


def _run_state(status):
    first = "running" if status == "running" else "done"
    keys = ["verify", "attest", "export", "submit", "report", "offline"]
    return {
        "id": "run-1",
        "status": status,
        "agreement": "bio",
        "by": {"user": "lab", "party": "lab"},
        "started": "2026-12-02T13:00:00",
        "outcome": {"title": "Running", "error": None, "help": "", "verified": False},
        "result": {},
        "steps": [
            {"key": k, "title": k, "status": first if i == 0 else "waiting", "explain": ""}
            for i, k in enumerate(keys)
        ],
    }


def test_a_running_run_updates_in_place_instead_of_reloading(client, monkeypatch):
    """A page that changes by itself says how often (a live meta) and live.js swaps only
    what changed. No page reloads itself with a meta refresh, which flashed the page and
    closed every open fold."""
    monkeypatch.setattr(ui.runs, "load_run", lambda settings, run_id: _run_state("running"))
    monkeypatch.setattr(ui.runs, "result_view", lambda settings, state: None)
    monkeypatch.setattr(ui.runs, "run_counts", lambda settings, state: None)
    page = client.get("/runs/run-1").text
    assert '<meta name="live" content="3">' in page and "http-equiv" not in page
    assert "/assets/live.js" in page and "this page updates itself" in page
    monkeypatch.setattr(ui.runs, "load_run", lambda settings, run_id: _run_state("done"))
    assert 'name="live"' not in client.get("/runs/run-1").text
    templates = REPO_ROOT / "ui/server/templates"
    assert not [p.name for p in templates.glob("*.html") if "http-equiv" in p.read_text()]
    assert client.get("/assets/live.js").status_code == 200


def test_how_it_works_follows_the_post_and_shows_its_drawings(client):
    page = client.get("/how").text
    headings = re.findall(r"<h2>(.*?)</h2>", page)
    assert headings == [
        "The problem",
        "The idea",
        "Three parts",
        "Five steps",
        "1. Attestation",
        "2. Making the plan",
        "3. Signing the plan",
        "4. Sending the plan and the logs",
        "5. Running the audit and the report",
        "What it does not prove",
        "Giving feedback to us",
    ]
    figures = re.findall(r'src="/assets/how/([a-z-]+\.png)"', page)
    assert figures == [
        "structure.png",
        "workflow.png",
        "attestation.png",
        "plan-graph.png",
        "signing.png",
        "encryption.png",
        "run.png",
    ]
    for name in figures:
        assert client.get(f"/assets/how/{name}").status_code == 200
    # The post's Python-block screenshot shows real session names; it stays out.
    assert "plan-python" not in page
    assert '<a class="nav-link active" href="/how">How it works</a>' in page


def test_demo_agent_logs_are_shared_and_shown_by_metadata_only(client, monkeypatch):
    """The demo's invented sessions: every account sees them, the Logs page lists them by
    id and title, and what they say stays off the page (it is for the box)."""
    import server.app as ui
    from server.config import DEFAULT_LOG_SOURCES, DEMO_LOGS_DIR, log_sources_from_env

    offered = log_sources_from_env({}, DEFAULT_LOG_SOURCES)
    monkeypatch.setattr(ui, "settings", replace(ui.settings, log_sources=offered))
    auditor = {"username": "someone", "party": "auditor", "display_name": "Someone"}
    monkeypatch.setattr(ui, "user_of", lambda request: auditor)
    listing = client.get("/logs/sessions.json?logs=demo").json()
    assert listing["source"] == "demo" and len(listing["sessions"]) == 12
    assert all(s["records"] and s["bytes"] for s in listing["sessions"])
    page = client.get("/logs?logs=demo").text
    assert "demo-006 · " in page and "demo-012 · " in page
    assert "invented sessions for the demo" in page and "sent as" not in page
    assert 'class="srcsel-item on"' in page and "Prod Agent Logs" not in page
    said = [
        r["content"]
        for s in json.loads((DEMO_LOGS_DIR / "sessions.json").read_text())["sessions"]
        for r in s["records"]
    ]
    session_page = client.get("/logs?logs=demo&session=demo-006").text
    assert "session demo-006" in session_page and "Requests in this session" in session_page
    assert not [c for c in said if c in page or c in session_page]
    assert client.get("/logs/raw/demo-006:1?logs=demo").status_code == 404
