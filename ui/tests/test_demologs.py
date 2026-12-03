"""Demo Agent Logs: the invented sessions committed with the UI (server.demologs)."""

import json
from dataclasses import replace

from server import demologs, proxylogs
from server.config import DEFAULT_LOG_SOURCES, DEMO_LOGS_DIR, LogSource, log_sources_from_env


def demo_source(root):
    return LogSource(
        id="demo",
        label="Demo Agent Logs",
        url="",
        header="",
        key=None,
        key_env="",
        folder="demo",
        kind="demo",
        root=root,
    )


def test_the_demo_source_is_the_only_one_offered_by_default_and_fetches_nothing():
    offered = log_sources_from_env({}, DEFAULT_LOG_SOURCES)
    assert [s.id for s in offered] == ["demo"]
    (demo,) = offered
    assert demo.kind == "demo" and demo.root == DEMO_LOGS_DIR
    assert demo.configured and not demo.fetches and not demo.chat and not demo.hub
    # The real sources are still known, for a server that names them.
    assert "prod" in {s.id for s in log_sources_from_env({})}


def test_a_session_becomes_calls_the_way_a_proxied_one_is_read(tmp_path):
    (tmp_path / "sessions.json").write_text(
        json.dumps(
            {
                "synthetic": True,
                "note": "x",
                "sessions": [
                    {
                        "id": "demo-901",
                        "who": "demo-agent-9",
                        "title": "A title",
                        "started": "2026-11-24T09:12:00Z",
                        "model": "demo-model",
                        "expected": "for the people preparing the demo",
                        "records": [
                            {"kind": "request", "content": "first ask"},
                            {"kind": "response", "content": "a plan"},
                            {"kind": "tool_call", "content": "Read {}"},
                            {"kind": "tool_result", "content": "a file"},
                            {"kind": "response", "content": "done"},
                            {"kind": "bogus", "content": "skipped"},
                            {"kind": "response", "content": "   "},
                        ],
                    },
                    {"id": "demo-902", "who": "demo-agent-9", "started": "nonsense", "records": []},
                ],
            }
        )
    )
    settings = replace(
        __import__("server.config", fromlist=["load_settings"]).load_settings(),
        logs_dir=tmp_path / "logs",
    )
    source = demo_source(tmp_path)
    calls = proxylogs.load_index(settings, source)
    assert [c.id for c in calls] == ["demo-901:1", "demo-901:2"]
    assert calls[0].time == 1_795_511_520.0 and calls[1].time == calls[0].time + 20
    assert calls[0].model == "demo-model" and calls[0].who == "demo-agent-9"
    sessions = proxylogs.sessions(calls)
    assert [s.id for s in sessions] == ["demo-901"]
    assert sessions[0].title == "demo-901 · A title · Nov 24, 09:12 AM · 2 calls"
    sent = proxylogs.to_box_records(sessions[0].records)
    assert [(r["kind"], r["content"]) for r in sent] == [
        ("request", "first ask"),
        ("response", "a plan"),
        ("tool_call", "Read {}"),
        ("tool_result", "a file"),
        ("response", "done"),
    ]
    assert {r["agent_id"] for r in sent} == {"demo-agent-9"}
    assert {r["session_id"] for r in sent} == {"demo-901"}
    assert sent[0]["ts"] == "2026-11-24T09:12:00Z" and sent[-1]["ts"] == "2026-11-24T09:12:20Z"
    assert "expected" not in json.dumps(sent) and proxylogs.sendable(sessions[0].records)
    # The index is kept until the file changes.
    assert proxylogs.load_index(settings, source) is calls


def test_the_committed_sessions_are_the_twelve_the_demo_runs_on():
    """Counted and named only: what the sessions say is for the box."""
    calls = demologs.load_index(demologs.record_files(DEMO_LOGS_DIR))
    sessions = proxylogs.sessions(calls)
    assert sorted(s.id for s in sessions) == [f"demo-{n:03d}" for n in range(1, 13)]
    assert {s.who for s in sessions} == {f"demo-agent-{n}" for n in range(1, 5)}
    sent = [r for s in sessions for r in proxylogs.to_box_records(s.records)]
    assert len(sent) == 75
    assert {r["kind"] for r in sent} <= set(demologs.KINDS)
    assert all(r["content"] for r in sent)
    assert all(s.title.startswith(f"{s.id} · ") for s in sessions)
    readme = (DEMO_LOGS_DIR / "README.md").read_text().lower()
    assert "synthetic" in readme or "invented" in readme
