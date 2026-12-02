import { combineLine, filterLine } from "../plan/filter";
import { LOG_SOURCES } from "../plan/mockLogs";
import { parseQuery, queryLine } from "../plan/query";
import type { NodeType, PlanNode } from "../plan/types";

/** Each kind has a name and one sentence on why the block exists; its symbol is `.sym--<type>` in styles.css. */
export const NODE_META: Record<NodeType, { label: string; blurb: string }> = {
  input_logs: {
    label: "Log Source",
    blurb: "Fixes which logs the box may read before anything runs, so the audit cannot reach beyond what both parties agreed to.",
  },
  filter_logs: {
    label: "Rules filter",
    blurb: "Keeps only the records that match its rules. Kept for plans made with it; new plans use Filter.",
  },
  combine_logs: {
    label: "AND / OR",
    blurb: "Joins two sets of records by record id.",
  },
  classifier: {
    label: "Audit",
    blurb: "Asks the model about each item. Labels: it picks one of your labels, with a score. Free answer: your own prompt and a declared output.",
  },
  run_python: {
    label: "Code",
    blurb: "Anything plain Python can compute between blocks, in code both parties read and signed; it runs sealed, with no files, network or model.",
  },
  run_llm: {
    label: "Audit",
    blurb: "Asks the model about each item. Labels: it picks one of your labels, with a score. Free answer: your own prompt and a declared output.",
  },
  final_report: {
    label: "Report",
    blurb: "What leaves the box. Numbers: the results of Audit or Code you name. Records: facts about the records that reach it, and the records if ticked.",
  },
  records_report: {
    label: "Report",
    blurb: "What leaves the box. Numbers: the results of Audit or Code you name. Records: facts about the records that reach it, and the records if ticked.",
  },
};

/**
 * A kind as a person sees it: the node types, plus Query (a Code block the builder writes,
 * see plan/query.ts), AND and OR (one node type, combine_logs, by its op), and Filter
 * (filter_logs asking the model; filter_logs by rules is the old Rules filter).
 */
export type BlockKind = NodeType | "query" | "and" | "or" | "filter_llm";

export const BLOCK_META: Record<BlockKind, { label: string; blurb: string }> = {
  ...NODE_META,
  query: {
    label: "Query",
    blurb: "Decides what one model question covers: one session or one record, and how many records at most.",
  },
  filter_llm: {
    label: "Filter",
    blurb: "Asks the model one yes or no question about each record or session; yes keeps it.",
  },
  and: {
    label: "AND",
    blurb: "Keeps the records that are in both A and B.",
  },
  or: {
    label: "OR",
    blurb: "Keeps the records that are in A or in B, each once.",
  },
};

export const kindOf = (n: PlanNode): BlockKind =>
  n.type === "combine_logs"
    ? n.config.op
    : n.type === "filter_logs" && n.config.mode === "llm"
      ? "filter_llm"
      : parseQuery(n)
        ? "query"
        : n.type;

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

export const MODEL_OPTIONS = ["gpt-oss-safeguard-120b", "gpt-oss-120b", "llama-3.3-70b-instruct", "qwen3-32b"];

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
