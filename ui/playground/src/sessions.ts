/**
 * The sessions of each log source, as the agreement UI lists them by metadata
 * (`/logs/sessions.json`). The last list of a source is kept while the page is open, so a
 * settings pane that opens again shows it at once; a fresh copy is fetched behind it and
 * replaces it only when it differs. A fetch that fails keeps the last good list.
 */
export interface SessionRow {
  id: string;
  title: string;
  who: string;
  started: string;
  /** null for a part of a plant's run on its hub: its records are fetched by a run. */
  records: number | null;
  /** What a run sends for it, in bytes; for a part on the hub, its size there. */
  bytes: number;
}

export interface SessionList {
  sessions: SessionRow[];
  /** The most a run can send, in bytes, as the server says; null when it sets no limit. */
  limit: number | null;
}

type Fetch = (url: string, init?: RequestInit) => Promise<Pick<Response, "ok" | "json">>;

const kept = new Map<string, SessionList>();

/** The last list fetched for a source, if any. */
export const keptSessions = (source: string): SessionList | undefined => kept.get(source);

/** Whether two lists would show the same thing. */
export const sameSessions = (a: SessionList | undefined, b: SessionList | undefined): boolean =>
  a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * Fetch a source's list. Answers the kept list itself (the same object) when the fresh one
 * says the same, so a caller that compares by identity re-renders nothing; and the kept
 * list, or an empty one, when the server does not answer.
 */
export async function refreshSessions(source: string, get: Fetch = fetch): Promise<SessionList> {
  const before = kept.get(source);
  let fresh: SessionList | null = null;
  try {
    const r = await get(`/logs/sessions.json?logs=${encodeURIComponent(source)}`, { credentials: "same-origin" });
    const body = r.ok ? await r.json() : null;
    if (body && body.source === source && Array.isArray(body.sessions))
      fresh = { sessions: body.sessions, limit: typeof body.limit === "number" ? body.limit : null };
  } catch {
    fresh = null;
  }
  if (!fresh) return before ?? { sessions: [], limit: null };
  if (before && sameSessions(before, fresh)) return before;
  kept.set(source, fresh);
  return fresh;
}

/** For tests. */
export const forgetSessions = (): void => kept.clear();
