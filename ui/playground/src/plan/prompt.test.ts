import { describe, expect, it } from "vitest";
import cases from "./fixtures/prompts.json";
import { itemInput, messagesFor, promptPreview, render, unsentInputs } from "./prompt";
import { type Plan, PlanSchema, type RunLlm } from "./types";

/**
 * fixtures/prompts.json holds what the box's own functions return for each case
 * (ui/tests/test_prompt_preview.py checks that against static/aiab/baked). The builder's
 * copy must say the same, character for character.
 */
describe("the prompt the builder shows is the prompt the box sends", () => {
  const node = (raw: unknown) =>
    PlanSchema.parse({ version: "aiab-plan-ir/v0", plan_id: "p", title: "", nodes: [raw] }).nodes[0];

  it.each(cases.requests)("$name", (c) => {
    const m = messagesFor(node(c.node), c.text)!;
    expect([
      { role: "system", content: m.system },
      { role: "user", content: m.user },
    ]).toEqual(c.messages);
  });

  it.each(cases.renders)("fills $template as the box does", (c) => {
    expect(render(c.template, c.values as unknown as Record<string, string>)).toBe(c.text);
  });

  it("asks no model for the other blocks", () => {
    const logs = node({ id: "logs", type: "input_logs", inputs: {}, config: { source: "prod", input_scope: { agents: [] }, filter: { kinds: ["request"], keywords: [] } } });
    expect(messagesFor(logs, "x")).toBeNull();
    const rules = node({ id: "f", type: "filter_logs", inputs: {}, config: { mode: "rules", match: "all", exclude: false, rules: [] } });
    expect(messagesFor(rules, "x")).toBeNull();
  });
});

describe("the preview marks what the box fills in at run time", () => {
  const plan = (llm: object): Plan =>
    PlanSchema.parse({
      version: "aiab-plan-ir/v0",
      plan_id: "p",
      title: "",
      nodes: [
        { id: "logs", type: "input_logs", inputs: {}, config: { source: "prod", input_scope: { agents: [] }, filter: { kinds: ["request"], keywords: [] } } },
        { id: "query", type: "run_python", inputs: { records: "logs.records" }, config: { code: "def run(records):\n    return []\n", output: { name: "items", type: "Items", fields: {} } } },
        { id: "count", type: "run_python", inputs: { records: "logs.records" }, config: { code: "def run(records):\n    return {'n': 0}\n", output: { name: "facts", type: "Value", fields: { n: "integer" } } } },
        llm,
      ],
    });
  const model = { id: "m", temperature: 0, max_output_tokens: 512 };
  const free = (p: Plan) => p.nodes.at(-1) as RunLlm;

  it("a label answer: one item's text as JSON, one of the labels back", () => {
    const p = plan({
      id: "c",
      type: "classifier",
      inputs: { items: "query.items" },
      config: { model, instructions: "Is it?", labels: [{ name: "flagged", description: "", flag: true }, { name: "ok", description: "", flag: false }] },
    });
    const v = promptPreview(p, p.nodes.at(-1)!)!;
    expect(v.user).toBe('{"audit_text":"⟨the text of one item⟩"}');
    expect(v.answer).toBe('{"label": flagged | ok, "score": a number from 0 to 1}');
    expect(v.system).toContain("Task\nIs it?\n");
    expect(v.calls).toMatch(/^One call for each item\./);
  });

  it("a free prompt per item: the item's text where its name stands, the other inputs as JSON", () => {
    const p = plan({
      id: "llm",
      type: "run_llm",
      inputs: { facts: "count.facts", items: "query.items" },
      config: { model, system_prompt: "Be brief.", user_prompt: "Known: {{facts}}\n\n{{items}}", output: { name: "results", type: "Items", fields: {} } },
    });
    expect(itemInput(p, free(p))).toBe("items");
    const v = promptPreview(p, free(p))!;
    expect(v.user).toBe("Known: ⟨facts, as JSON⟩\n\n⟨the text of one item⟩");
    expect(v.answer).toBe('{"text": a string}');
    expect(v.calls).toMatch(/^One call for each item of items\./);
    expect(unsentInputs(free(p))).toEqual([]);
  });

  it("a free prompt returning a value: one call, every input as JSON", () => {
    const p = plan({
      id: "llm",
      type: "run_llm",
      inputs: { items: "query.items" },
      config: { model, system_prompt: "", user_prompt: "Judge these: {{ items }}", output: { name: "result", type: "Value", fields: { risky: "boolean", n: "integer" } } },
    });
    const v = promptPreview(p, free(p))!;
    expect(itemInput(p, free(p))).toBeNull();
    expect(v.user).toBe("Judge these: ⟨items, as JSON⟩");
    expect(v.answer).toBe('{"risky": boolean, "n": integer}');
    expect(v.calls).toMatch(/^One call in total/);
  });

  it("an input the prompt does not name is never sent", () => {
    const p = plan({
      id: "llm",
      type: "run_llm",
      inputs: { facts: "count.facts", items: "query.items" },
      config: { model, system_prompt: "", user_prompt: "Read the input and answer.", output: { name: "results", type: "Items", fields: {} } },
    });
    expect(unsentInputs(free(p))).toEqual(["facts", "items"]);
    expect(promptPreview(p, free(p))!.user).toBe("Read the input and answer.");
  });
});
