import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// The catch-all rule applies to every model nobody has described (local Ollama models included).
// 1,000,000 told Spark never to compact a conversation; a small local model cannot hold that.
describe("catch-all model context default", () => {
  for (const file of ["zcode-builtin.json", "zcode-builtin.test.json"]) {
    it(`${file}: unknown models get a conservative 32768 window`, () => {
      const d = JSON.parse(readFileSync(resolve(__dirname, "../../../config/provider", file), "utf8"));
      const rules = d.config.modelConfigRules.modelRules;
      expect(rules[0].modelMatch).toBe(".*");
      expect(rules[0].config.properties.contextWindow).toBe(32768);
      expect(d.revision).toBeGreaterThanOrEqual(47);
    });
  }
  it("named models keep their own big windows", () => {
    const d = JSON.parse(readFileSync(resolve(__dirname, "../../../config/provider/zcode-builtin.json"), "utf8"));
    const named = d.config.modelConfigRules.modelRules.slice(1).filter((r: any) => r.config?.properties?.contextWindow >= 1000000);
    expect(named.length).toBeGreaterThan(0);
  });
});
