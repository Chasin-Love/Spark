import { describe, expect, it } from "vitest";
import {
  resolveConfiguredAccountLabel,
  shouldOpenStartupLoginEntry,
} from "../src/lib/modelProviderAvailability";

describe("startup login gate recognises the user's own providers", () => {
  it("does not open when a usable provider exists, even with no family domain and no user", () => {
    expect(
      shouldOpenStartupLoginEntry({ hasUser: false, hasUsableProvider: true, providerFamilyDomain: null }),
    ).toBe(false);
  });
  it("opens on a fresh install with nothing configured", () => {
    expect(
      shouldOpenStartupLoginEntry({ hasUser: false, hasUsableProvider: false, providerFamilyDomain: null }),
    ).toBe(true);
  });
  it("opens when signed in but no family and no models (old behaviour kept)", () => {
    expect(
      shouldOpenStartupLoginEntry({ hasUser: true, hasUsableProvider: false, providerFamilyDomain: undefined }),
    ).toBe(true);
  });
});

describe("sidebar account label", () => {
  const view = (providers: unknown[]) => ({ revision: 1, providers }) as never;
  it("is null with no usable provider", () => {
    expect(resolveConfiguredAccountLabel(null)).toBeNull();
    expect(resolveConfiguredAccountLabel(view([{ providerId: "a", models: [] }]))).toBeNull();
  });
  it("names one provider", () => {
    expect(
      resolveConfiguredAccountLabel(view([{ providerId: "ollama", providerName: "Ollama", models: [{}] }])),
    ).toBe("Ollama");
  });
  it("counts extra providers", () => {
    expect(
      resolveConfiguredAccountLabel(
        view([
          { providerId: "ollama", providerName: "Ollama", models: [{}] },
          { providerId: "k", models: [{}] },
        ]),
      ),
    ).toBe("Ollama +1");
  });
});

import { readFileSync } from "node:fs";
describe("footer menu entry", () => {
  const src = readFileSync(new URL("../src/WorkspaceSidebarFooter.tsx", import.meta.url), "utf8");
  it("opens settings with a Manage models label when providers are configured", () => {
    expect(src).toContain("configuredAccountLabel && onSettingsButtonClick ? onSettingsButtonClick : onLogin");
    expect(src).toContain('"sidebar.profile.manageModels"');
  });
  it("all locales carry the label in English", () => {
    for (const l of ["en-US", "ja-JP", "ko-KR", "ru-RU", "zh-CN"]) {
      const t = readFileSync(new URL(`../src/i18n/locales/${l}.ts`, import.meta.url), "utf8");
      expect(t).toContain('"sidebar.profile.manageModels": "Manage models"');
    }
  });
});
