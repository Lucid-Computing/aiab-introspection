import { afterEach, describe, expect, it, vi } from "vitest";
import { pageMessage, saveAgreement } from "./agreement";
import { samplePlan } from "./plan/samples";

const answer = (status: number, body: unknown) => async () => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

describe("the sign checks a save brings back for the plan page", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("passes on the server's hold and caution for the saved version", async () => {
    vi.stubGlobal(
      "fetch",
      answer(200, {
        digest: "sha256:abc",
        hold: 'Log Source "Agent sessions" has no session ticked',
        caution: 'Auditor LLM "Insert your yes/no question here" still has the template\'s placeholder prompt',
      }),
    );
    const r = await saveAgreement("a1", samplePlan("deployed"), "sha256:old");
    expect(r).toEqual({
      ok: true,
      digest: "sha256:abc",
      checks: {
        hold: 'Log Source "Agent sessions" has no session ticked',
        caution: 'Auditor LLM "Insert your yes/no question here" still has the template\'s placeholder prompt',
      },
    });
  });

  it("reads missing or empty checks as cleared", async () => {
    vi.stubGlobal("fetch", answer(200, { digest: "sha256:abc", hold: null, caution: "" }));
    const r = await saveAgreement("a1", samplePlan("deployed"), "sha256:old");
    expect(r.ok && r.checks).toEqual({ hold: null, caution: null });
  });

  it("brings back no checks when the save is refused", async () => {
    vi.stubGlobal("fetch", answer(409, { error: "Someone else saved first." }));
    const r = await saveAgreement("a1", samplePlan("deployed"), "sha256:old");
    expect(r).toEqual({ ok: false, message: "Someone else saved first.", issues: [] });
  });
});

describe("the message the builder sends the plan page", () => {
  const state = { dirty: false, canSave: false, note: "saved · 0123456789ab…", bad: false };

  it("carries the saved version's digest with its sign checks", () => {
    const checks = { hold: null, caution: "check the prompt" };
    expect(pageMessage(state, { digest: "sha256:new", checks })).toEqual({
      type: "aiab-plan",
      ...state,
      digest: "sha256:new",
      hold: null,
      caution: "check the prompt",
    });
  });

  it("carries no digest or checks before the plan has loaded", () => {
    const m = pageMessage({ ...state, note: "loading…" }, { digest: "", checks: null });
    expect(m).toEqual({ type: "aiab-plan", ...state, note: "loading…" });
    expect("digest" in m || "hold" in m || "caution" in m).toBe(false);
  });
});
