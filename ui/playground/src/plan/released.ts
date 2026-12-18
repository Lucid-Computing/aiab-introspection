/**
 * What leaves the box: the report's result, field by field, as a person reads it. Each field
 * has its type, what it means in plain words and an example value; the examples together are
 * the JSON shape of the signed report's result. Worked out from the plan alone, by the rules
 * the box derives its result schema with (static/aiab/baked/plan_ir.py: resolve_report_path,
 * report_schema, records_report_schema). The agreement UI's pages show the same text
 * (ui/server/released.py); fixtures/released.json holds the two to one wording.
 */
import { inputType, nodeById, splitRef } from "./ports";
import { parseQuery } from "./query";
import { fieldPath, reportSource, resolveReportPath } from "./report";
import {
  type Classifier,
  type FinalReport,
  METADATA_FIELDS,
  type MetadataField,
  type Plan,
  type PlanNode,
  RECORD_KINDS,
  type RecordField,
  type RecordsReport,
  isReport,
} from "./types";

export interface ReleasedField {
  name: string;
  /** "boolean", "integer", "list of string"… */
  type: string;
  meaning: string;
  /** A value of the right shape, invented: not from any log. */
  example: unknown;
  /** Why the field cannot be worked out, when it cannot: the box would refuse the plan. */
  problem?: string;
}

export interface Released {
  fields: ReleasedField[];
  /** Short sentences a reader needs to read the fields right (what an item is, small counts). */
  notes: string[];
  /** The result as JSON, keys sorted as the signed report sorts them. */
  example: Record<string, unknown>;
}

const blockName = (n: PlanNode) => n.title || n.id;

/** What a path into the answers of an Auditor LLM in label mode (a classifier node) means. Null when it is not one of the five. */
export function aggregateMeaning(path: string): string | null {
  const [head, label, ...rest] = path.split(".");
  if (rest.length) return null;
  if (label === undefined)
    return head === "count" ? "number of items judged" : head === "max_score" ? "highest score of any item, 0 to 1" : null;
  if (!label) return null;
  if (head === "count") return `number of items labelled ${label}`;
  if (head === "proportion") return `share of items labelled ${label}, 0 to 1`;
  if (head === "any") return `true if any item got the label ${label}`;
  return null;
}

/** What a field read at `path` means, given the block the report reads. */
export function pathMeaning(source: PlanNode | undefined, path: string): string {
  if (source?.type === "classifier") return aggregateMeaning(path) ?? path;
  return source ? `${path}, as ${blockName(source)} returns it` : path;
}

const AGGREGATE_EXAMPLE: Record<string, unknown> = { count: 12, max_score: 0.93, proportion: 0.25, any: true };
const TYPE_EXAMPLE: Record<string, unknown> = { boolean: true, integer: 3, number: 0.5, string: "text" };

/** One sentence on what the Auditor LLM (a classifier node) counts: an "item" is not always a session. */
export function itemNote(plan: Plan, classifier: Classifier): string | null {
  const ref = classifier.inputs.items;
  const source = ref ? nodeById(plan).get(splitRef(ref)[0]) : undefined;
  if (!source) return null;
  const query = parseQuery(source);
  const cut =
    inputType(plan, classifier, "items") === "LogRecords"
      ? { per: classifier.config.group_by, window: classifier.config.window }
      : query;
  if (!cut) return "An item is one entry of the list the Auditor LLM reads.";
  if (cut.per === "record") return "An item is one record.";
  return `An item is up to ${cut.window} record${cut.window === 1 ? "" : "s"} of one session; a longer session is several items.`;
}

function finalReport(plan: Plan, report: FinalReport): Released {
  const source = reportSource(plan, report);
  const fields = report.config.fields.map((f): ReleasedField => {
    const path = fieldPath(f);
    const r = resolveReportPath(plan, report, path);
    if (!r.ok) return { name: f.name, type: f.type, meaning: path, example: null, problem: r.message };
    const head = path.split(".")[0];
    const label = path.split(".")[1];
    return {
      name: f.name,
      type: f.type,
      meaning: pathMeaning(source, path),
      example:
        source?.type !== "classifier" ? TYPE_EXAMPLE[f.type] : head === "count" && label ? 3 : AGGREGATE_EXAMPLE[head],
    };
  });
  const notes: string[] = [];
  if (source?.type === "classifier") {
    const item = itemNote(plan, source);
    if (item) notes.push(item);
    if (source.config.threshold !== undefined)
      notes.push(`An item scored below ${source.config.threshold} is labelled abstain.`);
  }
  if (report.config.privacy.min_count > 1) notes.push(`A count below ${report.config.privacy.min_count} is reported as 0.`);
  return { fields, notes, example: exampleOf(fields) };
}

const METADATA: Record<MetadataField, Omit<ReleasedField, "name">> = {
  record_count: { type: "integer", meaning: "records that reached the report", example: 75 },
  session_count: { type: "integer", meaning: "sessions they belong to", example: 12 },
  agent_count: { type: "integer", meaning: "agents (who sent them)", example: 4 },
  agent_ids: { type: "list of string", meaning: "the agents, at most 64", example: ["agent-1", "agent-2"] },
  kind_counts: {
    type: "object",
    meaning: "records of each kind",
    example: Object.fromEntries(RECORD_KINDS.map((k, i) => [k, [20, 30, 12, 13][i]])),
  },
  first_ts: { type: "string", meaning: "earliest record", example: "2026-01-05T09:00:00Z" },
  last_ts: { type: "string", meaning: "latest record", example: "2026-01-05T17:30:00Z" },
  content_bytes: { type: "integer", meaning: "bytes of text in all of them", example: 48210 },
};
const RECORD_EXAMPLE: Record<RecordField, unknown> = {
  id: "record-1",
  session_id: "session-1",
  agent_id: "agent-1",
  kind: "request",
  ts: "2026-01-05T09:00:00Z",
  content: "text",
};

function recordsReport(report: RecordsReport): Released {
  const c = report.config;
  const fields: ReleasedField[] = METADATA_FIELDS.filter((k) => c.metadata.includes(k)).map((name) => ({
    name,
    ...METADATA[name],
  }));
  if (c.include_records && c.records) {
    const names = [...c.records.fields, ...(c.records.fields.includes("content") ? ["content_length"] : [])];
    const record = Object.fromEntries(
      names.map((k) => [k, k === "content_length" ? 4 : RECORD_EXAMPLE[k as RecordField]]),
    );
    fields.push(
      { name: "records_total", type: "integer", meaning: "records that reached the report", example: 75 },
      { name: "records_included", type: "integer", meaning: "records included below", example: 1 },
      {
        name: "records",
        type: `list of {${names.join(", ")}}`,
        meaning:
          `the first records, at most ${c.records.max_records}` +
          (c.records.fields.includes("content") ? `, text cut to ${c.records.max_content_chars} characters` : ""),
        example: [record],
      },
    );
  }
  const notes = c.min_count > 1 ? [`A count below ${c.min_count} is reported as 0.`] : [];
  return { fields, notes, example: exampleOf(fields) };
}

function exampleOf(fields: ReleasedField[]): Record<string, unknown> {
  return Object.fromEntries(
    fields
      .filter((f) => !f.problem)
      .map((f) => [f.name, f.example] as const)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}

/** What the plan's report releases, or null when the plan has no report. */
export function released(plan: Plan): Released | null {
  const report = plan.nodes.find(isReport);
  if (!report) return null;
  return report.type === "final_report" ? finalReport(plan, report) : recordsReport(report as RecordsReport);
}
