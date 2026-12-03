"""Demo Agent Logs: invented sessions committed with the UI, read in place.

One JSON file (``sessions.json`` under ui/data/demo-logs) holds every session::

    {"synthetic": true, "note": "...", "sessions": [
        {"id", "who", "title", "started", "model", "expected",
         "records": [{"kind", "content"}, ...]}, ...]}

The records are already the parts a run sends to the box (request, response, tool_call,
tool_result), so each session is read the way a proxied session is: a call starts at each
turn the agent receives (a request or a tool result) and holds what the model answered.
The Logs page shows these calls by their metadata, like any proxied call; the text goes
to the box alone. Nothing is fetched and no key is needed. ``expected`` is a note for the
people preparing the demo: it is neither shown nor sent.
"""

from __future__ import annotations

import json
from datetime import UTC, datetime
from pathlib import Path
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from server.proxylogs import Request

FILE = "sessions.json"
KINDS = ("request", "response", "tool_call", "tool_result")
TURNS = ("request", "tool_result")  # what the agent receives: each starts a call
SECONDS_PER_CALL = 20.0


def record_files(folder: Path) -> list[Path]:
    """The file the sessions are in, when it is there."""
    path = folder / FILE
    return [path] if path.is_file() else []


def load_index(paths: list[Path]) -> list[Request]:
    """Every call of every session, oldest first. A file or a session that is not in the
    shape above is skipped, not raised: the page shows what can be read."""
    out: list[Request] = []
    for path in paths:
        try:
            data = json.loads(path.read_text("utf-8"))
        except (OSError, ValueError):
            continue
        if not isinstance(data, dict):
            continue
        for session in data.get("sessions") or []:
            if isinstance(session, dict):
                out.extend(calls(session))
    return sorted(out, key=lambda r: r.time)


def calls(session: dict) -> list[Request]:
    """One session's records as the calls the proxy would have recorded."""
    from server.proxylogs import Request  # the record type lives there

    sid = str(session.get("id") or "").strip()
    who = str(session.get("who") or "").strip() or "?"
    records = [
        r
        for r in session.get("records") or []
        if isinstance(r, dict) and r.get("kind") in KINDS and isinstance(r.get("content"), str)
    ]
    try:
        started = datetime.fromisoformat(str(session.get("started", "")).replace("Z", "+00:00"))
    except ValueError:
        return []
    if not sid or not records:
        return []
    if started.tzinfo is None:
        started = started.replace(tzinfo=UTC)
    groups: list[list[tuple[str, str]]] = []
    for r in records:
        if r["kind"] in TURNS or not groups:
            groups.append([])
        groups[-1].append((r["kind"], r["content"]))
    title = str(session.get("title") or "").strip()
    model = str(session.get("model") or "").strip() or None
    out: list[Request] = []
    for n, parts in enumerate(groups):
        parts = [(kind, text.strip()) for kind, text in parts if text.strip()]
        out.append(
            Request(
                id=f"{sid}:{n + 1}",
                time=started.timestamp() + n * SECONDS_PER_CALL,
                who=who,
                status=200,
                duration_s=None,
                session_id=sid,
                model=model,
                system_text="",
                tool_names=[],
                messages=[],
                response_blocks=[],
                stop_reason=None,
                size=sum(len(text.encode("utf-8")) for _, text in parts),
                raw={},
                message_count=2 * n + 1,
                parts=parts,
                label=f"{sid} · {title}" if title else sid,
            )
        )
    return out
