import type { Dispatch } from "react";
import { planToJson } from "../plan/json";
import type { Issue } from "../plan/types";
import type { Action, State } from "../state/store";

interface Props {
  state: State;
  dispatch: Dispatch<Action>;
  /** Lint issues of the plan. */
  lint: Issue[];
}

/**
 * The plan file, read only: plan.json as it is saved, the file both parties sign and the box
 * reads. The box runs no other description of the plan; a Code or Query block's Python is
 * the `code` text of its block here.
 */
export default function CodePane({ state, dispatch, lint }: Props) {
  return (
    <div className="code">
      <div className="code-bar">
        <span className="code-title">The plan file</span>
        <span className="code-state">read only</span>
      </div>
      <div className="code-files">
        <div className="f">
          <span className="f-label">plan.json</span>
          <span className="f-hint">
            The file both parties sign and the box reads. Line breaks are added here for reading.
          </span>
          <pre className="insp-py">{planToJson(state.plan)}</pre>
        </div>
      </div>
      {lint.length > 0 && (
        <ul className="code-issues">
          {lint.map((i, k) => (
            <li key={k} className={i.severity}>
              <button className="linklike" onClick={() => i.nodeId && dispatch({ type: "select", id: i.nodeId })}>
                {i.message}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
