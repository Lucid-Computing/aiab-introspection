import { beforeEach, describe, expect, it } from "vitest";
import { forgetSessions, keptSessions, refreshSessions } from "./sessions";

const row = (id: string) => ({ id, title: id, who: "lab", started: "2026-12-01", records: 3, bytes: 100 });
const answers = (source: string, ids: string[], limit = 50) => async () => ({
  ok: true,
  json: async () => ({ source, sessions: ids.map(row), limit }),
});

describe("the builder's session lists", () => {
  beforeEach(forgetSessions);

  it("keeps the last list, so a pane that opens again shows it at once", async () => {
    expect(keptSessions("prod")).toBeUndefined();
    const first = await refreshSessions("prod", answers("prod", ["a", "b"]));
    expect(first.sessions.map((s) => s.id)).toEqual(["a", "b"]);
    expect(keptSessions("prod")).toBe(first);
  });

  it("answers the very same list when the fresh copy says the same: nothing to redraw", async () => {
    const first = await refreshSessions("prod", answers("prod", ["a", "b"]));
    expect(await refreshSessions("prod", answers("prod", ["a", "b"]))).toBe(first);
    const changed = await refreshSessions("prod", answers("prod", ["a", "b", "c"]));
    expect(changed).not.toBe(first);
    expect(keptSessions("prod")).toBe(changed);
  });

  it("keeps the last good list when the server does not answer, or answers for another source", async () => {
    const first = await refreshSessions("prod", answers("prod", ["a"]));
    const down = async () => {
      throw new Error("offline");
    };
    expect(await refreshSessions("prod", down)).toBe(first);
    expect(await refreshSessions("prod", async () => ({ ok: false, json: async () => ({}) }))).toBe(first);
    expect(await refreshSessions("prod", answers("dev", ["x"]))).toBe(first);
    expect(await refreshSessions("dev", down)).toEqual({ sessions: [], limit: null });
  });
});
