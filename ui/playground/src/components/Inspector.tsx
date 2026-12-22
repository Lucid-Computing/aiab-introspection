import { type Dispatch, useEffect, useMemo, useState } from "react";
import { AGREEMENT } from "../agreement";
import {
  connect,
  DEFAULT_INCLUDED,
  deleteNodes,
  disconnect,
  type LlmMode,
  llmMode,
  narrowing,
  renameInput,
  renameOutput,
  setLlmMode,
  updateNode,
} from "../plan/ops";
import { accepts, INPUT_RULES, inputType, outputPort } from "../plan/ports";
import { CLASSIFICATION_PATHS, classifierLabels, fieldPath, reportSource } from "../plan/report";
import { nodeToJson } from "../plan/json";
import { promptPreview, unsentInputs } from "../plan/prompt";
import { isQuery, parseQuery, type Query, queryCode } from "../plan/query";
import { type Ticked, allTicked, fits, pageCount, pageOf, sizeText, toggleMany, toggleOne, total } from "../plan/sessionPick";
import { pathMeaning, released } from "../plan/released";
import { describeNode } from "../plan/shape";
import { outputSpec } from "../plan/spec";
import {
  type Classifier,
  FIELD_TYPES,
  type FieldType,
  type FinalReport,
  type InputLogs,
  isReport,
  type Issue,
  MAX_CONTENT_CHARS,
  MAX_INCLUDED,
  MAX_RESULT_BYTES,
  METADATA_FIELDS,
  type MetadataField,
  type Output,
  PORT_TYPES,
  type Plan,
  type PlanNode,
  RECORD_FIELDS,
  RECORD_KINDS,
  type RecordField,
  type RecordsReport,
  type RunLlm,
  type RunPython,
} from "../plan/types";
import { wouldCycle } from "../plan/validate";
import { keptSessions, refreshSessions, type SessionList } from "../sessions";
import type { Action } from "../state/store";
import { CommitInput, Field, LinesInput, ModelField, NumberInput, PythonEditor, Select } from "./fields";
import { CombineForm, FilterForm, PortPicker } from "./FilterForms";
import { BLOCK_META, kindOf, SOURCE_OPTIONS, sourceLabel } from "./nodeMeta";
import { TypeBadge } from "./PlanNodeView";

interface Props {
  plan: Plan;
  selected: string | null;
  issues: Issue[];
  dispatch: Dispatch<Action>;
  /** Closes the plan panel (the one shown when no block is selected). */
  onClose?: () => void;
}

export default function Inspector({ plan, selected, issues, dispatch, onClose }: Props) {
  const node = plan.nodes.find((n) => n.id === selected);
  if (!node) return <PlanPanel plan={plan} issues={issues} dispatch={dispatch} onClose={onClose} />;

  const set = (next: PlanNode) => dispatch({ type: "update", f: (p) => updateNode(p, node.id, () => next) });
  const op = (r: { ok: true; plan: Plan } | { ok: false; message: string }, select?: string) =>
    r.ok
      ? dispatch({ type: "setPlan", plan: r.plan, select })
      : dispatch({ type: "toast", text: r.message, kind: "error" });
  const query = parseQuery(node);
  const mode = llmMode(node);
  const kind = kindOf(node);
  const meta = BLOCK_META[kind];
  const own = issues.filter((i) => i.nodeId === node.id);

  return (
    <div className={`insp insp--${node.type}`}>
      <div className="insp-head">
        <span className={`sym sym--${kind}`} /> {meta.label}
        <button className="x x--big" title="Close" onClick={() => dispatch({ type: "select", id: null })}>
          ×
        </button>
      </div>
      <p className="insp-blurb">{meta.blurb}</p>
      <IoLine plan={plan} node={node} side="in" />
      {own.length > 0 && (
        <ul className="insp-issues">
          {own.map((i, k) => (
            <li key={k} className={i.severity}>
              {i.message}
            </li>
          ))}
        </ul>
      )}
      <Field label="Title">
        <input
          value={node.title ?? ""}
          placeholder={meta.label}
          onChange={(e) => set({ ...node, title: e.target.value || undefined })}
        />
      </Field>
      {mode && (
        <Field
          label="Answer"
          hint={
            mode === "label"
              ? "The auditor LLM answers each item with one of the labels below and a score. A Report can count these."
              : "Your own prompt and the output you declare. A Report cannot count these answers; it can release the fields of a Value."
          }
        >
          <Select
            value={mode}
            onChange={(e) => {
              const to = e.target.value as LlmMode;
              // Coming back to a mode brings back what the block held in it.
              lastInMode.set(`${node.id} ${mode}`, node);
              op(setLlmMode(plan, node.id, to, lastInMode.get(`${node.id} ${to}`)));
            }}
          >
            <option value="label">a label and a score for each item</option>
            <option value="free">free prompt</option>
          </Select>
        </Field>
      )}
      <InputsEditor plan={plan} node={node} op={op} />

      {node.type === "input_logs" && <InputLogsForm node={node} set={set} />}
      {node.type === "filter_logs" && <FilterForm key={node.id} plan={plan} node={node} set={set} op={op} />}
      {node.type === "combine_logs" && <CombineForm plan={plan} node={node} set={set} op={op} />}
      {node.type === "classifier" && (
        <ClassifierForm node={node} set={set} fromItems={inputType(plan, node, "items") === "Items"} />
      )}
      {node.type === "run_python" && query && (
        <QueryForm node={node} query={query} set={set} />
      )}
      {node.type === "run_python" && !query && <RunPythonForm plan={plan} node={node} set={set} op={op} />}
      {node.type === "run_llm" && <RunLlmForm plan={plan} node={node} set={set} op={op} />}
      {node.type === "final_report" && <ReportForm plan={plan} node={node} set={set} />}
      {node.type === "records_report" && <RecordsReportForm plan={plan} node={node} set={set} op={op} />}

      {isReport(node) ? <LeavesBox plan={plan} /> : <IoLine plan={plan} node={node} side="out" />}
      <PromptFold plan={plan} node={node} />
      {query && node.type === "run_python" && (
        <details className="f">
          <summary className="f-label">Python the box runs</summary>
          <span className="f-hint">
            The builder writes this text from the two settings above, and the box runs it as it stands.
          </span>
          <pre className="insp-py">{node.config.code}</pre>
        </details>
      )}
      <details className="f">
        <summary className="f-label">In the plan file</summary>
        <span className="f-hint">
          This block as plan.json holds it, the file both parties sign and the box reads. It shows every setting,
          also those with no control above.
        </span>
        <pre className="insp-py">{nodeToJson(node)}</pre>
      </details>
      <div className="insp-foot">
        <button
          className="linklike danger"
          onClick={() => dispatch({ type: "update", f: (p) => deleteNodes(p, [node.id]) })}
        >
          Delete node
        </button>
      </div>
    </div>
  );
}

type Op = (r: { ok: true; plan: Plan } | { ok: false; message: string }, select?: string) => void;

/** An Auditor LLM block as it last stood in each mode, while the page is open ("<id> <mode>"). */
const lastInMode = new Map<string, PlanNode>();

/**
 * What the box sends the auditor LLM for a block that asks it: the two messages, as the
 * box builds them from the block's settings (plan/prompt.ts, held to the box's own code by
 * fixtures/prompts.json).
 */
function PromptFold({ plan, node }: { plan: Plan; node: PlanNode }) {
  const v = promptPreview(plan, node);
  if (!v) return null;
  const unsent = node.type === "run_llm" ? unsentInputs(node) : [];
  return (
    <details className="f">
      <summary className="f-label">What the auditor LLM is sent</summary>
      <span className="f-hint">
        The box builds these two messages from the settings above. <span className="insp-fill">Marked words</span>{" "}
        stand for a text it fills in at run time.
      </span>
      <span className="f-hint">System message</span>
      <pre className="insp-py insp-py--wrap">{v.system}</pre>
      <span className="f-hint">User message</span>
      <pre className="insp-py insp-py--wrap">
        {v.user.split(/⟨([^⟩]*)⟩/).map((part, k) =>
          k % 2 ? (
            <span key={k} className="insp-fill">
              {part}
            </span>
          ) : (
            part
          ),
        )}
      </pre>
      {unsent.length > 0 && (
        <span className="f-hint danger">
          Not sent: {unsent.join(", ")}. The box sends an input only where the user prompt names it, as{" "}
          <span className="mono">{`{{${unsent[0]}}}`}</span>.
        </span>
      )}
      <span className="f-hint">{v.calls}</span>
      <span className="f-hint">
        The box accepts only this answer: <span className="mono">{v.answer}</span>
      </span>
    </details>
  );
}

/** What comes into the block (top of the pane) or what goes out (bottom), as a short list. */
function IoLine({ plan, node, side }: { plan: Plan; node: PlanNode; side: "in" | "out" }) {
  const { inputs, output } = describeNode(plan, node);
  if (side === "in") {
    const bound = inputs.filter((i) => i.ref);
    return (
      <div className="insp-io">
        <span className="insp-io-k">Input</span>
        <ul>
          {node.type === "input_logs" ? (
            <li>{sourceLabel(node.config.source)}</li>
          ) : bound.length === 0 ? (
            <li>N/A · not connected</li>
          ) : (
            bound.map((i) => (
              <li key={i.name}>
                {node.type === "combine_logs" && <span className="mono">{i.name.toUpperCase()} · </span>}
                <span className="mono">{i.type ?? "?"}</span> from <span className="mono">{i.ref}</span>
                {i.shape && <span className="mono insp-io-shape">{i.shape}</span>}
              </li>
            ))
          )}
        </ul>
      </div>
    );
  }
  const spec = outputSpec(node);
  return (
    <div className="insp-io">
      <span className="insp-io-k">Output specification</span>
      <span className="insp-io-kind">
        {output ? <span className="mono">{output.type === "Report" ? "Report" : output.type}</span> : null} · {spec.kind}
      </span>
      {spec.fields.length ? (
        <table className="insp-spec">
          <tbody>
            {spec.fields.map((f) => (
              <tr key={f.name}>
                <td className="mono">{f.name}</td>
                <td className="mono">{f.type}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <span className="is-unbound">no fields declared yet</span>
      )}
      {node.type === "classifier" && (
        <span>A report can read count and max_score over all items, and count, proportion and any per label.</span>
      )}
    </div>
  );
}

/**
 * What leaves the box, at the bottom of a report's pane: each field of the result with its
 * type, what it means and an example value, then the result as the JSON the signed report
 * carries. It follows the plan as it changes.
 */
function LeavesBox({ plan }: { plan: Plan }) {
  const r = released(plan);
  if (!r) return null;
  const cell = (x: unknown) => (x !== null && typeof x === "object" ? "below" : JSON.stringify(x));
  return (
    <div className="insp-io">
      <span className="insp-io-k">What leaves the box</span>
      {r.fields.length ? (
        <table className="insp-spec leaves">
          <thead>
            <tr>
              <th>field</th>
              <th>type</th>
              <th>meaning</th>
              <th>example</th>
            </tr>
          </thead>
          <tbody>
            {r.fields.map((f) => (
              <tr key={f.name}>
                <td className="mono">{f.name}</td>
                <td className="mono">{f.type}</td>
                <td className={f.problem ? "danger" : undefined}>{f.problem ?? f.meaning}</td>
                <td className="mono">{f.problem ? "" : cell(f.example)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <span className="is-unbound">nothing yet: the report has no fields</span>
      )}
      {r.notes.map((n) => (
        <span key={n} className="leaves-note">
          {n}
        </span>
      ))}
      {r.fields.length > 0 && (
        <>
          <span className="leaves-note">The result in the signed report, with example values:</span>
          <pre className="insp-py">{JSON.stringify(r.example, null, 2)}</pre>
        </>
      )}
    </div>
  );
}

function PlanPanel({
  plan,
  issues,
  dispatch,
  onClose,
}: {
  plan: Plan;
  issues: Issue[];
  dispatch: Dispatch<Action>;
  onClose?: () => void;
}) {
  const setMeta = (patch: Partial<Plan>) => dispatch({ type: "update", f: (p) => ({ ...p, ...patch }) });
  return (
    <div className="insp">
      <div className="insp-head">
        Plan
        <span className="bar-spacer" />
        {onClose && (
          <button className="x" title="Close" onClick={onClose}>
            ×
          </button>
        )}
      </div>
      <p className="insp-blurb">Select a block to edit it.</p>
      <Field label="Plan id">
        <CommitInput
          className="mono"
          value={plan.plan_id}
          onCommit={(v) =>
            /^[a-z][a-z0-9_]*$/.test(v)
              ? setMeta({ plan_id: v })
              : dispatch({ type: "toast", text: "plan_id: use lower_snake_case", kind: "error" })
          }
        />
      </Field>
      <Field label="Title">
        <input value={plan.title} onChange={(e) => setMeta({ title: e.target.value })} />
      </Field>
      <Field label="Description">
        <textarea
          rows={3}
          value={plan.description ?? ""}
          onChange={(e) => setMeta({ description: e.target.value || undefined })}
        />
      </Field>
      <div className="f-label">Issues</div>
      {issues.length === 0 ? (
        <p className="ok-line">No issues.</p>
      ) : (
        <ul className="insp-issues">
          {issues.map((i, k) => (
            <li key={k} className={i.severity}>
              {i.nodeId ? (
                <button className="linklike" onClick={() => dispatch({ type: "select", id: i.nodeId! })}>
                  {i.message}
                </button>
              ) : (
                i.message
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Code and a free-prompt Auditor LLM name their inputs (the names are the arguments); other blocks are wired on the diagram. */
function InputsEditor({ plan, node, op }: { plan: Plan; node: PlanNode; op: Op }) {
  const rule = INPUT_RULES[node.type];
  if (rule.kind !== "dynamic") return null;
  // Blocks this one could read without a cycle or a type mismatch, named by their titles.
  const candidates = plan.nodes
    .map((s) => ({ s, out: outputPort(s) }))
    .filter(
      ({ s, out }) => out && s.id !== node.id && accepts(node.type, out.type) && !wouldCycle(plan, s.id, node.id),
    );
  const label = (id: string) => plan.nodes.find((n) => n.id === id)?.title || id;
  const names = Object.keys(node.inputs);
  // A Query block reads one block; Code and free-prompt Auditor LLM blocks may read several, each
  // under the name their code or prompt uses.
  const single = isQuery(node);
  const named = !single && names.length > 0;
  return (
    <div className="f">
      <span className="f-label">Reads from</span>
      {names.map((name) => (
        <div key={name} className="reads">
          <Select
            value={node.inputs[name] ?? ""}
            onChange={(e) => {
              const v = e.target.value;
              if (!v) return op({ ok: true, plan: disconnect(plan, node.id, name) });
              op(connect(plan, { source: v.split(".")[0], target: node.id, targetHandle: name }));
            }}
          >
            <option value="">nothing</option>
            {node.inputs[name] &&
              !candidates.some(({ s, out }) => `${s.id}.${out!.name}` === node.inputs[name]) && (
                <option value={node.inputs[name]}>{label(node.inputs[name].split(".")[0])}</option>
              )}
            {candidates.map(({ s, out }) => (
              <option key={s.id} value={`${s.id}.${out!.name}`}>
                {label(s.id)}
              </option>
            ))}
          </Select>
          {named && (
            <span className="f-hint">
              as{" "}
              <CommitInput className="mono reads-name" value={name} onCommit={(v) => op(renameInput(plan, node.id, name, v))} />
            </span>
          )}
        </div>
      ))}
      {candidates.length > 0 && (!single || names.length === 0) && (
        <Select
          value=""
          onChange={(e) =>
            e.target.value && op(connect(plan, { source: e.target.value, target: node.id, targetHandle: "__new__" }))
          }
        >
          <option value="">{names.length ? "add another block" : "nothing"}</option>
          {candidates.map(({ s }) => (
            <option key={s.id} value={s.id}>
              {label(s.id)}
            </option>
          ))}
        </Select>
      )}
    </div>
  );
}

function InputLogsForm({ node, set }: { node: InputLogs; set: (n: PlanNode) => void }) {
  const c = node.config;
  const cfg = (patch: Partial<InputLogs["config"]>) => set({ ...node, config: { ...c, ...patch } });
  const narrowed = narrowing(node);
  return (
    <>
      <Field
        label="Log source"
        hint="This site takes a run's records from here, from the sessions ticked below. The box does not read this name: it keeps the records of the sessions the plan names."
      >
        <Select value={c.source} onChange={(e) => cfg({ source: e.target.value })}>
          {!SOURCE_OPTIONS.some((o) => o.id === c.source) && <option value={c.source}>{c.source} (not a log source)</option>}
          {SOURCE_OPTIONS.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </Select>
      </Field>
      <SessionPicker
        source={c.source}
        value={c.filter.sessions ?? []}
        onChange={(sessions) => {
          const { sessions: _drop, ...rest } = c.filter;
          cfg({ filter: sessions.length ? { ...rest, sessions } : rest });
        }}
      />
      {narrowed.length > 0 && (
        <span className="f-hint">
          An earlier version of this agreement also narrows by {narrowed.join(", ")}.{" "}
          <button
            className="linklike"
            onClick={() =>
              cfg({
                input_scope: { agents: [] },
                filter: { kinds: [...RECORD_KINDS], keywords: [], ...(c.filter.sessions ? { sessions: c.filter.sessions } : {}) },
              })
            }
          >
            Remove that
          </button>
        </span>
      )}
    </>
  );
}

/** A Query block: its two settings rewrite the block's code. */
function QueryForm({ node, query, set }: { node: RunPython; query: Query; set: (n: PlanNode) => void }) {
  const put = (patch: Partial<Query>) =>
    set({ ...node, config: { ...node.config, code: queryCode({ ...query, ...patch }) } });
  return (
    <div className="f">
      <div className="row2">
        <label className="f-hint">
          one question per
          <Select value={query.per} onChange={(e) => put({ per: e.target.value as Query["per"] })}>
            <option value="session">session</option>
            <option value="record">record</option>
          </Select>
        </label>
        {query.per === "session" && (
          <label className="f-hint">
            records per question
            <NumberInput value={query.window} min={1} onChange={(window) => put({ window })} />
          </label>
        )}
      </div>
      <span className="f-hint">
        {query.per === "session"
          ? "A session with more records is cut into several items."
          : "Each record is one item."}{" "}
        A text too long for the model is asked in pieces and still counts as one item.
      </span>
    </div>
  );
}

/**
 * Which sessions the agreement reads: the ones ticked, and none to begin with. A run can
 * send only so much, so the picker shows each session's size and the total against that
 * limit, and takes no tick that would pass it. The list comes from the agreement UI by metadata only; without a server (the standalone
 * playground) the ids are typed one per line. Ticking has three layers: all, the sessions
 * of the page shown (50 a page), and one session (plan/sessionPick.ts).
 */
function SessionPicker({
  source,
  value,
  onChange,
}: {
  source: string;
  value: string[];
  onChange: (sessions: string[]) => void;
}) {
  // Every log source's sessions, so a session ticked in one source stays in Selected
  // (with its title) after the pane moves to another source. The lists fetched last time
  // show at once; fresh ones are fetched behind them and replace them only if they differ.
  const [lists, setLists] = useState<Record<string, SessionList> | null>(() => {
    const known = SOURCE_OPTIONS.map((o) => [o.id, keptSessions(o.id)] as const);
    return known.every(([, list]) => list) ? (Object.fromEntries(known) as Record<string, SessionList>) : null;
  });
  const [q, setQ] = useState("");
  // How many sessions the last Select all or Select this page left out for their size.
  const [left, setLeft] = useState(0);
  const [page, setPage] = useState(0);
  useEffect(() => {
    let live = true;
    if (!AGREEMENT) return;
    Promise.all(SOURCE_OPTIONS.map(async (o) => [o.id, await refreshSessions(o.id)] as const)).then((pairs) => {
      if (!live) return;
      setLists((shown) =>
        shown && pairs.length === Object.keys(shown).length && pairs.every(([id, list]) => shown[id] === list)
          ? shown
          : Object.fromEntries(pairs),
      );
    });
    return () => {
      live = false;
    };
  }, []);
  const bySource = useMemo(
    () => (lists ? Object.fromEntries(Object.entries(lists).map(([id, list]) => [id, list.sessions])) : null),
    [lists],
  );
  // The most a run can send, in bytes, as the server says; null when it sets no limit.
  const limit = Object.values(lists ?? {}).reduce<number | null>((n, list) => list.limit ?? n, null);
  useEffect(() => setLeft(0), [source]);
  useEffect(() => setPage(0), [source, q]);
  const rows = bySource ? (bySource[source] ?? []) : null;
  const ids = (rows ?? []).map((r) => r.id);
  const chosen = new Set(value);
  const where = new Map<string, { title: string; source: string; bytes: number }>();
  for (const [id, list] of Object.entries(bySource ?? {}))
    for (const r of list) where.set(r.id, { title: r.title, source: sourceLabel(id), bytes: r.bytes ?? 0 });
  const size = (id: string) => where.get(id)?.bytes ?? 0;
  const sum = total(value, size);
  const needle = q.trim().toLowerCase();
  const shown = (rows ?? []).filter((r) => !needle || `${r.title} ${r.who} ${r.id}`.toLowerCase().includes(needle));
  const pages = pageCount(shown.length);
  const at = Math.min(page, pages - 1);
  const onPage = pageOf(shown, at);
  const pageIds = onPage.map((r) => r.id);
  const take = (next: Ticked) => {
    setLeft(next.left);
    onChange(next.value);
  };
  const most = limit === null ? "" : `${Math.round(limit / (1 << 20))} MB`;
  return (
    <div className="f">
      <span className="f-label">Sessions</span>
      {!AGREEMENT || rows === null ? (
        !AGREEMENT ? (
          <LinesInput value={value} onChange={onChange} />
        ) : (
          <span className="f-hint">Loading the sessions…</span>
        )
      ) : (
        <>
          {rows.length > 8 && <input value={q} placeholder="Search sessions" onChange={(e) => setQ(e.target.value)} />}
          <div className="sess-pick">
            {rows.length > 0 && (
              <div className="sess-all">
                <label>
                  <input type="checkbox" checked={allTicked(value, ids)} onChange={() => take(toggleMany(value, ids, size, limit))} />
                  <span>Select all</span>
                </label>
                {/* Unticks every session, in every log source: Select all cannot when some did not fit. */}
                {value.length > 0 && (
                  <button type="button" className="btn btn--ghost btn--sm" onClick={() => take({ value: [], left: 0 })}>
                    Clear ({value.length})
                  </button>
                )}
              </div>
            )}
            {pages > 1 && (
              <label className="sess-page">
                <input type="checkbox" checked={allTicked(value, pageIds)} onChange={() => take(toggleMany(value, pageIds, size, limit))} />
                <span>Select this page</span>
              </label>
            )}
            {onPage.map((r) => {
              const full = !chosen.has(r.id) && !fits(value, r.id, size, limit);
              return (
                <label key={r.id} className={full ? "sess-full" : undefined}>
                  <input type="checkbox" checked={chosen.has(r.id)} disabled={full} onChange={() => take(toggleOne(value, r.id, size, limit))} />
                  <span>
                    {r.title}
                    <span className="muted">
                      {r.records != null && ` · ${r.records} records`} · {sizeText(r.bytes ?? 0)}
                    </span>
                    {full && <span className="f-hint sess-why">over the {most} a run can send</span>}
                  </span>
                </label>
              );
            })}
            {shown.length === 0 && (
              <span className="f-hint">
                {SOURCE_OPTIONS.some((o) => o.id === source) ? "No session here." : "Pick a log source first."}
              </span>
            )}
          </div>
          {pages > 1 && (
            <div className="sess-pager">
              <button type="button" className="btn btn--ghost btn--sm" disabled={at === 0} onClick={() => setPage(at - 1)}>
                ← newer
              </button>
              <span className="f-hint">
                page {at + 1} of {pages}
              </span>
              <button type="button" className="btn btn--ghost btn--sm" disabled={at >= pages - 1} onClick={() => setPage(at + 1)}>
                older →
              </button>
            </div>
          )}
          {left > 0 && (
            <span className="f-hint danger">
              {left} not ticked: over the {most} a run can send.
            </span>
          )}
          <span className="f-label">Selected</span>
          {value.length > 0 && (
            <span className="f-hint">
              {value.length} session{value.length === 1 ? "" : "s"} · {sizeText(sum)}
              {limit !== null && ` of ${most}`}
            </span>
          )}
          {value.length === 0 ? (
            <span className="f-hint">None. A run sends the sessions ticked here.</span>
          ) : (
            <ul className="sess-chosen">
              {value.map((id) => {
                const at = where.get(id);
                return (
                  <li key={id}>
                    <span className={at ? undefined : "danger"}>
                      {at ? (
                        <>
                          <span className="muted">{at.source} · </span>
                          {at.title}
                        </>
                      ) : (
                        `${id} · not in any log source here`
                      )}
                    </span>
                    <button type="button" aria-label="Remove" onClick={() => take({ value: value.filter((x) => x !== id), left: 0 })}>
                      ×
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

function ClassifierForm({
  node,
  set,
  fromItems,
}: {
  node: Classifier;
  set: (n: PlanNode) => void;
  /** The input is already Items (a Query block or another Items output): group_by and window are unused. */
  fromItems: boolean;
}) {
  const c = node.config;
  const cfg = (patch: Partial<Classifier["config"]>) => set({ ...node, config: { ...c, ...patch } });
  return (
    <>
      {!fromItems && (
      <div className="f">
        <span className="f-label">Query</span>
        <div className="row2">
          <label className="f-hint">
            one question per
            <Select value={c.group_by} onChange={(e) => cfg({ group_by: e.target.value as Classifier["config"]["group_by"] })}>
              <option value="session">session</option>
              <option value="record">record</option>
            </Select>
          </label>
          <label className="f-hint">
            records per question
            <NumberInput value={c.window} min={1} onChange={(window) => cfg({ window })} />
          </label>
        </div>
      </div>
      )}
      <Field
        label="Prompt"
        hint="The question the auditor LLM answers about each item. The box puts it inside its own prompt, with the labels and the examples: see “What the auditor LLM is sent” below."
      >
        <textarea rows={5} value={c.instructions} onChange={(e) => cfg({ instructions: e.target.value })} />
      </Field>
      <details className="f">
        <summary className="f-label">Answers the auditor LLM may give</summary>
        <span className="f-hint">
          The box accepts only one of these labels and a score as the answer, never free text. A Report can release
          counts, shares, the highest score and yes/no values of them. Names and descriptions are part of the prompt.
        </span>
        <span className="f-hint">
          Flag marks the labels the audit looks for: the prompt's examples are named after them, and when a long text
          is asked in pieces a flagged answer wins. A Report reads labels by name, not by this mark.
        </span>
        <table className="io labels">
          <thead>
            <tr>
              <th>name</th>
              <th>description</th>
              <th title="A label the audit looks for">flag</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {c.labels.map((l, k) => {
              const put = (patch: Partial<typeof l>) =>
                cfg({ labels: c.labels.map((x, j) => (j === k ? { ...x, ...patch } : x)) });
              return (
                <tr key={k}>
                  <td>
                    <CommitInput
                      className="mono"
                      value={l.name}
                      onCommit={(name) => /^[a-z][a-z0-9_]*$/.test(name) && put({ name })}
                    />
                  </td>
                  <td>
                    <input value={l.description} onChange={(e) => put({ description: e.target.value })} />
                  </td>
                  <td>
                    <input type="checkbox" checked={l.flag} onChange={(e) => put({ flag: e.target.checked })} />
                  </td>
                  <td>
                    <button className="x" onClick={() => cfg({ labels: c.labels.filter((_, j) => j !== k) })}>
                      ×
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <button
          className="btn btn--ghost btn--sm"
          onClick={() => {
            const names = new Set(c.labels.map((l) => l.name));
            let k = c.labels.length + 1;
            while (names.has(`label_${k}`)) k++;
            cfg({ labels: [...c.labels, { name: `label_${k}`, description: "", flag: false }] });
          }}
        >
          + label
        </button>
      </details>
      <Field label="Confidence threshold" hint="Below it the item is labelled “abstain”.">
        <div className="inline-check">
          <input
            type="checkbox"
            checked={c.threshold !== undefined}
            onChange={(e) => cfg({ threshold: e.target.checked ? 0.7 : undefined })}
          />
          {c.threshold !== undefined && (
            <NumberInput value={c.threshold} min={0} max={1} step={0.05} onChange={(threshold) => cfg({ threshold })} />
          )}
        </div>
      </Field>
      <details className="f">
        <summary className="f-label">Examples</summary>
        <span className="f-hint">One per line. The box adds them to the prompt, after the labels.</span>
        <span className="f-hint">Texts that should get a flagged label</span>
        <LinesInput value={c.positive_examples} onChange={(positive_examples) => cfg({ positive_examples })} />
        <span className="f-hint">Texts that should not</span>
        <LinesInput value={c.negative_examples} onChange={(negative_examples) => cfg({ negative_examples })} />
      </details>
      <ModelField id={c.model.id} model={c.model} onChange={(id) => cfg({ model: { ...c.model, id } })} />
    </>
  );
}

function OutputEditor({
  plan,
  node,
  op,
  set,
}: {
  plan: Plan;
  node: RunPython | RunLlm;
  op: Op;
  set: (n: PlanNode) => void;
}) {
  const out = node.config.output;
  const put = (o: Output) => set({ ...node, config: { ...node.config, output: o } } as PlanNode);
  const fields = Object.entries(out.fields);
  return (
    <div className="f">
      <span className="f-label">Output</span>
      <div className="row2">
        <CommitInput className="mono" value={out.name} onCommit={(v) => op(renameOutput(plan, node.id, v))} />
        <Select value={out.type} onChange={(e) => put({ ...out, type: e.target.value as Output["type"] })}>
          {(node.type === "run_llm" ? PORT_TYPES.filter((t) => t === "Items" || t === "Value" || t === out.type) : PORT_TYPES).map(
            (t) => (
              <option key={t}>{t}</option>
            ),
          )}
        </Select>
      </div>
      {node.type === "run_llm" && (
        <span className="f-hint">
          {out.type === "Items"
            ? "Items: one answer per item. The answer's text takes the place of the item's text."
            : out.type === "Value"
              ? "Value: one call over all the inputs, answering with the fields below."
              : "The box refuses this: a free prompt returns Items or a Value."}
        </span>
      )}
      {out.type === "Value" && (
        <>
          <table className="io">
            <tbody>
              {fields.map(([name, t]) => (
                <tr key={name}>
                  <td>
                    <CommitInput
                      className="mono"
                      value={name}
                      onCommit={(v) =>
                        /^[a-z][a-z0-9_]*$/.test(v) &&
                        !(v in out.fields) &&
                        put({ ...out, fields: Object.fromEntries(fields.map(([k, x]) => [k === name ? v : k, x])) })
                      }
                    />
                  </td>
                  <td>
                    <Select
                      value={t}
                      onChange={(e) => put({ ...out, fields: { ...out.fields, [name]: e.target.value as FieldType } })}
                    >
                      {FIELD_TYPES.map((f) => (
                        <option key={f}>{f}</option>
                      ))}
                    </Select>
                  </td>
                  <td>
                    <button
                      className="x"
                      onClick={() => put({ ...out, fields: Object.fromEntries(fields.filter(([k]) => k !== name)) })}
                    >
                      ×
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <button
            className="btn btn--ghost btn--sm"
            onClick={() => {
              let k = fields.length + 1;
              while (`field_${k}` in out.fields) k++;
              put({ ...out, fields: { ...out.fields, [`field_${k}`]: "number" } });
            }}
          >
            + field
          </button>
        </>
      )}
    </div>
  );
}

function RunPythonForm({ plan, node, set, op }: { plan: Plan; node: RunPython; set: (n: PlanNode) => void; op: Op }) {
  const args = describeNode(plan, node).inputs;
  return (
    <>
      <Field
        label="Python"
        hint={
          <>
            The box runs this text as it stands. It may import only re, math, collections, itertools, statistics and
            json. Called as <code>run({args.map((a) => a.name).join(", ") || "…"})</code>
            {args.length ? ", where each argument is:" : "."}
            {args.length > 0 && (
              <ul className="arglist">
                {args.map((a) => (
                  <li key={a.name}>
                    <span className="mono">{a.name}</span> <TypeBadge type={a.type} />{" "}
                    {a.shape ?? (a.ref ? "" : "not connected")}
                  </li>
                ))}
              </ul>
            )}
          </>
        }
      >
        <PythonEditor
          value={node.config.code}
          onChange={(code) => set({ ...node, config: { ...node.config, code } })}
        />
      </Field>
      <OutputEditor plan={plan} node={node} op={op} set={set} />
    </>
  );
}

function RunLlmForm({ plan, node, set, op }: { plan: Plan; node: RunLlm; set: (n: PlanNode) => void; op: Op }) {
  const c = node.config;
  const cfg = (patch: Partial<RunLlm["config"]>) => set({ ...node, config: { ...c, ...patch } });
  return (
    <>
      <Field
        label="System prompt"
        hint="The box puts this inside its own system prompt: see “What the auditor LLM is sent” below."
      >
        <textarea rows={3} value={c.system_prompt} onChange={(e) => cfg({ system_prompt: e.target.value })} />
      </Field>
      <Field
        label="User prompt"
        hint={
          <>
            The box sends an input only where this prompt names it. Insert an input:{" "}
            {Object.keys(node.inputs).map((k) => (
              <button
                key={k}
                className="linklike mono"
                onClick={() => cfg({ user_prompt: `${c.user_prompt}{{${k}}}` })}
              >
                {`{{${k}}}`}
              </button>
            ))}
            {!Object.keys(node.inputs).length && "connect one first"}
          </>
        }
      >
        <textarea
          rows={7}
          className="mono-area"
          value={c.user_prompt}
          onChange={(e) => cfg({ user_prompt: e.target.value })}
        />
      </Field>
      <ModelField id={c.model.id} model={c.model} onChange={(id) => cfg({ model: { ...c.model, id } })} />
      <OutputEditor plan={plan} node={node} op={op} set={set} />
    </>
  );
}

/** What the report's single input exposes, as paths a field can read. */
function reportPaths(plan: Plan, node: FinalReport): { path: string; type: FieldType }[] {
  const src = reportSource(plan, node);
  const out = src && outputPort(src);
  if (!src || !out) return [];
  if ((src.type === "run_python" || src.type === "run_llm") && out.type === "Value")
    return Object.entries(src.config.output.fields).map(([path, type]) => ({ path, type }));
  if (out.type !== "Classifications") return [];
  const labels = classifierLabels(src) ?? [];
  return CLASSIFICATION_PATHS.flatMap((p) =>
    p.path.includes("<label>")
      ? labels.map((l) => ({ path: p.path.replace("<label>", l), type: p.type as FieldType }))
      : [{ path: p.path, type: p.type as FieldType }],
  );
}

function ReportForm({ plan, node, set }: { plan: Plan; node: FinalReport; set: (n: PlanNode) => void }) {
  const c = node.config;
  const cfg = (patch: Partial<FinalReport["config"]>) => set({ ...node, config: { ...c, ...patch } });
  const paths = reportPaths(plan, node);
  const src = reportSource(plan, node);
  const typeOf = (p: string) => paths.find((x) => x.path === p)?.type;
  return (
    <>
      <div className="f">
        <span className="f-label">Released fields — the shape of the result</span>
        <table className="io">
          <thead>
            <tr>
              <th>name</th>
              <th>what it says</th>
              <th>type</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {c.fields.map((f, k) => {
              const put = (patch: Partial<typeof f>) =>
                cfg({ fields: c.fields.map((x, j) => (j === k ? { ...x, ...patch } : x)) });
              return (
                <tr key={k}>
                  <td>
                    <CommitInput
                      className="mono"
                      value={f.name}
                      onCommit={(name) => /^[a-z][a-z0-9_]*$/.test(name) && put({ name })}
                    />
                  </td>
                  <td>
                    <Select
                      value={fieldPath(f)}
                      onChange={(e) => {
                        const path = e.target.value;
                        put({ from: path === f.name ? undefined : path, type: typeOf(path) ?? f.type });
                      }}
                    >
                      {!paths.some((p) => p.path === fieldPath(f)) && (
                        <option value={fieldPath(f)}>{fieldPath(f)} (unresolved)</option>
                      )}
                      {paths.map((p) => (
                        <option key={p.path} value={p.path}>
                          {pathMeaning(src, p.path)}
                        </option>
                      ))}
                    </Select>
                  </td>
                  <td>
                    <Select value={f.type} onChange={(e) => put({ type: e.target.value as FieldType })}>
                      {FIELD_TYPES.map((t) => (
                        <option key={t}>{t}</option>
                      ))}
                    </Select>
                  </td>
                  <td>
                    <button className="x" onClick={() => cfg({ fields: c.fields.filter((_, j) => j !== k) })}>
                      ×
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <button
          className="btn btn--ghost btn--sm"
          disabled={!paths.length}
          onClick={() => {
            const used = new Set(c.fields.map(fieldPath));
            const p = paths.find((x) => !used.has(x.path)) ?? paths[0];
            const base = p.path.replace(/\./g, "_");
            const names = new Set(c.fields.map((f) => f.name));
            let name = base;
            for (let k = 2; names.has(name); k++) name = `${base}_${k}`;
            cfg({ fields: [...c.fields, { name, type: p.type, ...(name === p.path ? {} : { from: p.path }) }] });
          }}
        >
          + field
        </button>
      </div>
      <Field
        label="Min count"
        hint="A whole number above 0 and below this is released as 0: with 5, a label seen on 3 items shows 0. Yes/no values, shares and scores are released as they are. With 1 nothing is changed."
      >
        <NumberInput
          value={c.privacy.min_count}
          min={1}
          onChange={(min_count) => cfg({ privacy: { ...c.privacy, min_count } })}
        />
      </Field>
      <Field label="Max result bytes" hint="A result larger than this fails the run and nothing is released. Up to 4096.">
        <NumberInput
          value={c.privacy.max_result_bytes}
          min={1}
          max={4096}
          onChange={(max_result_bytes) => cfg({ privacy: { ...c.privacy, max_result_bytes } })}
        />
      </Field>
      <label className="inline-check">
        <input
          type="checkbox"
          checked={c.privacy.allow_free_text}
          onChange={(e) => cfg({ privacy: { ...c.privacy, allow_free_text: e.target.checked } })}
        />
        Allow text fields
      </label>
      <span className="f-hint">
        A text field can carry what the auditor LLM wrote or, from a Code block, text from the logs: up to 1024
        characters each.
      </span>
    </>
  );
}

const METADATA_LABEL: Record<MetadataField, string> = {
  record_count: "Record count",
  session_count: "Session count",
  agent_count: "Agent count",
  agent_ids: "Agent ids",
  kind_counts: "Count per kind",
  first_ts: "Earliest time",
  last_ts: "Latest time",
  content_bytes: "Text size",
};
const RECORD_FIELD_LABEL: Record<RecordField, string> = {
  id: "Record id",
  session_id: "Session id",
  agent_id: "Agent id",
  kind: "Kind",
  ts: "Time",
  content: "Text",
};

/** The Report: one checkbox in sight, what it says and its limits under More settings. */
function RecordsReportForm({
  plan,
  node,
  set,
  op,
}: {
  plan: Plan;
  node: RecordsReport;
  set: (n: PlanNode) => void;
  op: Op;
}) {
  const c = node.config;
  const cfg = (patch: Partial<RecordsReport["config"]>) => set({ ...node, config: { ...c, ...patch } });
  const toggleFact = (f: MetadataField, on: boolean) => {
    const next = new Set(c.metadata);
    if (on) next.add(f);
    else next.delete(f);
    // Agent ids go with the agent count, which shows when the list is cut.
    if (on && f === "agent_ids") next.add("agent_count");
    if (!on && f === "agent_count") next.delete("agent_ids");
    cfg({ metadata: METADATA_FIELDS.filter((x) => next.has(x)) });
  };
  const included = c.records;
  const putIncluded = (patch: Partial<NonNullable<RecordsReport["config"]["records"]>>) =>
    included && cfg({ records: { ...included, ...patch } });
  const toggleField = (f: RecordField, on: boolean) => {
    if (!included) return;
    const fields = RECORD_FIELDS.filter((x) => (x === f ? on : included.fields.includes(x)));
    if (fields.length) putIncluded({ fields });
  };
  return (
    <>
      <PortPicker plan={plan} node={node} port="records" label="Reads from" op={op} />
      <label className="inline-check">
        <input
          type="checkbox"
          checked={c.include_records}
          onChange={(e) =>
            e.target.checked
              ? cfg({ include_records: true, records: { ...DEFAULT_INCLUDED, fields: [...DEFAULT_INCLUDED.fields] } })
              : cfg({ include_records: false, records: undefined })
          }
        />
        Include the records
      </label>
      {included && (
        <span className="f-hint">
          Up to {included.max_records} records leave the box with the report. It says how many of how many.
        </span>
      )}
      <details className="f">
        <summary className="f-label">More settings</summary>
        <div className="insp-more">
          <div className="f">
            <span className="f-label">Metadata</span>
            <div className="checks">
              {METADATA_FIELDS.map((f) => (
                <label key={f}>
                  <input type="checkbox" checked={c.metadata.includes(f)} onChange={(e) => toggleFact(f, e.target.checked)} />
                  {METADATA_LABEL[f]}
                </label>
              ))}
            </div>
            <span className="f-hint">Agent ids name the people who sent the records.</span>
          </div>
          <Field
            label="Min count"
            hint="A record, session, agent or per-kind count above 0 and below this is released as 0. The text size and, with the records included, their total are released as they are."
          >
            <NumberInput value={c.min_count} min={1} onChange={(min_count) => cfg({ min_count })} />
          </Field>
          <Field label="Max result bytes" hint={`Up to ${MAX_RESULT_BYTES}. Records stop before the report would pass it.`}>
            <NumberInput
              value={c.max_result_bytes}
              min={1}
              max={MAX_RESULT_BYTES}
              onChange={(max_result_bytes) => cfg({ max_result_bytes })}
            />
          </Field>
          {included && (
            <>
              <Field label="Max records" hint={`Up to ${MAX_INCLUDED}.`}>
                <NumberInput
                  value={included.max_records}
                  min={1}
                  max={MAX_INCLUDED}
                  onChange={(max_records) => putIncluded({ max_records })}
                />
              </Field>
              <div className="f">
                <span className="f-label">Record fields</span>
                <div className="checks">
                  {RECORD_FIELDS.map((f) => (
                    <label key={f}>
                      <input
                        type="checkbox"
                        checked={included.fields.includes(f)}
                        onChange={(e) => toggleField(f, e.target.checked)}
                      />
                      {RECORD_FIELD_LABEL[f]}
                    </label>
                  ))}
                </div>
              </div>
              {included.fields.includes("content") && (
                <Field label="Characters of text per record" hint={`Up to ${MAX_CONTENT_CHARS}. Longer text is cut; the record gives its full length.`}>
                  <NumberInput
                    value={included.max_content_chars}
                    min={1}
                    max={MAX_CONTENT_CHARS}
                    onChange={(max_content_chars) => putIncluded({ max_content_chars })}
                  />
                </Field>
              )}
            </>
          )}
        </div>
      </details>
    </>
  );
}
