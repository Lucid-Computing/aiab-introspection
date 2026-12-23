# ui/playground: the plan builder

The editor for audit plans: a graph of blocks, saved as `plan.json`. The
menu offers Log Source, Query, Auditor LLM, AND, OR and Report; a plan that holds a Filter,
a Code block or a Records report still loads and edits, they are only off the menu.

Three menu entries are not node types of the plan file, which is unchanged:

- **Auditor LLM** is one block in two modes, chosen in its settings under Answer. "A label
  and a score for each item" is a `classifier` node: the auditor LLM answers each item with
  one of the plan's labels, and a Report can count the answers. "Free prompt" is a `run_llm`
  node: the plan's own prompt and declared output. The menu adds the block in label mode. A
  plan with a `classifier` or a `run_llm` node loads as an Auditor LLM block in that mode and
  saves back the same node (`setLlmMode` in `src/plan/ops.ts` is the only thing that changes
  one into the other).
- **Query** is a `run_python` node whose code the builder writes (`src/plan/query.ts`).
- **AND** and **OR** are one node type, `combine_logs`, by its `op`.

Each card
shows what the block reads and the type and shape of what it produces, so types can be checked
across every connection. The same rules run in the box (`static/aiab/baked/plan_ir.py`): a plan that is
valid here is a plan the box loads.

## What it says about the box

The box reads `plan.json` and nothing else (`static/aiab/baked/graph.py`, `run_plan`); the
only Python it runs from a plan is the `code` text of a Code or Query block. The builder
shows the box's side in three places, none of them invented:

- **In the plan file**, at the foot of every block's settings: the block's node as
  `plan.json` holds it, with every setting the box reads, also those with no control. The
  toolbar's toggle shows the whole file.
- **What the auditor LLM is sent**, for a block that asks the model: the system and user
  messages as the box builds them, with ⟨…⟩ where it puts a text at run time.
  `src/plan/prompt.ts` is a copy of `static/aiab/baked/prompts.py`;
  `src/plan/fixtures/prompts.json` holds what the box's own functions return and is checked
  on both sides (`prompt.test.ts` here, `ui/tests/test_prompt_preview.py` against the box).
  When the box's prompt changes, that server test fails and says how to refresh the file.
- **Python the box runs**, for a Query block: the text the builder wrote from its settings.

Two modes, one bundle:

- **Agreement mode**, embedded in the agreement UI's plan page at
  `/audit-plan-playground/?agreement=<id>` (`src/agreement.ts`): the plan comes from
  `GET /a/<id>/plan.json` and goes back with `PUT`; the server runs the box's loader on every
  save and answers with its reasons, which the builder shows on the nodes. Each change is saved
  by itself, one second after the last edit, unless the plan has errors; a note says when the
  last save was. Nothing is kept in the browser. `&readonly=1` turns editing off.
- **Standalone playground**, without the parameter: sample plans (the first is the deployed
  plan, read from `plan/plan.json` at build time), localStorage, Export / Import. Nothing runs
  and nothing is sent anywhere.

## Run it

```sh
cd ui/playground
pnpm install
pnpm dev            # http://localhost:5174/audit-plan-playground/
```

Or build it and let the agreement UI serve it behind its login:

```sh
pnpm build          # writes dist/ (git-ignored)
cd .. && make dev   # http://127.0.0.1:8090/audit-plan-playground/
```

Checks: `pnpm test` (Vitest, the plan layer) and `pnpm typecheck`.

## How it is built

One canonical **Plan IR** (`src/plan/types.ts`, Zod schemas and TypeScript types). The graph
and the plan file are two projections of it:

| File | What it is |
| --- | --- |
| `src/plan/types.ts` | The IR: plan, eight node types, their configs. Canvas positions (`Layout`) are separate. |
| `src/plan/filter.ts`, `pattern.ts` | Filter rules and the regex subset, checked as the box checks them; what a Filter keeps from the sample logs. |
| `src/plan/ports.ts` | Typed ports: each node's output, which inputs it takes, the one compatibility table. |
| `src/plan/validate.ts` | The gate into the IR: schema, unique ids, references that resolve, no cycles. |
| `src/plan/lint.ts` | Problems in a valid plan (type mismatches, missing inputs, report fields that do not resolve). Shown, not blocking. |
| `src/plan/json.ts` | IR ↔ `plan.json` text (keys sorted, as it is saved), with errors mapped to line numbers; export/import with a separate `layout` object. |
| `src/plan/prompt.ts` | What the box sends the auditor LLM for a block: a copy of the box's prompt code, held to it by `fixtures/prompts.json`. |
| `src/plan/spec.ts`, `shape.ts` | What each block hands on, field by field, as the box produces it. |
| `src/plan/graph.ts` | IR ↔ React Flow nodes and edges. Each input binding is one edge. |
| `src/plan/ops.ts` | Graph and inspector edits: add, delete, connect (refuses cycles and type mismatches), rename, and the Auditor LLM block's two modes. |
| `src/plan/report.ts` | What a Final Report field may read: declared Value fields, or aggregates of classifications. |
| `src/plan/released.ts` | What leaves the box: each report field with its type, its meaning in plain words and an example value. The agreement UI's pages show the same text (`ui/server/released.py`); `fixtures/released.json` holds the two to one wording. |
| `src/plan/mockLogs.ts`, `samples.ts` | Synthetic log sources and the example plans of the standalone playground. |
| `src/state/store.ts` | Editor state: the last valid plan, layout, the code text, persistence. |
| `src/components/` | Toolbar (`App.tsx`), menu, canvas, node view, inspector, the plan file pane. |

Connections are input bindings on the consuming node, `inputs: { name: "<node>.<output>" }`,
so one output can feed several nodes and Run Python / Run LLM can take several named inputs.
The Final Report is a sink with exactly one input, `result`; its fields are the shape it
releases, each read from that input. An imported file that does not parse, fails the schema or breaks the
graph (unknown ids, dangling references, cycles) is not loaded: the builder keeps the plan it had and says why.

The styles are the agreement UI's own `ui/assets/swiss.css` and `aiab.css`, imported
directly.
