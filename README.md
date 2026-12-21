# Snoopy

**Privacy-preserving inference introspection inside a confidential VM.** The lab and the auditor agree on an audit plan, both sign it, and the box runs exactly that plan over signed logs and returns a small signed report.

Snoopy was called AIAB (Auditor-in-a-Box), after the design pattern it implements. The code, environment variables, schema names, image names and this repository's URL still use `aiab`.

[![Check](https://img.shields.io/github/actions/workflow/status/Lucid-Computing/aiab-introspection/check.yml?branch=dev&style=for-the-badge&label=check&logo=githubactions&logoColor=white)](https://github.com/Lucid-Computing/aiab-introspection/actions/workflows/check.yml)
[![Python 3.12+](https://img.shields.io/badge/python-3.12%2B-3776AB?style=for-the-badge&logo=python&logoColor=white)](static/pyproject.toml)
[![uv](https://img.shields.io/badge/managed%20by-uv-DE5FE9?style=for-the-badge&logo=uv&logoColor=white)](https://docs.astral.sh/uv/)
[![Ruff](https://img.shields.io/badge/lint-ruff-D7FF64?style=for-the-badge&logo=ruff&logoColor=black)](https://docs.astral.sh/ruff/)
[![Runs on Tinfoil](https://img.shields.io/badge/box-Tinfoil%20confidential%20VM-0B0B0B?style=for-the-badge)](static/deploy/tinfoil/audit/README.md)
[![Apache-2.0](https://img.shields.io/badge/licence-Apache--2.0-D22128?style=for-the-badge&logo=apache&logoColor=white)](LICENSE)

**[Scope](#scope)** · **[Quick start](#quick-start)** · **[Layout](#layout)** · **[Design spec](docs/AIAB_DESIGN_SPEC.md)** · **[Threat model](docs/THREAT_MODEL.md)** · **[Operations](docs/BAKED_PLAN_OPERATIONS.md)** · **[Contributing](#contributing-security-and-licence)**

## Scope

> [!IMPORTANT]
> This is a research prototype, and the full requirements are not yet complete: see the [requirement-by-requirement audit and remaining work](docs/REQUIREMENTS_COMPLIANCE.md). A report covers only the records submitted to the box and checked against the agreed scope, subject to the confidential VM's assumptions. It does not establish datacenter-wide coverage, the absence of prohibited activity, or the fraction of compute spent on AI research, and inference that bypasses the logging proxy is not observed. Tinfoil hosts the hardware and is a party to the trust assumptions. Details: [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md).

The current implementation targets the folder-based v0.5 spec. See [baked-plan operations](docs/BAKED_PLAN_OPERATIONS.md) for signing, build/deployment, submission and report verification. [AUDIT_SERVICE.md](docs/AUDIT_SERVICE.md) documents the prior registered-JSON API.

Live audit API: https://aiab-signed-audit.lucid-computing.containers.tinfoil.dev ([health](https://aiab-signed-audit.lucid-computing.containers.tinfoil.dev/aiab/health)). The dev instance (`aiab-dev`) and how a release updates it: [static/deploy/tinfoil/audit/README.md](static/deploy/tinfoil/audit/README.md). Run commands: [baked-plan operations](docs/BAKED_PLAN_OPERATIONS.md).

Explore a recorded run: [Inside an audit](https://aiab-signed-audit-run.surge.sh). Operator commands: [evaluation, offline verification and release automation](docs/AUDIT_OPERATIONS.md).

## Layout

The repository is split into four parts. See [docs/AIAB_DESIGN_SPEC.md](docs/AIAB_DESIGN_SPEC.md) for the design.

| Folder | Part | Owner | Changes |
| --- | --- | --- | --- |
| [`static/`](static/) | The box: runtime, auditor tooling, deployment, tests. Python project root. | [@derpyplops](https://github.com/derpyplops) | With development |
| [`plan/`](plan/) | An example audit plan: `plan.json` and both parties' signatures. The CLI commands in the docs use it. Agreements the UI edits live under `agreements/` (git-ignored) and travel to the box signed, with each run; nothing is baked into the image. | [@derpyplops](https://github.com/derpyplops) | With every agreement |
| [`ui/`](ui/) | The agreement UI: edit, review, sign and run agreements; show attestation and runs. Never part of the image. | [@derpyplops](https://github.com/derpyplops) | Independently |
| [`logger/`](logger/) | The logger's side: a server that runs next to the logging proxy, gives the UI log metadata and seals the chosen records to the box. Its own image; never part of the box image. | [@TDDY27](https://github.com/TDDY27) | Independently |

Shared material lives at the root: `docs/` (specs), `.github/` (workflows), `.dockerignore` (the image build allowlist; the build context is this directory).

## Quick start

The box, with Python 3.12+ and [uv](https://docs.astral.sh/uv/), on Linux x86_64 (the box's worker sandbox uses seccomp and refuses other platforms; the UI and the logger run anywhere):

```sh
cd static
uv sync --locked
make check          # lint + tests
make image          # needs Docker; builds the enclave image from the repository root
```

`make check` ends with pytest's summary line, `N passed`. From the repository root, `make check` runs the checks of all three parts in the order CI runs them.

The box's own README is at [static/README.md](static/README.md).

## Contributing, security and licence

- **Contributing:** [CONTRIBUTING.md](CONTRIBUTING.md); coding agents start at [AGENTS.md](AGENTS.md).
- **Security:** report vulnerabilities privately, as [SECURITY.md](SECURITY.md) describes, not in a public issue.
- **Citation:** [CITATION.cff](CITATION.cff) ("Cite this repository" in the GitHub sidebar).
- **Licence:** [Apache-2.0](LICENSE).

Led by [Lucid Computing](https://lucidcomputing.ai).
