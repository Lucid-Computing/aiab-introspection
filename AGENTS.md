# AGENTS.md

Instructions for coding agents and new contributors. Read this file, then [README.md](README.md) and [docs/BAKED_PLAN_OPERATIONS.md](docs/BAKED_PLAN_OPERATIONS.md). [docs/AIAB_DESIGN_SPEC.md](docs/AIAB_DESIGN_SPEC.md) is the original design, with open questions; read it for background.

## What this project is

Snoopy (formerly AIAB, Auditor-in-a-Box) runs inference introspection inside a confidential VM: a lab and an auditor agree on an audit plan, both sign it, and the box runs exactly that plan over signed logs and returns a small signed report. The code, environment variables, schema names and image names still say `aiab`; keep them. It is a prototype; the full requirements are not yet met ([docs/REQUIREMENTS_COMPLIANCE.md](docs/REQUIREMENTS_COMPLIANCE.md)), and [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md) states what it does not establish.

## Sources of truth

- [docs/BAKED_PLAN_OPERATIONS.md](docs/BAKED_PLAN_OPERATIONS.md) holds the current contract (plan in submission, signing, release, report verification). Where [docs/AIAB_DESIGN_SPEC.md](docs/AIAB_DESIGN_SPEC.md) and it disagree, its header says which parts of the spec are history.
- [docs/BRANCHES_AND_RELEASE.md](docs/BRANCHES_AND_RELEASE.md) holds which branch releases what.
- Code wins over the READMEs. If they disagree, fix one of them in the same pull request.

## Hard rules

1. **No secrets, hosts or personal data** in code, configs, docs, logs or fixtures. Configuration comes from the environment (`.env` files are git-ignored). Use `~/`, `<checkout>` or `<host>` in docs, never a real home directory or machine name.
2. **Treat `static/` and `.dockerignore` as sensitive.** A push to `dev`, `staging` or `production` that changes them starts `release.yml`, which builds, measures and deploys a new box image.
3. **`static/aiab/baked/trust.json` changes only through the keys pull request** that the UI opens and `approve-keys.yml` checks. The box verifies every run against the roots built into its image.
4. **No plan is baked into the image.** Each run carries its signed plan folder; agreement drafts (`agreements/`) stay on the UI server and are git-ignored.
5. **Claims follow the mechanism.** Say "attested", "signed", "verified", "sampled"; never "provably safe", "unhackable" or "trustless". Synthetic fixtures and recorded runs are labelled as such.
6. **Never weaken a check to make a test pass.** A failing result is recorded, not rounded away.
7. **No weights, datasets or log exports in plain text in git.** Logs and exports are git-ignored; the two committed exports under `ui/data/` are encrypted.

## Commands

Python 3.12+ and [uv](https://docs.astral.sh/uv/). Each Python part (`static/`, `ui/`, `logger/`) is its own uv project with its own lockfile. The box's tests need Linux x86_64 (seccomp worker sandbox). The builder (`ui/playground/`) needs Node 22 and pnpm.

```sh
make check                                  # from the root: everything check.yml runs, in the same order
cd static && make sync && make check        # the box: ruff and pytest
cd static && uv run --locked pytest tests/test_submitted_plans.py -k <name>   # one test
cd ui && uv run --locked python -m pytest -q tests   # the UI's tests
cd logger && uv run --locked python -m pytest -q     # the logger's tests
cd ui/playground && pnpm install --frozen-lockfile && pnpm test && pnpm typecheck   # the builder
cd static && make image                     # needs Docker; builds the box image from the root
```

Running the UI locally: [ui/README.md](ui/README.md) "Run it locally". Releasing: [docs/BRANCHES_AND_RELEASE.md](docs/BRANCHES_AND_RELEASE.md); never by hand from an agent.

## Working practice

- Pull requests target `dev` (the default branch); a change then travels `dev` → `master` → `production`. A merge into `dev` deploys: `static/` releases the dev box, `ui/` redeploys the dev UI. Fill in [the pull request template](.github/pull_request_template.md), including what was verified and what was not.
- Each change ships with a test of its behaviour and, where it changes what users see, a line in the part's README.
- Report separately what was implemented, tested locally, tested with real data and inference, and verified on the live box.
- Commits: imperative subject under 72 characters; the body says why.

## Writing style

Plain, dense, active voice, short sentences. Numbers with units and conditions. No em or en dashes in new text: use commas, colons or parentheses. British spelling in new public text.

## Layout

| Path | What |
| --- | --- |
| `static/` | The box (runtime, sandbox, signing), the auditor tool, the image build and release tooling, tests |
| `plan/` | An example signed audit plan the docs' CLI commands use |
| `ui/` | The agreement UI: edit, review, sign and run agreements; never part of the image |
| `logger/` | The logger's side: serves log metadata to the UI and seals chosen records to the box |
| `docs/` | Specs, operations, threat model |
| `.github/` | Workflows: checks, image builds, the release, the keys pull request check |
