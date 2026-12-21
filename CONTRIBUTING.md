# Contributing

Thank you for helping. This project is research in the open: contributions that make it more correct, easier to check, or clearer about what it does and does not establish are the most valuable.

## Set up

Python 3.12+ and [uv](https://docs.astral.sh/uv/). Each Python part (`static/`, `ui/`, `logger/`) is its own uv project. The builder (`ui/playground/`) needs Node 22 and pnpm.

The box's tests need Linux x86_64: its worker sandbox uses seccomp and refuses other platforms (`static/aiab/baked/worker.py`). On macOS or ARM, run `make check-ui check-playground check-logger`, or use a Linux x86_64 VM for the box. With Node 22+ on `PATH`, the UI's tests also run 6 browser-signing parity tests that are otherwise skipped.

```sh
git clone https://github.com/Lucid-Computing/aiab-introspection.git
cd aiab-introspection   # the clone checks out dev, the default branch
make check
```

`make check` runs the same steps as CI ([.github/workflows/check.yml](.github/workflows/check.yml)): ruff and pytest for the box, the UI and the logger, and vitest and tsc for the builder. [AGENTS.md](AGENTS.md) lists the other commands and the hard rules.

## Before you open a pull request

- Target `dev`. A change then travels `dev` → `master` → `production` ([docs/BRANCHES_AND_RELEASE.md](docs/BRANCHES_AND_RELEASE.md)).
- `make check` passes.
- New behaviour has a test; a bug fix has a test that failed before it.
- A merge into `dev` deploys. Changes under `static/` or to `.dockerignore` release a new box image; changes under `ui/` redeploy the dev UI; changes under `logger/` build a new logger image. Changes to `static/` are the sensitive ones: say so in the pull request.
- Numbers you add carry their unit, conditions and source.
- Large changes start as an issue, so we can agree on the approach first.

Fill in the [pull request template](.github/pull_request_template.md): what changed, what you verified and what you did not.

## Reporting a vulnerability

Not in a public issue. See [SECURITY.md](SECURITY.md).
