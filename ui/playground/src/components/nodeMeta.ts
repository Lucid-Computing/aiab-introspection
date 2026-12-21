import { combineLine, filterLine } from "../plan/filter";
import { LOG_SOURCES } from "../plan/mockLogs";
import { parseQuery, queryLine } from "../plan/query";
import type { NodeType, PlanNode } from "../plan/types";

/** Each kind has a name and one sentence on why the block exists; its symbol is `.sym--<type>` in styles.css. */
export const NODE_META: Record<NodeType, { label: string; blurb: string }> = {
  input_logs: {
    label: "Log Source",
    blurb: "Names the log source and the sessions a run sends to the box. The box keeps only the records of the sessions named here; it does not read the source's name.",
  },
  filter_logs: {
    label: "Filter",
    blurb: "Keeps only the records that match its rules, or that the auditor LLM answers yes for.",
  },
  combine_logs: {
    label: "AND / OR",
    blurb: "Joins two sets of records by record id. It joins records, not answers: it cannot read an Auditor LLM block.",
  },
  // One block to a person, "Auditor LLM", in two modes: a classifier node (a label and a
  // score for each item) and a run_llm node (a free prompt). See plan/ops.ts, LlmMode.
  classifier: {
    label: "Auditor LLM",
    blurb: "Asks the auditor LLM one fixed question about each item and keeps only a label and a score, so nothing the model writes can leave the box.",
  },
  run_python: {
    label: "Code",
    blurb: "Anything plain Python can compute between blocks, in code both parties read and signed; it runs sealed, with no files, network or model.",
  },
  run_llm: {
    label: "Auditor LLM",
    blurb: "Asks the auditor LLM with your own prompt, for a question a label cannot answer; its output shape is declared and checked.",
  },
  final_report: {
    label: "Report",
    blurb: "Names the values the box releases as the result of a run. Whole numbers below Min count are released as 0; yes/no values, shares and scores are released as they are.",
  },
  records_report: {
    label: "Records report",
    blurb: "Says how many records reached it, from how many sessions, of which kinds and when. Ticked, it also releases the records.",
  },
};

/**
 * A kind as a person sees it: the node types, plus Query (a Code block the builder writes,
 * see plan/query.ts), and AND and OR (one node type, combine_logs, by its op). The other
 * way round, Auditor LLM is one block for two node types (classifier and run_llm).
 */
export type BlockKind = NodeType | "query" | "and" | "or";

export const BLOCK_META: Record<BlockKind, { label: string; blurb: string }> = {
  ...NODE_META,
  query: {
    label: "Query",
    blurb: "Cuts the records into items: the texts the auditor LLM is asked about, one at a time.",
  },
  and: {
    label: "AND",
    blurb: "Keeps the records that are in both A and B. It joins records, not answers: it cannot read an Auditor LLM block.",
  },
  or: {
    label: "OR",
    blurb: "Keeps the records that are in A or in B, each once. It joins records, not answers: it cannot read an Auditor LLM block.",
  },
};

export const kindOf = (n: PlanNode): BlockKind =>
  n.type === "combine_logs" ? n.config.op : parseQuery(n) ? "query" : n.type;

/** The log sources a Log Source can name: the ids the agreement UI reads (server/config.py). */
export const SOURCE_OPTIONS: { id: string; label: string }[] = [
  { id: "prod", label: "Prod Agent Logs" },
  { id: "dev", label: "Dev Agent Logs" },
  { id: "slack", label: "Slack Logs" },
  { id: "github", label: "GitHub Logs" },
  { id: "plant", label: "Plant Logs" },
];
export const sourceLabel = (id: string) => SOURCE_OPTIONS.find((o) => o.id === id)?.label ?? id;
/** In agreement mode the server says which sources it offers (its AIAB_LOG_SOURCES); the list above is the standalone playground's. */
export function setSourceOptions(list: { id: string; label: string }[]): void {
  if (list.length) SOURCE_OPTIONS.splice(0, SOURCE_OPTIONS.length, ...list);
}

/** The one line a block shows under its title: the setting worth seeing without opening it. */
export function line(n: PlanNode): string {
  switch (n.type) {
    case "input_logs": {
      const c = n.config;
      const parts = [LOG_SOURCES[c.source]?.label ?? sourceLabel(c.source)];
      if (c.input_scope.agents.length) parts.push(`${c.input_scope.agents.length} agent${c.input_scope.agents.length === 1 ? "" : "s"}`);
      if (c.filter.sessions?.length) parts.push(`${c.filter.sessions.length} session${c.filter.sessions.length === 1 ? "" : "s"}`);
      if (c.filter.keywords.length) parts.push(`${c.filter.keywords.length} keyword${c.filter.keywords.length === 1 ? "" : "s"}`);
      return parts.join(" · ");
    }
    case "filter_logs":
      return filterLine(n);
    case "combine_logs":
      return combineLine(n);
    case "classifier": {
      const c = n.config;
      const labels = c.labels.map((l) => l.name).join(", ");
      return labels ? `labels: ${labels}` : "no labels yet";
    }
    case "run_python": {
      const q = parseQuery(n);
      if (q) return queryLine(q);
      const lines = n.config.code.trimEnd().split("\n").length;
      return `${lines} line${lines === 1 ? "" : "s"} of Python → ${n.config.output.type}`;
    }
    case "run_llm":
      return `${n.config.model.id} → ${n.config.output.type}`;
    case "final_report": {
      const f = n.config.fields.map((x) => x.name).join(", ");
      return f ? `releases: ${f}` : "no fields yet";
    }
    case "records_report": {
      const c = n.config;
      const facts = `${c.metadata.length} fact${c.metadata.length === 1 ? "" : "s"}`;
      return c.records ? `${facts} · up to ${c.records.max_records} records` : facts;
    }
  }
}
