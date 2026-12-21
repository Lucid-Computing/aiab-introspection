# Security

## Reporting a vulnerability

Report privately through [GitHub's private vulnerability reporting](https://github.com/Lucid-Computing/aiab-introspection/security/advisories/new). If that form is unavailable, email jonathan.ng@lucidcomputing.ai. Do not open a public issue, and do not include real log contents or keys in the report.

We acknowledge a report within three working days and agree a disclosure date with you, normally within 90 days.

## What counts

- The box accepting a plan, record set or certificate that its measured trust roots should reject: a forged or tampered signature, a plan the parties did not both sign, records outside the agreed scope, or a broken hash chain.
- An auditor client (`python -m auditor.baked`, the UI's Runs page) accepting a box whose attestation, release pins or manifest do not match, or a report whose signature does not verify.
- Anything that lets record contents leave the box other than through the plan's signed report, or that lets the UI or logger serve the text of a proxied call.
- A way to make the tool report a check as passed when it did not run.
- Secrets, personal data or code execution exposed by the box, the UI, the logger or CI.

## Scope

In scope: the `master` and `dev` branches, and the live audit API named in the README.

Out of scope: the documented prototype shortcuts (for example, the UI server holding both parties' root keys; see [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md), "Prototype shortcut"), the limits [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md) already states, and vulnerabilities in dependencies, Tinfoil or the CPU's confidential-computing hardware, which go to their own projects.

This is a research prototype. It has not had an independent security audit.
