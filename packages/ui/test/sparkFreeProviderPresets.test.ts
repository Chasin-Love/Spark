import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseSparkBuiltinModelConfigRules, parseSparkBuiltinProviderConfigRules } from "@spark/provider";

// Free-tier presets (checked against the vendors' own docs on 2026-11-30).
// Each one uses OpenAI chat completions, no vendor logo, and a name that says the limits apply.
const FILES = ["forge-builtin.json", "forge-builtin.test.json"];
const EXPECT: Record<string, { baseUrl: string; models: string[] }> = {
  "google-ai-studio": {
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    models: ["gemini-3.5-flash-lite", "gemini-3.6-flash", "gemini-3.8-flash", "gemini-4-hydrogen"],
  },
  "nvidia-nim": { baseUrl: "https://integrate.api.nvidia.com/v1", models: [] },
  "openrouter-free": { baseUrl: "https://openrouter.ai/api/v1", models: [] },
};

function load(file: string) {
  return JSON.parse(readFileSync(resolve(__dirname, "../../../config/provider", file), "utf8"));
}

describe("free-tier provider presets", () => {
  for (const file of FILES) {
    describe(file, () => {
      const d = load(file);
      const templates = d.config.providerConfigRules.templateRules as any[];

      it("revision was bumped so cached copies are replaced", () => {
        expect(d.revision).toBeGreaterThanOrEqual(49);
      });

      it("the real release decoder accepts the whole file", () => {
        expect(() => parseSparkBuiltinProviderConfigRules(d.config.providerConfigRules)).not.toThrow();
        expect(() => parseSparkBuiltinModelConfigRules(d.config.modelConfigRules)).not.toThrow();
        const decoded = parseSparkBuiltinProviderConfigRules(d.config.providerConfigRules);
        for (const id of Object.keys(EXPECT)) expect(decoded.providerTemplates.get(id)).toBeDefined();
      });

      for (const [id, want] of Object.entries(EXPECT)) {
        it(`${id}: chat completions, right base URL, no logo, no trailing /chat/completions`, () => {
          const t = templates.find((x) => x.templateId === id);
          expect(t).toBeDefined();
          expect(t.config.api.type).toBe("openai-chat-completions");
          expect(t.config.api.baseUrl).toBe(want.baseUrl);
          expect(t.config.api.baseUrl).not.toMatch(/chat\/completions/);
          expect(t.config.logo).toBeUndefined();
          expect(t.config.access.type).toBe("api-key");
          expect(t.templateNameMap["en-US"].length).toBeGreaterThan(5);
          if (want.models.length) expect(t.config.builtinModelIds).toEqual(want.models);
          expect(t.config.builtinModelIds.length).toBeGreaterThan(0);
        });

        it(`${id}: every default model is enabled and has no duplicate`, () => {
          const t = templates.find((x) => x.templateId === id);
          const ids = t.config.builtinModelIds as string[];
          expect(new Set(ids).size).toBe(ids.length);
          const rules = (d.config.modelConfigRules.templateModelRules as any[]).filter((r) => r.templateId === id);
          for (const m of ids) {
            const r = rules.find((x) => x.modelId === m);
            expect(r, `${id}/${m}`).toBeDefined();
            expect(r.config.enabled).toBe(true);
          }
        });
      }

      it("OpenRouter free preset only lists :free models", () => {
        const t = templates.find((x) => x.templateId === "openrouter-free");
        for (const m of t.config.builtinModelIds as string[]) expect(m.endsWith(":free")).toBe(true);
      });

      it("Gemini models carry the 1M window Google documents", () => {
        const rules = (d.config.modelConfigRules.templateModelRules as any[]).filter((r) => r.templateId === "google-ai-studio");
        expect(rules.length).toBe(4);
        for (const r of rules) expect(r.config.properties.contextWindow).toBe(1048576);
      });

      it("Groq, Cerebras, Mistral and GitHub Models are NOT shipped as free presets", () => {
        const ids = templates.map((x) => x.templateId).join(" ");
        expect(ids).not.toMatch(/groq|cerebras|mistral|github/i);
      });
    });
  }
});
