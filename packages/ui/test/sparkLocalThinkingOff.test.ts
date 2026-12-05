import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { compileModelOptionMap } from "../../model-option-map/src/compiler";

// Local models (Ollama on localhost) that nobody has described get an optional "disabled" thinking level.
// "disabled" sends reasoning_effort "none" (verified on Ollama); "enabled" sends nothing extra, so nothing changes by default.
for (const file of ["zcode-builtin.json", "zcode-builtin.test.json"]) {
  describe(`local thinking-off rule in ${file}`, () => {
    const d = JSON.parse(readFileSync(resolve(__dirname, "../../../config/provider", file), "utf8"));
    const rule = d.config.modelConfigRules.providerSiteRules.find((r: any) => /localhost/.test(r.baseUrlMatch));
    it("exists with both levels", () => {
      expect(rule.apiTypeMatch).toBe("openai-chat-completions");
      expect(rule.config.optionSpecs.reasoningLevel.values).toEqual(["disabled", "enabled"]);
    });
    it("matches local urls only", () => {
      const re = new RegExp(`^(?:${rule.baseUrlMatch})$`);
      for (const u of ["http://localhost:11434/v1", "http://127.0.0.1:11434/v1/", "http://localhost:11434", "http://localhost/v1"]) expect(re.test(u), u).toBe(true);
      for (const u of ["https://api.openai.com/v1", "http://example.com:11434/v1", "http://localhostevil.com/v1"]) expect(re.test(u), u).toBe(false);
    });
    it("disabled -> reasoning_effort none, enabled -> nothing extra", () => {
      const p = compileModelOptionMap(rule.config.optionSpecs.reasoningLevel.map, "reasoningLevel");
      expect(p.evaluate("disabled")).toEqual({ reasoning_effort: "none" });
      expect(p.evaluate("enabled")).toEqual({});
    });
  });
}
