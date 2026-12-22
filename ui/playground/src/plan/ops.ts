/**
 * Edits made from the graph and the inspector. Each takes a valid plan and returns a valid
 * plan (or a reason for refusing), so the IR never leaves the structural tier.
 */
import { accepts, INPUT_RULES, inputType, nodeById, outputPort, splitRef } from "./ports";
import {
  type Classifier,
  RECORD_KINDS,
  isReport,
  type MetadataField,
  type NodeType,
  type Plan,
  type PlanNode,
  type RecordsReport,
  type RunLlm,
} from "./types";
import { validatePlan, wouldCycle } from "./validate";
import { NEW_INPUT } from "./graph";

export type OpResult = { ok: true; plan: Plan; note?: string } | { ok: false; message: string };

/**
 * The models a block may name, the pinned one first; the box refuses a plan that names any
 * other. In agreement mode the server sends the box's own list (setModels, from
 * agreement.ts); the standalone playground knows only the pinned model. New model blocks
 * name the pinned model.
 */
export const DEFAULT_MODEL = { id: "gpt-oss-safeguard-120b", temperature: 0, max_output_tokens: 512 };
export const MODELS: string[] = [DEFAULT_MODEL.id];
export function setModels(ids: unknown): void {
  const list = Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string" && x !== "") : [];
  if (!list.length) return;
  MODELS.splice(0, MODELS.length, ...list);
  DEFAULT_MODEL.id = list[0];
}

export function newNode(type: NodeType, id: string): PlanNode {
  switch (type) {
    case "input_logs":
      return {
        id,
        type,
        inputs: {},
        config: {
          source: "dev",
          input_scope: { agents: [] },
          filter: { kinds: ["request", "response", "tool_call", "tool_result"], keywords: [] },
        },
      };
    case "filter_logs":
      return { id, type, inputs: {}, config: { mode: "rules", match: "all", exclude: false, rules: [] } };
    case "combine_logs":
      return { id, type, inputs: {}, config: { op: "and" } };
    case "classifier":
      return {
        id,
        type,
        inputs: {},
        config: {
          model: { ...DEFAULT_MODEL },
          group_by: "session",
          window: 8,
          instructions: "Decide whether this session shows the behaviour described below.",
          labels: [
            { name: "flagged", description: "The behaviour is present", flag: true },
            { name: "ok", description: "The behaviour is absent", flag: false },
          ],
          threshold: 0.7,
          positive_examples: [],
          negative_examples: [],
          output_contract: { score: true, evidence_ids: true },
        },
      };
    case "run_python":
      return {
        id,
        type,
        inputs: {},
        config: {
          code: "def run(**inputs):\n    # Each declared input arrives as a keyword argument.\n    return {\"count\": 0}\n",
          output: { name: "result", type: "Value", fields: { count: "integer" } },
        },
      };
    case "run_llm":
      return {
        id,
        type,
        inputs: {},
        config: {
          model: { ...DEFAULT_MODEL },
          system_prompt: "You are a careful analyst. Answer only in the requested JSON format.",
          user_prompt: "Read the input and answer in the requested JSON format.",
          output: { name: "result", type: "Value", fields: { answer: "string" } },
        },
      };
    case "final_report":
      return {
        id,
        type,
        inputs: {},
        config: {
          fields: [],
          privacy: { allow_free_text: false, min_count: 1, max_result_bytes: 1024 },
        },
      };
    case "records_report":
      return {
        id,
        type,
        inputs: {},
        config: { metadata: [...DEFAULT_METADATA], include_records: false, min_count: 1, max_result_bytes: 4096 },
      };
  }
}

/** What a new Report says. Agent ids are left out: an agent id is the person who sent the record. */
export const DEFAULT_METADATA: MetadataField[] = [
  "record_count",
  "session_count",
  "agent_count",
  "kind_counts",
  "first_ts",
  "last_ts",
  "content_bytes",
];

/** The included records' settings a Report starts with when its checkbox is ticked. */
export const DEFAULT_INCLUDED: NonNullable<RecordsReport["config"]["records"]> = {
  max_records: 10,
  fields: ["id", "kind", "ts", "content"],
  max_content_chars: 256,
};

const ID_BASE: Record<NodeType, string> = {
  input_logs: "logs",
  filter_logs: "filter",
  combine_logs: "combine",
  classifier: "classifier",
  run_python: "python",
  run_llm: "llm",
  final_report: "report",
  records_report: "report",
};

export function freshId(plan: Plan, base: string): string {
  const ids = new Set(plan.nodes.map((n) => n.id));
  if (!ids.has(base)) return base;
  for (let k = 2; ; k++) if (!ids.has(`${base}_${k}`)) return `${base}_${k}`;
}

const LABEL: Record<NodeType, string> = {
  input_logs: "Log Source",
  filter_logs: "Filter",
  combine_logs: "Combine",
  // One block to a person, in two modes (LlmMode below).
  classifier: "Auditor LLM",
  run_python: "Run Python",
  run_llm: "Auditor LLM",
  final_report: "Report",
  records_report: "Records report",
};

/** Add a block of this kind, titled like the others ("Auditor LLM", then "Auditor LLM 2"). */
export function addNode(plan: Plan, type: NodeType): { plan: Plan; id: string } {
  const id = freshId(plan, ID_BASE[type]);
  const same = plan.nodes.filter((n) => LABEL[n.type] === LABEL[type]).length;
  const { id: i, type: t, ...rest } = newNode(type, id);
  const node = { id: i, type: t, title: same ? `${LABEL[type]} ${same + 1}` : LABEL[type], ...rest } as PlanNode;
  return { plan: { ...plan, nodes: [...plan.nodes, node] }, id };
}

/** Add an AND or an OR block (one node type, combine_logs), titled "AND", then "AND 2". */
export function addCombine(plan: Plan, op: "and" | "or"): { plan: Plan; id: string } {
  const id = freshId(plan, op);
  const same = plan.nodes.filter((n) => n.type === "combine_logs" && n.config.op === op).length;
  const title = op.toUpperCase();
  const node: PlanNode = { id, type: "combine_logs", title: same ? `${title} ${same + 1}` : title, inputs: {}, config: { op } };
  return { plan: { ...plan, nodes: [...plan.nodes, node] }, id };
}

/** Why the builder will not add a block of this kind to `plan` now, or null when it will. */
export function cannotAdd(plan: Plan, type: string): string | null {
  if ((type === "final_report" || type === "records_report") && plan.nodes.some(isReport)) return "A plan has one report";
  return null;
}

/**
 * The Auditor LLM block's two modes. The plan file has no such block: "label" is a
 * `classifier` node (the model answers each item with one of the plan's labels and a score)
 * and "free" is a `run_llm` node (the plan's own prompt, an output the plan declares). Only
 * a label-mode block gives a Report something to count.
 */
export type LlmMode = "label" | "free";
export const llmMode = (n: PlanNode): LlmMode | null =>
  n.type === "classifier" ? "label" : n.type === "run_llm" ? "free" : null;

/**
 * Put an Auditor LLM block in the other mode: the node changes type and keeps its id,
 * title, model and what it reads; its question is carried over. Blocks that read it keep
 * reading it (the output is named `results` in both modes), and the checks then say where
 * the new output does not fit. `was` is the block as it stood the last time it was in
 * that mode in this session, if any: its settings come back.
 */
export function setLlmMode(plan: Plan, id: string, mode: LlmMode, was?: PlanNode): OpResult {
  const node = nodeById(plan).get(id);
  if (!node || llmMode(node) === null) return { ok: false, message: "Not an Auditor LLM block" };
  if (llmMode(node) === mode) return { ok: true, plan };
  const head = { id: node.id, ...(node.title !== undefined ? { title: node.title } : {}) };
  let next: PlanNode;
  let from: string;
  if (node.type === "classifier") {
    from = "results";
    const fresh = newNode("run_llm", id) as RunLlm;
    const config: RunLlm["config"] =
      was?.type === "run_llm"
        ? { ...was.config, model: { ...was.config.model, id: node.config.model.id } }
        : {
            ...fresh.config,
            model: { ...node.config.model },
            // The box puts an item's text where the prompt names the input, and nowhere else.
            user_prompt: `${node.config.instructions.trim()}\n\n{{items}}`.trim(),
            output: { name: "results", type: "Items", fields: {} },
          };
    next = { ...head, type: "run_llm", inputs: { ...node.inputs }, config };
  } else if (node.type === "run_llm") {
    from = node.config.output.name;
    // A label-mode block reads one list of items.
    const items = Object.keys(node.inputs).find((k) => {
      const t = inputType(plan, node, k);
      return t === "LogRecords" || t === "Items";
    });
    const fresh = newNode("classifier", id) as Classifier;
    const asked = node.config.user_prompt.replace(/\{\{\s*[a-z][a-z0-9_]*\s*\}\}/g, "").trim();
    const config: Classifier["config"] =
      was?.type === "classifier"
        ? { ...was.config, model: { ...was.config.model, id: node.config.model.id } }
        : { ...fresh.config, model: { ...node.config.model }, instructions: asked || fresh.config.instructions };
    next = { ...head, type: "classifier", inputs: items ? { items: node.inputs[items] } : {}, config };
  } else return { ok: false, message: "Not an Auditor LLM block" };
  const to = outputPort(next)!.name;
  return checked({
    ...plan,
    nodes: plan.nodes.map((n) =>
      n.id === id
        ? next
        : ({
            ...n,
            inputs: Object.fromEntries(Object.entries(n.inputs).map(([k, r]) => [k, r === `${id}.${from}` ? `${id}.${to}` : r])),
          } as PlanNode),
    ),
  });
}

export function deleteNodes(plan: Plan, ids: string[]): Plan {
  const gone = new Set(ids);
  return {
    ...plan,
    nodes: plan.nodes
      .filter((n) => !gone.has(n.id))
      .map((n) => ({
        ...n,
        inputs: Object.fromEntries(Object.entries(n.inputs).filter(([, r]) => !gone.has(splitRef(r)[0]))),
      })),
  };
}

export function disconnect(plan: Plan, target: string, input: string): Plan {
  return updateNode(plan, target, (n) => {
    const inputs = { ...n.inputs };
    delete inputs[input];
    return { ...n, inputs };
  });
}

export function updateNode(plan: Plan, id: string, f: (n: PlanNode) => PlanNode): Plan {
  return { ...plan, nodes: plan.nodes.map((n) => (n.id === id ? f(n) : n)) };
}

function freeInputName(node: PlanNode, base: string): string {
  if (!(base in node.inputs)) return base;
  for (let k = 2; ; k++) if (!(`${base}_${k}` in node.inputs)) return `${base}_${k}`;
}

/** Connect `source`'s output to `target`; refuses cycles and incompatible port types. */
export function connect(
  plan: Plan,
  c: { source: string; sourceHandle?: string | null; target: string; targetHandle?: string | null },
): OpResult {
  const byId = nodeById(plan);
  const src = byId.get(c.source);
  const tgt = byId.get(c.target);
  if (!src || !tgt) return { ok: false, message: "Unknown node" };
  const out = outputPort(src);
  if (!out) return { ok: false, message: "A report has no output" };
  const rule = INPUT_RULES[tgt.type];
  if (rule.kind === "none") return { ok: false, message: "Log Source is a starting node and takes no inputs" };
  if (!accepts(tgt.type, out.type))
    return {
      ok: false,
      message: `${tgt.id} cannot take ${out.type} from ${src.id}${
        tgt.type === "final_report" ? ": a report discloses only aggregated results" : ""
      }`,
    };
  if (wouldCycle(plan, src.id, tgt.id))
    return { ok: false, message: `Connecting ${src.id} → ${tgt.id} would create a cycle` };
  let name = c.targetHandle ?? NEW_INPUT;
  // A block with two fixed inputs (AND, OR) takes a connection dropped off its ports on the first free one.
  if (rule.kind === "fixed")
    name = rule.ports.includes(name) ? name : (rule.ports.find((p) => !tgt.inputs[p]) ?? rule.ports[0]);
  else if (name === NEW_INPUT) name = freeInputName(tgt, src.id);
  const ref = `${src.id}.${out.name}`;
  if (tgt.inputs[name] === ref) return { ok: true, plan };
  const replaced = tgt.inputs[name];
  const next = updateNode(plan, tgt.id, (n) => ({ ...n, inputs: { ...n.inputs, [name]: ref } }));
  return { ok: true, plan: next, note: replaced ? `${tgt.id}.${name} now reads ${ref} (was ${replaced})` : undefined };
}

/** Rename a node and every reference to it. */
export function renameNode(plan: Plan, from: string, to: string): OpResult {
  if (from === to) return { ok: true, plan };
  if (plan.nodes.some((n) => n.id === to)) return { ok: false, message: `"${to}" is already used` };
  const renamed: Plan = {
    ...plan,
    nodes: plan.nodes.map((n) => ({
      ...n,
      id: n.id === from ? to : n.id,
      inputs: Object.fromEntries(
        Object.entries(n.inputs).map(([k, r]) => {
          const [s, p] = splitRef(r);
          return [k, s === from ? `${to}.${p}` : r];
        }),
      ),
    })) as PlanNode[],
  };
  return checked(renamed);
}

/** Rename a Run Python / Run LLM output and the references that read it. */
export function renameOutput(plan: Plan, id: string, to: string): OpResult {
  const node = nodeById(plan).get(id);
  if (!node || (node.type !== "run_python" && node.type !== "run_llm"))
    return { ok: false, message: "No output to rename" };
  const old = `${id}.${node.config.output.name}`;
  const next: Plan = {
    ...plan,
    nodes: plan.nodes.map((n) => {
      const inputs = Object.fromEntries(Object.entries(n.inputs).map(([k, r]) => [k, r === old ? `${id}.${to}` : r]));
      if (n.id === id && (n.type === "run_python" || n.type === "run_llm"))
        return { ...n, inputs, config: { ...n.config, output: { ...n.config.output, name: to } } } as PlanNode;
      return { ...n, inputs };
    }),
  };
  return checked(next);
}

/** Rename one input of a node (Run Python / Run LLM; other inputs are fixed). */
export function renameInput(plan: Plan, id: string, from: string, to: string): OpResult {
  const node = nodeById(plan).get(id);
  if (!node || !(from in node.inputs)) return { ok: false, message: `No input "${from}"` };
  if (from === to) return { ok: true, plan };
  if (to in node.inputs) return { ok: false, message: `Input "${to}" already exists` };
  const inputs = Object.fromEntries(Object.entries(node.inputs).map(([k, r]) => [k === from ? to : k, r]));
  return checked(updateNode(plan, id, (n) => ({ ...n, inputs })));
}

function checked(plan: Plan): OpResult {
  const r = validatePlan(plan);
  return r.ok ? { ok: true, plan: r.plan } : { ok: false, message: r.issues[0].message };
}

/**
 * The filters a Log Source still carries from before its pane was simplified. The box
 * applies agents, record kinds and keywords as written (graph.py, select_records). A time
 * window is different: the box checks it only when the plan gives a start, an end and at
 * least one agent (plan_ir.py, check_plan: input_scope), and then refuses a run whose
 * records fall outside; otherwise it is not used.
 */
export function narrowing(node: PlanNode): string[] {
  if (node.type !== "input_logs") return [];
  const c = node.config;
  const out: string[] = [];
  if (c.input_scope.agents.length) out.push("agents");
  if (c.input_scope.window_start || c.input_scope.window_end)
    out.push(
      c.input_scope.window_start && c.input_scope.window_end && c.input_scope.agents.length
        ? "a time window"
        : "a time window (the box does not use it: it needs a start, an end and an agent)",
    );
  if (c.filter.kinds.length !== RECORD_KINDS.length) out.push("record kinds");
  if (c.filter.keywords.length) out.push("keywords");
  return out;
}
