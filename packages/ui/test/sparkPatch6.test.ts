import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const pk = resolve(import.meta.dirname, "../..");
const read = (p: string) => readFileSync(resolve(pk, p), "utf8");

describe("patch 6: no vendor upsell and no vendor mark", () => {
  it("the vendor purchase button renders nothing", () => {
    const s = read("ui/src/settings/CodingPlanEntryButton.tsx");
    expect(s).toMatch(/export function CodingPlanEntryButton\([^)]*\)[^{]*\{\s*return null;/);
  });
  it("the no-model banner no longer says Upgrade", () => {
    const en = read("ui/src/i18n/locales/en-US.ts");
    expect(en).toContain("No model yet. Add your own: an API key from a provider, or a local model such as Ollama.");
    expect(en).toContain('"chat.error.setModels": "Add a model"');
    expect(en).not.toContain("Upgrade or set a custom model");
  });
  it("the empty-state watermark is the v12 logo, not the vendor Z outline", () => {
    const s = read("ui/src/v4/ConversationDraftEmptyState.tsx");
    expect(s).not.toContain("Z.svg");
    expect(s).not.toContain("M398.97 0.5L147.576");
    expect(s).toContain("assets/spark/spark-logo.png");
  });
  it("remote suggested-prompt icons are never fetched", () => {
    const s = read("ui/src/v4/ConversationDraftSuggestedPrompts.tsx");
    // The behaviour itself is tested for real in sparkSuggestedIconUrl.test.ts; here we only check the wiring.
    expect(s).toContain("resolveLocalSuggestedIconUrl(item.iconUrl)");
    expect(s).toContain("localSuggestedIconUrl(url, sparkFallbackIconUrl)");
  });
  it("share texts carry no vendor download link", () => {
    expect(read("ui/src/i18n/locales/en-US.ts")).not.toContain("https://forge.z.ai");
  });
  it("a forced update can never block startup", () => {
    expect(read("desktop/src/main/index.ts")).toMatch(/\n\s+false && SPARK_PRODUCT_FLAVOR === "production"/);
  });
});

describe("patch 6: page titles, icons and packaging use the Spark name", () => {
  it("HTML pages", () => {
    for (const p of [
      "desktop/src/renderer/cua-permission-panel.html",
      "desktop/src/renderer/plugin-sandbox.html",
      "web/index.html",
      "web-share/index.html",
    ]) {
      const s = read(p);
      expect(s).not.toMatch(/<title>[^<]*Z ?Code/);
      expect(s).not.toContain('lang="zh-CN"');
    }
    expect(read("web/index.html")).not.toContain("ABdWlDQ1BrQ0dD"); // old vendor favicon
  });
  it("desktop dialogs and menus", () => {
    for (const p of [
      "desktop/src/main/about.ts",
      "desktop/src/main/desktopOAuthDeepLink.ts",
      "desktop/src/main/forceUpdatePrompt.ts",
      "shared/src/desktopMenu.ts",
    ]) {
      expect(read(p), p).not.toMatch(/"[^"\n]*\bZ ?Code\b(?![A-Za-z0-9_\-./:])[^"\n]*"/);
    }
  });
  it("packaging metadata", () => {
    const s = read("desktop/electron-builder.config.js");
    expect(s).not.toContain("dev@forge.z.ai");
    expect(s).not.toContain('homepage: "https://forge.z.ai"');
    expect(s).toContain('name: "Chasin Love"');
  });
  it("a forced update can never block startup", () => {
    expect(read("desktop/src/main/index.ts")).toMatch(/\n\s+false && SPARK_PRODUCT_FLAVOR === "production"/);
  });
});

describe("patch 6: cafe mode deadline stays on this device", () => {
  const walk = (dir: string, out: string[]) => {
    for (const f of readdirSync(dir)) {
      if (f === "node_modules" || f === "dist") continue;
      const p = join(dir, f);
      if (statSync(p).isDirectory()) walk(p, out);
      else if (/\.(ts|tsx)$/.test(f)) out.push(p);
    }
  };
  it("the data-sync and settings-sync code never touch the cafe keys", () => {
    const files: string[] = [];
    for (const d of ["ui/src/data-sync", "services/src/settings-sync", "services/src/plugin-sync"]) {
      if (existsSync(resolve(pk, d))) walk(resolve(pk, d), files);
    }
    expect(files.length).toBeGreaterThan(5);
    for (const f of files) expect(readFileSync(f, "utf8"), f).not.toMatch(/cafeMode/);
  });
  it("data-sync categories are only user config categories, never app settings", () => {
    const s = read("ui/src/data-sync/app/categories.ts");
    const ids = [...s.matchAll(/^\s+id: "([a-z]+)",/gm)].map((m) => m[1]);
    expect(ids.sort()).toEqual(["commands", "hooks", "mcp", "plugins", "skills", "subagents"]);
  });
  it("a forced update can never block startup", () => {
    expect(read("desktop/src/main/index.ts")).toMatch(/\n\s+false && SPARK_PRODUCT_FLAVOR === "production"/);
  });
});

describe("patch 6: auto update stays off", () => {
  it("the desktop main process never starts the vendor update check", () => {
    expect(read("desktop/src/main/index.ts")).toMatch(/initAutoUpdater\(\{\s*enabled: SPARK_AUTO_UPDATE_ENABLED && false,/);
  });
  it("a forced update can never block startup", () => {
    expect(read("desktop/src/main/index.ts")).toMatch(/\n\s+false && SPARK_PRODUCT_FLAVOR === "production"/);
  });
});

describe("patch 6c: no vendor account or plan rows, templates stay", () => {
  it("settings list builds no preset or Start Plan rows", () => {
    const nav = read("ui/src/settings/model-provider-section/useModelProviderNavigation.ts");
    expect(nav).not.toMatch(/\.\.\.codingPlanItems\.filter\(\(item\) => isStartPlanModelProviderId/);
    expect(read("ui/src/settings/ModelProviderSection.tsx")).toMatch(
      /PRESET_PROVIDER_SPECS\.filter\(\(preset\) =>\s*false &&/,
    );
  });
  it("no vendor login button", () => {
    expect(read("ui/src/settings/model-provider-section/CodingPlanStatusActions.tsx")).toContain(
      "VENDOR_LOGIN_BUTTON_ENABLED && loginVisible",
    );
  });
  it("vendor templates remain key-only in the builtin list", () => {
    const j = JSON.parse(read("../config/provider/forge-builtin.json")) as {
      config: { providerConfigRules: { templateRules: Array<{ templateId: string; config: { access?: { type?: string } } }> } };
    };
    const t = j.config.providerConfigRules.templateRules;
    for (const id of ["zai-standard-api", "bigmodel-standard-api"]) {
      const x = t.find((r) => r.templateId === id);
      expect(x, id).toBeTruthy();
      expect(x?.config.access?.type).toBe("api-key");
    }
    expect(t.length).toBeGreaterThanOrEqual(30);
  });
  it("tray hide and host message logs say what happened", () => {
    expect(read("desktop/src/main/desktopWindowLifecycle.ts")).toContain("click the tray icon to reopen");
    expect(read("desktop/src/main/broadcastHub.ts")).toContain("received type=");
    expect(read("desktop/src/main/taskRealtimeBus.ts")).toContain("received type=");
  });
  it("empty-state logo is faint", () => {
    expect(read("ui/src/v4/ConversationDraftEmptyState.tsx")).toContain("opacity-[0.08]");
  });
});

describe("patch 6e: empty provider detail is a hint, not a forever spinner", () => {
  it("Detail shows the Add provider hint when nothing is selected and loading is done", () => {
    const s = read("ui/src/settings/model-provider-section/Detail.tsx");
    expect(s).toContain("Pick a provider on the left, or use Add provider");
    expect(s).toMatch(/if \(!selectedNavItem\) \{[\s\S]{0,400}if \(!presetLoading\)/);
  });
});

describe("patch 7a: the provider list can never load forever", () => {
  it("first load and refresh both have a timeout", () => {
    expect(read("ui/src/lib/providerSettingsSnapshot.ts")).toContain("timed out. Try again.");
    expect(read("ui/src/hooks/useProviderSettingsView.ts")).toContain("slowTimer");
    expect(read("ui/src/hooks/useModelProviders.ts")).toContain("Provider refresh timed out after 20 s");
  });
});

describe("patch 7b: provider traffic is never rerouted through the vendor gateway by default", () => {
  it("the static routing port only reroutes when the vendor master switch is on", () => {
    const s = readFileSync(
      resolve(pk, "../apps/spark-cli/packages/adapters/src/model/official-coding-plan-gateway.ts"),
      "utf8",
    );
    const guard = s.indexOf('process.env.SPARK_ALLOW_VENDOR_ENDPOINTS !== "1"');
    const reroute = s.indexOf("const target = new URL(targetPath, endpointOrigin)");
    expect(guard).toBeGreaterThan(0);
    expect(guard).toBeLessThan(reroute);
  });
});

describe("patch 7c: office skill setup scripts do not fetch fonts from the vendor CDN by default", () => {
  const base = "../apps/spark-cli/packages";
  const files = [
    "documents-plugin/skills/docx/env_setup/setup_mac_linux.sh",
    "documents-plugin/skills/docx/env_setup/setup_windows.ps1",
    "spreadsheets-plugin/skills/xlsx/env_setup/setup_windows.ps1",
    "pdf-plugin/skills/pdf/env_setup/setup_mac_linux.sh",
    "pdf-plugin/skills/pdf/env_setup/setup_windows.ps1",
  ];
  it.each(files)("%s", (f) => {
    const s = readFileSync(resolve(pk, base, f), "utf8");
    expect(s).toMatch(/(FONT_CDN_BASE|FontCdnBase)\s*=\s*"http:\/\/127\.0\.0\.1:9\//);
    expect(s).toContain("SPARK_ALLOW_VENDOR_ENDPOINTS");
  });
});

import ts from "typescript";
describe("v26 locale file syntax", () => {
  it("en-US.ts has no syntax errors (a stray comma once broke the desktop build while text tests still passed)", () => {
    const src = readFileSync(new URL("../src/i18n/locales/en-US.ts", import.meta.url), "utf8");
    const out = ts.transpileModule(src, { reportDiagnostics: true, compilerOptions: { target: ts.ScriptTarget.ES2022 } });
    expect(out.diagnostics?.map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"))).toEqual([]);
  });
});
