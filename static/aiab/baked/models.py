"""The models a plan may name: the pinned model of the trust file and the image's routed list.

The trust file names one model with the reviewed serving release its weights were bound to
(``trust["model"]``, model.MODEL_BINDINGS). The models listed here are part of the image
too, so the manifest publishes them and a change to the list is a new measured release, but
they carry no such review: the box reaches each by its name through Tinfoil's attested
router, which verifies the model's enclave, and checks that every answer names an enclave
of that model (transport.RoutedConnection). ``binding`` says so in the manifest.

Each model block of a plan names one of these by ``id``; a plan that names any other model
is refused (plan_ir.check_plan). Pure data: the worker and the UI server load this module.
"""

from __future__ import annotations

ROUTED_BINDING = "attested-router-names-model/v1"

# id and context window as Tinfoil's router lists them (https://inference.tinfoil.sh/v1/models).
ROUTED_MODELS = (
    {"id": "kimi-k3-1-pro", "context_tokens": 1048576},
    {"id": "glm-5-3", "context_tokens": 1048576},
    {"id": "deepseek-v4-1-flash", "context_tokens": 1048576},
)


def allowed_models(trust: dict) -> list[dict]:
    """Every model a plan may name under this trust file, the pinned one first. A routed
    model is reached at the pinned model's host (the router) and, like it, at temperature 0."""
    pinned = trust["model"]
    routed = [
        {**model, "host": pinned["host"], "temperature": 0, "binding": ROUTED_BINDING}
        for model in ROUTED_MODELS
        if model["id"] != pinned["id"]
    ]
    return [pinned, *routed]
