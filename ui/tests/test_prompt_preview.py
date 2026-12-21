"""The builder shows what the box sends the auditor LLM (playground/src/plan/prompt.ts). It is
a copy of the box's prompt code, so both are held to one file of cases: here against the
box's own functions, in plan.test.ts against the builder's copy.

When the box's prompt changes this test fails. Rewrite the expected messages from the box
with ``AIAB_WRITE_PROMPTS=1 uv run python -m pytest tests/test_prompt_preview.py``, then
change prompt.ts until the builder's tests pass again.
"""

import json
import os
from pathlib import Path

import pytest
from aiab.baked import graph, plan_ir, prompts
from jsonschema import Draft202012Validator

FILE = Path(__file__).parents[1] / "playground/src/plan/fixtures/prompts.json"
CASES = json.loads(FILE.read_text("utf-8"))

if os.environ.get("AIAB_WRITE_PROMPTS"):
    for case in CASES["requests"]:
        case["messages"] = prompts.request(case["node"], case["text"])[0]
    for case in CASES["renders"]:
        case["text"] = graph.render(case["template"], case["values"])
    FILE.write_text(json.dumps(CASES, ensure_ascii=False, indent=2) + "\n", "utf-8")


@pytest.mark.parametrize("case", CASES["requests"], ids=[c["name"] for c in CASES["requests"]])
def test_the_box_sends_these_messages(case):
    node = case["node"]
    assert Draft202012Validator(plan_ir.config_schema(node)).is_valid(node["config"])
    assert prompts.request(node, case["text"])[0] == case["messages"]


@pytest.mark.parametrize("case", CASES["renders"], ids=[c["template"] for c in CASES["renders"]])
def test_the_box_fills_a_prompt_this_way(case):
    assert graph.render(case["template"], case["values"]) == case["text"]
