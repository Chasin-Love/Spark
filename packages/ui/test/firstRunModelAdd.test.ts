import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ModelConfigRules } from "../../provider/src/config/model-config";
import { parseModelConfig } from "../../provider/src/config/schema";

describe("first-run model add (real rule code)", () => {
  const empty = () => parseModelConfig({}).overlay(parseModelConfig({ enabled: true }));
  it("an empty config is REJECTED as an exact manual model (what 7ae sent: false)", () => {
    expect(() => new ModelConfigRules([]).setExact("p", "m", empty(), false)).toThrow(/properties[\s\S]*optionSpecs|optionSpecs[\s\S]*properties/);
  });
  it("an empty config is ACCEPTED as a recommended model (what the fix sends: true)", () => {
    expect(() => new ModelConfigRules([]).setExact("p", "m", empty(), true)).not.toThrow();
  });
  it("the first-run form sends true", () => {
    const src = readFileSync(resolve(__dirname, "../src/login/LoginApiKeyForm.tsx"), "utf8");
    expect(src).toMatch(/as never,\s*true,?\s*\)/);
  });
});

import { parseContextWindowInput, OLLAMA_CONTEXT_HINT } from "../src/login/LoginApiKeyForm.helpers";
describe("first-run context window", () => {
  it("parses usable numbers only", () => {
    expect(parseContextWindowInput("16384")).toBe(16384);
    expect(parseContextWindowInput(" 32,768 ")).toBe(32768);
    for (const v of ["", "abc", "12.5", "100", "-5", "99999999999"]) expect(parseContextWindowInput(v)).toBeNull();
  });
  it("a context-only config is accepted next to smart configuration, and the hint names the Ollama setting", () => {
    const cfg = parseModelConfig({ properties: { contextWindow: 16384 } }).overlay(parseModelConfig({ enabled: true }));
    expect(() => new ModelConfigRules([]).setExact("p", "m", cfg, true)).not.toThrow();
    expect(OLLAMA_CONTEXT_HINT).toContain("Context length");
  });
});
