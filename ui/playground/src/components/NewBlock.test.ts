import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { samplePlan } from "../plan/samples";

// agreement.ts reads window.location when it loads; the rail is imported after the stub.
vi.stubGlobal("window", { location: { search: "", pathname: "/", href: "http://127.0.0.1/" } });

describe("the block rail", () => {
  it("offers exactly Log Source, Query, Auditor LLM, AND, OR, Report, and nothing deprecated", async () => {
    const { MAIN, DEPRECATED, OFFERED } = await import("./NewBlock");
    const { BLOCK_META } = await import("./nodeMeta");
    expect(MAIN).toEqual(["input_logs", "query", "classifier", "and", "or", "final_report"]);
    expect(MAIN.map((k) => BLOCK_META[k].label)).toEqual(["Log Source", "Query", "Auditor LLM", "AND", "OR", "Report"]);
    // The free-prompt mode is the same block to a person: same name, not a second entry.
    expect(BLOCK_META.run_llm.label).toBe("Auditor LLM");
    expect(DEPRECATED).toEqual([]);
    expect(OFFERED).toEqual(MAIN);
    for (const gone of ["filter_logs", "run_python", "records_report"]) expect(OFFERED).not.toContain(gone);
  });

  it("renders one button per offered kind and no Deprecated section", async () => {
    const { ReactFlowProvider } = await import("@xyflow/react");
    const { default: NewBlock } = await import("./NewBlock");
    const html = renderToStaticMarkup(
      createElement(ReactFlowProvider, null, createElement(NewBlock, { plan: samplePlan("simple"), layout: {}, dispatch: () => {} })),
    );
    const labels = [...html.matchAll(/<button[^>]*aria-label="Add ([^"]+)"/g)].map((m) => m[1]);
    expect(labels).toEqual(["Log Source", "Query", "Auditor LLM", "AND", "OR", "Report"]);
    expect(html).not.toContain("Deprecated");
    expect(html).not.toContain("<details");
    // The sample already has its one report, so Report is offered but disabled.
    expect(html).toMatch(/aria-label="Add Report" aria-disabled="true"/);
  });
});
