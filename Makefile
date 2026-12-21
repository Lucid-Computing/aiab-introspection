# `make check` runs every check CI runs (.github/workflows/check.yml), in the same order:
# the box (static/), the UI (ui/), the builder (ui/playground/), then the logger (logger/).
# Each Python part keeps its own uv project and lockfile; run a part's targets from its
# folder for anything else. check-static needs Linux x86_64 (the box's worker sandbox);
# check-playground needs Node 22 and pnpm.
.PHONY: check check-static check-ui check-playground check-logger

check: check-static check-ui check-playground check-logger

check-static:
	$(MAKE) -C static check

check-ui:
	cd ui && uv run --locked ruff check .
	cd ui && uv run --locked ruff format --check server
	cd ui && uv run --locked python -m pytest -q tests

check-playground:
	cd ui/playground && pnpm install --frozen-lockfile
	cd ui/playground && pnpm test
	cd ui/playground && pnpm typecheck

check-logger:
	cd logger && uv run --locked ruff check .
	cd logger && uv run --locked ruff format --check .
	cd logger && uv run --locked python -m pytest -q
