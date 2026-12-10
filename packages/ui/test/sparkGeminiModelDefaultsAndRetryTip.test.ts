import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseSparkBuiltinModelConfigRules } from "@spark/provider";

const cfg = (f: string) => JSON.parse(readFileSync(resolve(__dirname, "../../../config/provider", f), "utf8"));

describe("Gemini model defaults for manually added models", () => {
  for (const file of ["forge-builtin.json", "forge-builtin.test.json"]) {
    describe(file, () => {
      const d = cfg(file);
      const rules = d.config.modelConfigRules.modelRules as any[];
      const rule = rules.find((r) => typeof r.modelMatch === "string" && r.modelMatch.includes("gemini"));
      it("a Gemini 3.x/4.x rule exists with 1,048,576 context and 65,536 max output", () => {
        expect(rule).toBeDefined();
        expect(rule.config.properties.contextWindow).toBe(1048576);
        expect(rule.config.optionSpecs.maxOutputTokens.max).toBe(65536);
        expect(rule.config.properties.inputFormat.supportsImage).toBe(true);
      });
      it("the pattern matches the documented ids and not unrelated models", () => {
        const re = new RegExp(`^(?:${rule.modelMatch})$`);
        for (const id of ["gemini-4-hydrogen", "gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash-lite", "gemini-3-flash-preview"]) expect(re.test(id), id).toBe(true);
        for (const id of ["gpt-5.4", "llama-3.3-70b-instruct", "gemma-4-31b-it", "gemini-2.5-flash"]) expect(re.test(id), id).toBe(false);
      });
      it("it comes after the catch-all so it wins, and the release decoder accepts the file", () => {
        expect(rules[0].modelMatch).toBe(".*");
        expect(rules.indexOf(rule)).toBeGreaterThan(0);
        expect(() => parseSparkBuiltinModelConfigRules(d.config.modelConfigRules)).not.toThrow();
        expect(d.revision).toBeGreaterThanOrEqual(49);
      });
    });
  }
});

describe("Reconnecting tooltip shows the provider message", () => {
  const src = readFileSync(resolve(__dirname, "../src/chat-input-toolbar/display.tsx"), "utf8");
  it("title includes HTTP status and the error text", () => {
    expect(src).toMatch(/retryDetail/);
    expect(src).toMatch(/HTTP \$\{apiRetry\.errorStatus\}\$\{retryDetail\}/);
    expect(src).toMatch(/apiRetry\.error !== "Model retry scheduled"/);
  });
});
