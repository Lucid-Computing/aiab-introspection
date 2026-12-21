"""The image's list of models: what a plan may name, what the manifest publishes and which
model each model block is asked of."""

from __future__ import annotations

from pathlib import Path

import pytest

from aiab.audit.model import ModelSet, PinnedModel, RoutedModel
from aiab.audit.protocol import AuditError, clone, closed, decode
from aiab.baked.bundle import restrictions
from aiab.baked.executor import budgets, model_for
from aiab.baked.models import ROUTED_BINDING, ROUTED_MODELS, allowed_models
from aiab.baked.plan_ir import PlanError, check_plan
from aiab.dryrun import MockModel
from tests.audit.test_model import TransportDouble

FIXTURE = Path(__file__).resolve().parent / "fixtures" / "graph-plan"
OTHER = ROUTED_MODELS[0]["id"]


@pytest.fixture
def plan():
    return decode((FIXTURE / "plan.json").read_bytes())


@pytest.fixture
def trust():
    return decode((FIXTURE / "trust.json").read_bytes())


def node(plan, node_id):
    return next(n for n in plan["nodes"] if n["id"] == node_id)


def test_the_pinned_model_comes_first_and_the_routed_ones_follow(trust):
    models = allowed_models(trust)
    assert models[0] == trust["model"]
    assert [m["id"] for m in models[1:]] == [m["id"] for m in ROUTED_MODELS]
    for model in models[1:]:
        # Reached at the router the pinned model is reached at, and said to be unreviewed.
        assert model["host"] == trust["model"]["host"] and model["temperature"] == 0
        assert model["binding"] == ROUTED_BINDING and "artifact_digest" not in model
    assert restrictions(trust)["models"] == models


def test_a_routed_model_that_is_the_pinned_one_is_listed_once(trust):
    trust["model"] = {**trust["model"], "id": OTHER}
    assert [m["id"] for m in allowed_models(trust)].count(OTHER) == 1
    assert allowed_models(trust)[0] == trust["model"]


def test_a_plan_may_name_any_listed_model_and_no_other(plan, trust):
    models = allowed_models(trust)
    mixed = clone(plan)
    node(mixed, "effects")["config"]["model"]["id"] = OTHER
    check_plan(mixed, models)  # one block on a routed model, the other on the pinned one
    with pytest.raises(PlanError) as refused:
        check_plan(mixed, trust["model"])  # the pinned model alone: as before
    assert "not the pinned model" in refused.value.issues[0]["message"]
    node(mixed, "effects")["config"]["model"]["id"] = "claude-opus-5-5"
    with pytest.raises(PlanError) as refused:
        check_plan(mixed, models)
    message = refused.value.issues[0]["message"]
    assert "not one of the box's models" in message and OTHER in message
    assert refused.value.issues[0]["path"][-2:] == ["model", "id"]


def routed(model_id=OTHER, context_tokens=4096):
    settings = {"id": model_id, "host": "example.tinfoil.dev", "context_tokens": context_tokens}
    model = RoutedModel({**settings, "temperature": 0, "binding": ROUTED_BINDING}, "test-token")
    # Answers must come from an enclave of this model, not of another one.
    assert model.connection.enclave.fullmatch(model_id + "-0.tinfoil.containers.tinfoil.dev")
    assert not model.connection.enclave.fullmatch("other-0.tinfoil.containers.tinfoil.dev")
    model.connection = TransportDouble('{"text":"ok"}')
    return model


def pinned(trust):
    model = PinnedModel(trust["model"], "test-token")
    model.connection = TransportDouble('{"text":"ok"}')
    return model


async def test_each_model_of_the_set_answers_on_its_own_connection(trust):
    first, second = pinned(trust), routed()
    models = ModelSet([first, second])
    assert models.select(trust["model"]["id"]) is first and models.select(OTHER) is second
    with pytest.raises(AuditError, match="model_unavailable"):
        models.select("claude-opus-5-5")
    await models.start()
    assert first.connection.started and second.connection.started
    schema = closed({"text": {"type": "string"}})
    prompt = [{"role": "system", "content": "s"}, {"role": "user", "content": "u"}]
    assert await models.select(OTHER).complete(prompt, schema, 64) == {"text": "ok"}
    assert second.connection.calls[0][1]["model"] == OTHER and first.connection.calls == []
    # Used as one model, the set is the pinned one.
    assert models.model == trust["model"]
    await models.complete(prompt, schema, 64)
    assert first.connection.calls[0][1]["model"] == trust["model"]["id"]
    assert models.route["routed"] == {OTHER: []}
    await models.close()
    assert first.connection.closed and second.connection.closed


def test_the_set_binds_only_its_first_model_to_a_reviewed_release(trust):
    models = ModelSet.of(allowed_models(trust), "test-token")
    assert type(models.pinned) is PinnedModel
    assert {type(models.select(m["id"])) for m in ROUTED_MODELS} == {RoutedModel}
    unreviewed = {**trust["model"], "release_digest": "sha256:" + "0" * 64}
    with pytest.raises(AuditError, match="unapproved_model_binding"):
        ModelSet.of([unreviewed], "test-token")
    with pytest.raises(AuditError, match="unapproved_model_binding"):
        ModelSet([pinned(trust), pinned(trust)])  # one id twice


def test_each_model_block_gets_the_model_it_names_and_its_context(plan, trust):
    node(plan, "effects")["config"]["model"]["id"] = OTHER
    nodes = {n["id"]: n for n in plan["nodes"]}
    models = ModelSet([pinned(trust), routed(context_tokens=1048576)])
    assert model_for(models, nodes["effects"]) is models.select(OTHER)
    assert model_for(models, nodes["destructive"]) is models.pinned
    room = budgets(nodes, models)
    assert set(room) == {"effects", "destructive"}
    # The routed model's context is eight times the pinned one's, and so is its room.
    assert room["effects"] > 900_000 > 131072 > room["destructive"] > 100_000
    stand_in = MockModel()
    assert model_for(stand_in, nodes["effects"]) is stand_in and budgets(nodes, stand_in) == {}
