import { describe, expect, it } from "vitest";
import { USER_SELECTABLE_TOOL_SEARCH_MODES, explainEffectiveToolSearchMode, leanToolsModeSchema } from "../../shared/src/lean-tools";
import { ToolSearchModeSchema } from "../../../apps/spark-cli/packages/contracts/src/tools/tool-search";
import { LEAN_PLUS_DEFERRED_TOOL_NAMES, isLeanPlusDeferredTool } from "../../../apps/spark-cli/packages/core/src/tool/search/exposure";

const ollama = { baseUrl: "http://localhost:11434/v1" };
const cloud = { baseUrl: "https://api.openai.com/v1", contextWindow: 1_000_000 };
describe("Lean+ gate", () => {
  it("is a choice and a mode value", () => {
    expect(leanToolsModeSchema.options).toContain("plus");
    expect(ToolSearchModeSchema.options).toContain("local-plus");
  });
  it("the Tool search dropdown never offers local-plus (it has no label), only auto/local/off", () => {
    expect([...USER_SELECTABLE_TOOL_SEARCH_MODES]).toEqual(["auto", "local", "off"]);
  });
  it("small local model + plus -> local-plus", () => {
    expect(explainEffectiveToolSearchMode({ toolSearchMode: "off", leanTools: "plus", model: ollama }).mode).toBe("local-plus");
  });
  it("cloud model + plus -> unchanged (off)", () => {
    expect(explainEffectiveToolSearchMode({ toolSearchMode: "off", leanTools: "plus", model: cloud }).mode).toBe("off");
    expect(explainEffectiveToolSearchMode({ toolSearchMode: "off", leanTools: "plus", model: undefined }).mode).toBe("off");
  });
  it("a user-set Tool search mode wins", () => {
    expect(explainEffectiveToolSearchMode({ toolSearchMode: "local", leanTools: "plus", model: ollama }).mode).toBe("local");
  });
  it("auto and on keep today's behavior", () => {
    expect(explainEffectiveToolSearchMode({ toolSearchMode: "off", leanTools: "auto", model: ollama }).mode).toBe("local");
    expect(explainEffectiveToolSearchMode({ toolSearchMode: "off", leanTools: "auto", model: cloud }).mode).toBe("off");
    expect(explainEffectiveToolSearchMode({ toolSearchMode: "off", leanTools: "on", model: cloud }).mode).toBe("local");
  });
});
describe("Lean+ tool list", () => {
  it("never defers the core file tools, search controls, or provider-native tools", () => {
    for (const n of ["Read", "Write", "Edit", "Bash", "LocalToolSearch", "DeferredToolCall", "ToolSearch"]) expect(LEAN_PLUS_DEFERRED_TOOL_NAMES.has(n)).toBe(false);
  });
  it("defers the five heavy tools unless alwaysLoad or provider-native", () => {
    for (const n of ["AskUserQuestion", "Agent", "Skill", "TodoWrite", "WebFetch"]) {
      expect(isLeanPlusDeferredTool({ name: n } as any, undefined)).toBe(true);
      expect(isLeanPlusDeferredTool({ name: n } as any, { alwaysLoad: true } as any)).toBe(false);
      expect(isLeanPlusDeferredTool({ name: n, providerNative: {} } as any, undefined)).toBe(false);
    }
  });
});
