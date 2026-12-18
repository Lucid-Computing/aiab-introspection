# `make check` runs every check CI runs (.github/workflows/check.yml), in the same order:
# the box (static/), then the UI (ui/), then the logger (logger/). Each part keeps its own
# uv project and lockfile; run a part's targets from its folder for anything else.
.PHONY: check check-static check-ui check-logger

check: check-static check-ui check-logger

check-static:
	$(MAKE) -C static check

check-ui:
	cd ui && uv run --locked ruff check .
	cd ui && uv run --locked ruff format --check server
	cd ui && uv run --locked python -m pytest -q tests

check-logger:
	cd logger && uv run --locked ruff check .
	cd logger && uv run --locked ruff format --check .
	cd logger && uv run --locked python -m pytest -q
