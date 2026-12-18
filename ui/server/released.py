"""What leaves the box: the report's result, field by field, as a person reads it.

Each field has its type, what it means in plain words and an example value; the examples
together are the JSON shape of the signed report's result. Worked out from the plan alone,
with the box's own rules (aiab.baked.plan_ir: resolve_report_path, label_names). The plan,
Sign and run pages show it. The builder shows the same text from its own copy
(ui/playground/src/plan/released.ts); ui/playground/src/plan/fixtures/released.json holds
the two to one wording.
"""

from __future__ import annotations

import json
import re
from typing import Any

from aiab.baked import plan_ir

QUERY_MARK = re.compile(r"^# query-format per=(session|record) window=([1-9]\d*)$")
AGGREGATE_EXAMPLE = {"count": 12, "max_score": 0.93, "proportion": 0.25, "any": True}
TYPE_EXAMPLE = {"boolean": True, "integer": 3, "number": 0.5, "string": "text"}
METADATA: dict[str, tuple[str, str, Any]] = {
    "record_count": ("integer", "records that reached the report", 75),
    "session_count": ("integer", "sessions they belong to", 12),
    "agent_count": ("integer", "agents (who sent them)", 4),
    "agent_ids": ("list of string", "the agents, at most 64", ["agent-1", "agent-2"]),
    "kind_counts": (
        "object",
        "records of each kind",
        dict(zip(plan_ir.KINDS, (20, 30, 12, 13), strict=True)),
    ),
    "first_ts": ("string", "earliest record", "2026-01-05T09:00:00Z"),
    "last_ts": ("string", "latest record", "2026-01-05T17:30:00Z"),
    "content_bytes": ("integer", "bytes of text in all of them", 48210),
}
RECORD_EXAMPLE = {
    "id": "record-1",
    "session_id": "session-1",
    "agent_id": "agent-1",
    "kind": "request",
    "ts": "2026-01-05T09:00:00Z",
    "content": "text",
    "content_length": 4,
}


def aggregate_meaning(path: str) -> str | None:
    """What a path into a classifier's answers means. None when it is not one of the five."""
    head, _, label = path.partition(".")
    if "." in label:
        return None
    if "." not in path:
        return {
            "count": "number of items judged",
            "max_score": "highest score of any item, 0 to 1",
        }.get(head)
    if not label:
        return None
    return {
        "count": f"number of items labelled {label}",
        "proportion": f"share of items labelled {label}, 0 to 1",
        "any": f"true if any item got the label {label}",
    }.get(head)


def path_meaning(source: dict | None, path: str) -> str:
    """What a field read at ``path`` means, given the block the report reads."""
    if source is None:
        return path
    if source["type"] == "classifier":
        return aggregate_meaning(path) or path
    return f"{path}, as {source.get('title') or source['id']} returns it"


def item_note(nodes: dict[str, dict], classifier: dict) -> str | None:
    """One sentence on what the classifier counts: an "item" is not always a session."""
    ref = classifier["inputs"].get("items")
    source = nodes.get(plan_ir.split_ref(ref)[0]) if ref else None
    if source is None:
        return None
    port = plan_ir.output_port(source)
    if port and port[1] == "LogRecords":
        per, window = classifier["config"]["group_by"], classifier["config"]["window"]
    elif source["type"] == "run_python" and (
        mark := QUERY_MARK.match(source["config"]["code"].split("\n", 1)[0])
    ):
        per, window = mark[1], int(mark[2])
    else:
        return "An item is one entry of the list the Auditor LLM reads."
    if per == "record":
        return "An item is one record."
    return (
        f"An item is up to {window} record{'' if window == 1 else 's'} of one session; "
        "a longer session is several items."
    )


def _final(nodes: dict[str, dict], report: dict) -> tuple[list[dict], list[str]]:
    cfg = report["config"]
    ref = report["inputs"].get(plan_ir.REPORT_INPUT)
    source = nodes.get(plan_ir.split_ref(ref)[0]) if ref else None
    classifier = source is not None and source["type"] == "classifier"
    fields = []
    for f in cfg["fields"]:
        path = f.get("from", f["name"])
        row = {"name": f["name"], "type": f["type"], "meaning": path, "example": None}
        _, why = plan_ir.resolve_report_path(nodes, report, path)
        if why:
            row["problem"] = why
        else:
            head, _, label = path.partition(".")
            row["meaning"] = path_meaning(source, path)
            if not classifier:
                row["example"] = TYPE_EXAMPLE[f["type"]]
            else:
                row["example"] = 3 if head == "count" and label else AGGREGATE_EXAMPLE[head]
        fields.append(row)
    notes = []
    if classifier:
        if note := item_note(nodes, source):
            notes.append(note)
        if source["config"].get("threshold") is not None:
            threshold = source["config"]["threshold"]
            notes.append(f"An item scored below {threshold:g} is labelled abstain.")
    if cfg["privacy"]["min_count"] > 1:
        notes.append(f"A count below {cfg['privacy']['min_count']} is reported as 0.")
    return fields, notes


def _records(report: dict) -> tuple[list[dict], list[str]]:
    cfg = report["config"]
    fields = [
        dict(zip(("name", "type", "meaning", "example"), (k, *METADATA[k]), strict=True))
        for k in plan_ir.METADATA
        if k in cfg["metadata"]
    ]
    if cfg["include_records"]:
        rc = cfg["records"]
        names = list(rc["fields"]) + (["content_length"] if "content" in rc["fields"] else [])
        cut = f", text cut to {rc['max_content_chars']} characters" if "content" in names else ""
        fields += [
            {
                "name": "records_total",
                "type": "integer",
                "meaning": "records that reached the report",
                "example": 75,
            },
            {
                "name": "records_included",
                "type": "integer",
                "meaning": "records included below",
                "example": 1,
            },
            {
                "name": "records",
                "type": f"list of {{{', '.join(names)}}}",
                "meaning": f"the first records, at most {rc['max_records']}{cut}",
                "example": [{k: RECORD_EXAMPLE[k] for k in names}],
            },
        ]
    notes = [f"A count below {cfg['min_count']} is reported as 0."] if cfg["min_count"] > 1 else []
    return fields, notes


def released(plan: Any) -> dict | None:
    """What the plan's report releases: ``fields`` (name, type, meaning, example, and
    ``problem`` when the box would refuse the field), ``notes`` and the result as an
    ``example`` object with sorted keys. None when the plan has no report or is not in a
    shape to read: the pages then show nothing rather than guess."""
    try:
        nodes = {n["id"]: n for n in plan["nodes"]}
        report = next(n for n in plan["nodes"] if n["type"] in plan_ir.REPORT_TYPES)
        if report["type"] == "final_report":
            fields, notes = _final(nodes, report)
        else:
            fields, notes = _records(report)
    except (KeyError, TypeError, ValueError, AttributeError, StopIteration):
        return None
    example = {f["name"]: f["example"] for f in fields if "problem" not in f}
    return {"fields": fields, "notes": notes, "example": dict(sorted(example.items()))}


def for_page(plan: Any) -> dict | None:
    """``released`` as a page prints it: each field's example as one cell (the JSON of a
    scalar, "below" for a list or an object) and the whole example result as text."""
    out = released(plan)
    if out is None:
        return None
    for f in out["fields"]:
        nested = isinstance(f["example"], dict | list)
        f["shown"] = "" if "problem" in f else "below" if nested else json.dumps(f["example"])
    return {**out, "json": json.dumps(out["example"], indent=2, ensure_ascii=False)}
