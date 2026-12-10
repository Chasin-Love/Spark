import { describe, expect, it } from "vitest";
import {
  describeFirstPromptSize,
  isLocalBaseUrl,
  isThisComputerOrOllamaUrl,
  readDefaultModelFacts,
  resolveEffectiveToolSearchMode,
} from "../../shared/src/lean-tools";

const ollamaConfig = (extra: Record<string, unknown> = {}) => ({
  schemaVersion: 1,
  config: {
    providerConfigRules: {
      providerRules: [
        { providerId: "p", config: { api: { type: "openai-chat-completions", baseUrl: "http://localhost:11434/v1" } } },
      ],
    },
    modelConfigRules: { providerModelRules: [], manualProviderModelRules: [], ...extra },
    defaultModelSelection: { providerId: "p", modelId: "qwen3.5:2b" },
  },
});

describe("lean tools for small local models", () => {
  it("recognises local addresses and not vendor hosts", () => {
    expect(isLocalBaseUrl("http://localhost:11434/v1")).toBe(true);
    expect(isLocalBaseUrl("http://192.168.1.5:8080/v1")).toBe(true);
    expect(isLocalBaseUrl("https://api.openai.com/v1")).toBe(false);
    expect(isLocalBaseUrl("not a url")).toBe(false);
  });
  it("auto: small local model with unknown context goes lean", () => {
    const model = readDefaultModelFacts(ollamaConfig());
    expect(resolveEffectiveToolSearchMode({ toolSearchMode: "off", leanTools: "auto", model })).toBe("local");
  });
  it("auto: on this computer or Ollama, even a declared 1M window goes lean (the server decides what fits)", () => {
    const rule = { manualProviderModelRules: [{ providerId: "p", modelId: "qwen3.5:2b", config: { properties: { contextWindow: 1000000 } } }] };
    expect(
      resolveEffectiveToolSearchMode({ toolSearchMode: "off", leanTools: "auto", model: readDefaultModelFacts(ollamaConfig(rule)) }),
    ).toBe("local");
    expect(isThisComputerOrOllamaUrl("http://127.0.0.1:11434/v1")).toBe(true);
    expect(isThisComputerOrOllamaUrl("http://192.168.1.5:8080/v1")).toBe(false);
    expect(isThisComputerOrOllamaUrl("https://api.openai.com/v1")).toBe(false);
  });
  it("auto: local model with 32768 goes lean, with 131072 does not (other network hosts keep the window rule)", () => {
    const rule = (cw: number) => ({
      manualProviderModelRules: [{ providerId: "p", modelId: "qwen3.5:2b", config: { properties: { contextWindow: cw } } }],
    });
    const lan = (cw: number) => {
      const cfg: any = ollamaConfig(rule(cw));
      cfg.config.providerConfigRules.providerRules[0].config.api.baseUrl = "http://192.168.1.5:8080/v1";
      return readDefaultModelFacts(cfg);
    };
    expect(resolveEffectiveToolSearchMode({ toolSearchMode: "off", leanTools: "auto", model: lan(32768) })).toBe("local");
    expect(resolveEffectiveToolSearchMode({ toolSearchMode: "off", leanTools: "auto", model: lan(131072) })).toBe("off");
  });
  it("auto: vendor or own-key remote model is never changed (parity)", () => {
    const cfg: any = ollamaConfig();
    cfg.config.providerConfigRules.providerRules[0].config.api.baseUrl = "https://api.example.com/v1";
    expect(resolveEffectiveToolSearchMode({ toolSearchMode: "off", leanTools: "auto", model: readDefaultModelFacts(cfg) })).toBe("off");
  });
  it("on forces local, off keeps the user's choice, user's own mode is never overridden", () => {
    expect(resolveEffectiveToolSearchMode({ toolSearchMode: "off", leanTools: "on" })).toBe("local");
    expect(resolveEffectiveToolSearchMode({ toolSearchMode: "off", leanTools: "off", model: readDefaultModelFacts(ollamaConfig()) })).toBe("off");
    expect(resolveEffectiveToolSearchMode({ toolSearchMode: "auto", leanTools: "on" })).toBe("auto");
  });
  it("auto: no default model marked (picked in the chat box) but a local Ollama provider exists goes lean", () => {
    const cfg: any = ollamaConfig();
    delete cfg.config.defaultModelSelection;
    expect(resolveEffectiveToolSearchMode({ toolSearchMode: "off", leanTools: "auto", model: readDefaultModelFacts(cfg) })).toBe("local");
    cfg.config.providerConfigRules.providerRules[0].config.api.baseUrl = "https://api.example.com/v1";
    expect(resolveEffectiveToolSearchMode({ toolSearchMode: "off", leanTools: "auto", model: readDefaultModelFacts(cfg) })).toBe("off");
  });
  it("never throws on broken config and reports measured sizes", () => {
    expect(readDefaultModelFacts(null)).toBeUndefined();
    expect(readDefaultModelFacts({ config: 5 })).toBeUndefined();
    const full = describeFirstPromptSize(false);
    const lean = describeFirstPromptSize(true);
    expect(full.estimatedTokens).toBeGreaterThan(lean.estimatedTokens);
    expect(full.suggestedContext).toBe(24576);
  });
});

import { explainEffectiveToolSearchMode as explainLean } from "@spark/shared";

describe("explainEffectiveToolSearchMode (reason for the log line)", () => {
  it("says small-local-model for a localhost Ollama URL", () => {
    expect(
      explainLean({ toolSearchMode: "off", leanTools: "auto", model: { baseUrl: "http://localhost:11434/v1" } }),
    ).toEqual({ mode: "local", reason: "small-local-model" });
  });
  it("says model-not-local-or-unknown when no model facts were found", () => {
    expect(explainLean({ toolSearchMode: "off", leanTools: "auto", model: undefined })).toEqual({
      mode: "off",
      reason: "model-not-local-or-unknown",
    });
  });
  it("says lean-off and user-set-mode when those settings decide", () => {
    expect(explainLean({ toolSearchMode: "off", leanTools: "off" }).reason).toBe("lean-off");
    expect(explainLean({ toolSearchMode: "auto", leanTools: "auto" }).reason).toBe("user-set-mode");
  });
  it("says forced-on when lean is on", () => {
    expect(explainLean({ toolSearchMode: "off", leanTools: "on" })).toEqual({ mode: "local", reason: "forced-on" });
  });
});
