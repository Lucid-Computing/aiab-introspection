# Contributing

Thank you for helping. This project is research in the open: contributions that make it more correct, easier to check, or clearer about what it does and does not establish are the most valuable.

## Set up

Python 3.12 and [uv](https://docs.astral.sh/uv/). Each part (`static/`, `ui/`, `logger/`) is its own uv project.

```sh
git clone https://github.com/Lucid-Computing/aiab-introspection.git
cd aiab-introspection
make check
```

`make check` runs the same steps as CI ([.github/workflows/check.yml](.github/workflows/check.yml)): ruff and pytest for the box, the UI and the logger. [AGENTS.md](AGENTS.md) lists the other commands and the hard rules.

## Before you open a pull request

- Target `dev`. Changes reach `master` when `dev` is merged into it.
- `make check` passes.
- New behaviour has a test; a bug fix has a test that failed before it.
- Changes under `static/` or to `.dockerignore` are sensitive: a merge into `dev`, `staging` or `production` releases a new box image ([docs/BRANCHES_AND_RELEASE.md](docs/BRANCHES_AND_RELEASE.md)). Say so in the pull request.
- Numbers you add carry their unit, conditions and source.
- Large changes start as an issue, so we can agree on the approach first.

Fill in the [pull request template](.github/pull_request_template.md): what changed, what you verified and what you did not.

## Reporting a vulnerability

Not in a public issue. See [SECURITY.md](SECURITY.md).
