import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  LOGIN_PROVIDER_PRESETS,
  buildLoginApiKeySkipSettings,
  buildLoginProviderInitialConfig,
  resolveLoginApiKeyDefaultProvider,
  validateLoginProviderForm,
} from "../src/login/LoginApiKeyForm.helpers";

describe("first-run connect-a-model screen is neutral", () => {
  it("local first, no vendor pre-selected, any locale", () => {
    expect(LOGIN_PROVIDER_PRESETS[0]!.id).toBe("ollama");
    expect(resolveLoginApiKeyDefaultProvider("zh-CN")).toBe("ollama");
    expect(resolveLoginApiKeyDefaultProvider("en-US")).toBe("ollama");
  });
  it("lists local, custom, Anthropic, OpenAI and no vendor branding or links", () => {
    expect(LOGIN_PROVIDER_PRESETS.map((p) => p.id)).toEqual(["ollama", "custom", "anthropic", "openai"]);
    const all = JSON.stringify(LOGIN_PROVIDER_PRESETS);
    expect(all).not.toMatch(/z\.ai|bigmodel|zhipu/i);
    const form = readFileSync(resolve(__dirname, "../src/login/LoginApiKeyForm.tsx"), "utf8");
    const helpers = readFileSync(resolve(__dirname, "../src/login/LoginApiKeyForm.helpers.ts"), "utf8");
    expect(form + helpers).not.toMatch(/ZAI_PROVIDER_ID|BIGMODEL_PROVIDER_ID|zai-api|bigmodel-api|"zai"|"bigmodel"/);
  });
  it("local needs no key; keyed providers do; bad addresses are explained", () => {
    expect(validateLoginProviderForm("ollama", { apiKey: "", baseUrl: "" })).toBeNull();
    expect(validateLoginProviderForm("anthropic", { apiKey: "", baseUrl: "" })).toMatch(/API key/);
    expect(validateLoginProviderForm("custom", { apiKey: "", baseUrl: "" })).toMatch(/endpoint/i);
    expect(validateLoginProviderForm("custom", { apiKey: "", baseUrl: "ftp://x" })).toMatch(/http/);
    expect(validateLoginProviderForm("custom", { apiKey: "", baseUrl: "http://127.0.0.1:8080/v1" })).toBeNull();
  });
  it("saves a plain provider with the right wire type and trims the address", () => {
    const o = buildLoginProviderInitialConfig("ollama", { apiKey: "", baseUrl: "" });
    expect(o.api).toEqual({ type: "openai-chat-completions", baseUrl: "http://127.0.0.1:11434/v1" });
    expect(o.access.apiKey).toBe("local");
    const a = buildLoginProviderInitialConfig("anthropic", { apiKey: " k ", baseUrl: "" });
    expect(a.api.type).toBe("anthropic-messages");
    expect(a.access.apiKey).toBe("k");
    expect(buildLoginProviderInitialConfig("custom", { apiKey: "", baseUrl: "http://h/v1/" }).api.baseUrl).toBe("http://h/v1");
  });
  it("skip does not choose a vendor family", () => {
    const s = buildLoginApiKeySkipSettings(5);
    expect(Object.keys(s)).not.toContain("providerFamilyDomain");
  });
});
