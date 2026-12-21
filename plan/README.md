# The example audit agreement

This folder is an agreement in the current format, used by the CLI commands in
[docs/BAKED_PLAN_OPERATIONS.md](../docs/BAKED_PLAN_OPERATIONS.md). It is not baked into
any image: a run sends it, signatures included, to the box, which verifies it for that run.

- `plan.json`: the plan, schema `aiab-plan-ir/v0`, a graph of nodes (`input_logs`,
  `classifier`, `run_python`, `run_llm`, `final_report`) with per-run limits. The plan
  digest covers this file only, byte for byte.
- `signatures/lab.sig`, `signatures/auditor.sig`: the two parties' signatures over the
  plan digest. They predate signing-key certificates (1 Nov 2026), so the folder has no
  `lab.cert` or `auditor.cert`, and `python -m aiab.baked.check ../plan` reports
  `invalid_certificate` on it as committed. Re-sign it with certified keys, as the
  operations doc describes, to make it pass.
- `tests/transcripts/`, `tests/expected.json`: synthetic transcripts and the expected
  results for a dry run (`python -m aiab.dryrun ../plan --mock` from `static/`). A mock
  run is never evidence.
