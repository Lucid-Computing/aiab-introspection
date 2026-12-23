/**
 * Agreement mode: the builder embedded in the agreement UI, at
 * `/audit-plan-playground/?agreement=<id>[&readonly=1]`. The plan comes from the server and
 * goes back to it; nothing is kept in this browser. The server runs the box's own loader
 * on every save and answers with the loader's issues when it refuses. Without the
 * parameter the page is the standalone playground: samples, localStorage, no server.
 */
import { setSourceOptions } from "./components/nodeMeta";
import { setModels } from "./plan/ops";
import { type Plan, PlanSchema } from "./plan/types";
import { validatePlan } from "./plan/validate";

const params = new URLSearchParams(typeof window === "undefined" ? "" : window.location.search);
/** The agreement id, or null in standalone mode. */
export const AGREEMENT: string | null = params.get("agreement");
export const READONLY = params.get("readonly") === "1";

export interface ServerPlan {
  plan: Plan;
  digest: string;
  /** When the plan last changed on the server, by this browser's clock; null if unknown. */
  savedAt: number | null;
  editable: boolean;
  frozen: boolean;
  issue: string | null;
  issues: ServerIssue[];
  /** The server's sign checks for this version (plan_view.sign_hold, sign_caution). */
  checks: SignChecks;
}
/** Why the site does not sign the saved version yet, and what to check before signing it. */
export interface SignChecks {
  hold: string | null;
  caution: string | null;
}
const checksOf = (body: { hold?: unknown; caution?: unknown }): SignChecks => ({
  hold: typeof body.hold === "string" && body.hold ? body.hold : null,
  caution: typeof body.caution === "string" && body.caution ? body.caution : null,
});
/** "last saved 12 secs ago": how long ago the last save was, in its largest unit. */
export function savedAgo(savedAt: number | null, now: number): string {
  if (savedAt === null) return "saved";
  const secs = Math.max(0, Math.floor((now - savedAt) / 1000));
  if (secs < 2) return "last saved just now";
  const [n, unit] =
    secs < 60 ? [secs, "sec"] : secs < 3600 ? [Math.floor(secs / 60), "min"] : secs < 86400 ? [Math.floor(secs / 3600), "hr"] : [Math.floor(secs / 86400), "day"];
  return `last saved ${n} ${unit}${n === 1 ? "" : "s"} ago`;
}
/** What the builder tells the plan page around it (ui/assets/plan.js) whenever it changes. */
export interface PageState {
  dirty: boolean;
  canSave: boolean;
  note: string | null;
  bad: boolean;
}
/**
 * The aiab-plan message for the plan page. digest, hold and caution describe the saved
 * version, so they are absent until the plan has loaded and change on each save, not on each
 * edit.
 */
export const pageMessage = (state: PageState, saved: { digest: string; checks: SignChecks | null }) => ({
  type: "aiab-plan" as const,
  ...state,
  ...(saved.checks && saved.digest ? { digest: saved.digest, ...saved.checks } : {}),
});
export interface ServerIssue {
  message: string;
  node?: string | null;
  path?: (string | number)[];
}

const url = (id: string) => `/a/${encodeURIComponent(id)}/plan.json`;

export async function loadAgreement(id: string): Promise<ServerPlan> {
  const r = await fetch(url(id), { credentials: "same-origin", headers: { Accept: "application/json" } });
  if (r.status === 401) throw new Error("Your session expired. Sign in again, then reload this page.");
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error ?? `The server answered ${r.status}`);
  const parsed = PlanSchema.safeParse(body.plan);
  if (!parsed.success) throw new Error(`The saved plan does not parse: ${parsed.error.issues[0]?.message}`);
  const checked = validatePlan(parsed.data);
  if (!checked.ok) throw new Error(`The saved plan is not a valid graph: ${checked.issues[0]?.message}`);
  if (Array.isArray(body.sources))
    setSourceOptions(body.sources.filter((s: unknown) => s && typeof s === "object" && "id" in s && "label" in s));
  setModels(body.models);
  return {
    plan: checked.plan,
    digest: String(body.digest),
    savedAt: typeof body.saved_ago === "number" ? Date.now() - body.saved_ago * 1000 : null,
    editable: Boolean(body.editable),
    frozen: Boolean(body.frozen),
    issue: body.issue ?? null,
    issues: Array.isArray(body.issues) ? body.issues : [],
    checks: checksOf(body),
  };
}

export type SaveResult =
  | { ok: true; digest: string; checks: SignChecks }
  /** retry: the same save may work later (no connection, a server error, a login), so the
   *  builder tries again by itself. A refusal waits for the next edit. */
  | { ok: false; message: string; issues: ServerIssue[]; retry?: boolean };

export async function saveAgreement(id: string, plan: Plan, expect: string): Promise<SaveResult> {
  let r: Response;
  try {
    r = await fetch(url(id), {
      method: "PUT",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ plan, expect }),
    });
  } catch {
    return { ok: false, message: "Not saved: no connection to the server. Trying again.", issues: [], retry: true };
  }
  const body = await r.json().catch(() => ({}));
  if (r.ok) return { ok: true, digest: String(body.digest), checks: checksOf(body) };
  if (r.status === 401) return { ok: false, message: "Not saved: your session expired. Sign in again in another tab.", issues: [], retry: true };
  if (r.status >= 500) return { ok: false, message: `Not saved: the server answered ${r.status}. Trying again.`, issues: [], retry: true };
  return { ok: false, message: body.error ?? `The server answered ${r.status}`, issues: body.issues ?? [] };
}
