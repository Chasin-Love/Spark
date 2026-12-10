import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { INERT_ENDPOINT_ORIGIN, isInertEndpointOrigin } from "../../shared/src/forgeEndpoint.js";
import {
  SELECTABLE_LOCALES,
  isLocale,
  isLocalePreference,
  resolvePersistedUiLocale,
  resolvePersistedUiLocalePreference,
  resolveLocaleFromLanguageTag,
  toZhOrEnLocale,
} from "../../shared/src/locale.js";
import { resolveDesktopProductIdentity } from "../../desktop/scripts/desktop-product-identity.mjs";

const pk = resolve(import.meta.dirname, "../..");
const read = (p: string) => readFileSync(resolve(pk, p), "utf8");
const png = (p: string) => {
  const b = readFileSync(resolve(pk, p));
  expect(b.subarray(1, 4).toString()).toBe("PNG");
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
};

describe("patch 5: logo v12", () => {
  it("UI logo assets are the v12 PNGs and the vendor Z path is gone", () => {
    expect(png("ui/src/assets/spark/spark-logo.png")).toEqual({ w: 512, h: 512 });
    expect(png("ui/src/assets/spark/spark-logo-light.png")).toEqual({ w: 256, h: 256 });
    expect(png("ui/src/assets/highspeed/zai-logo.png")).toEqual({ w: 512, h: 512 });
    expect(read("ui/src/assets/spark/NOTICE.txt")).toContain("Private use only");
    expect(read("ui/src/assets/provider-icons/logo-zai.svg")).toContain("data:image/png;base64,");
    const startup = read("ui/src/root/RootStartupLoading.tsx");
    expect(startup).not.toContain("M134.4");
    expect(startup).toContain("spark-logo.png");
    expect(read("ui/src/components/ui/SparkAboutLogo.tsx")).toContain("spark-logo.png");
    expect(read("ui/src/WindowsTopLeftLogo.tsx")).toContain('aria-label="Spark"');
  });
  it("desktop icon set is v12 at every size, ico and icns are valid", () => {
    for (const n of [16, 24, 32, 48, 64, 128, 256, 512, 1024])
      expect(png(`desktop/build/icons/${n}x${n}.png`)).toEqual({ w: n, h: n });
    for (const f of ["icon.png", "icon_windows.png", "icon_installer.png"])
      expect(png(`desktop/build/${f}`)).toEqual({ w: 1024, h: 1024 });
    for (const f of ["icon.ico", "icon_installer.ico"]) {
      const b = readFileSync(resolve(pk, `desktop/build/${f}`));
      expect([b.readUInt16LE(0), b.readUInt16LE(2)]).toEqual([0, 1]);
      expect(b.readUInt16LE(4)).toBeGreaterThanOrEqual(6);
    }
    for (const f of ["icon.icns", "icon_installer.icns"]) {
      const b = readFileSync(resolve(pk, `desktop/build/${f}`));
      expect(b.subarray(0, 4).toString()).toBe("icns");
      expect(b.readUInt32BE(4)).toBe(b.length);
    }
  });
  it("app name, window title and installer logs say Spark", () => {
    expect(resolveDesktopProductIdentity({ SPARK_ENV: "production" }).productName).toBe("Spark");
    expect(resolveDesktopProductIdentity({ SPARK_ENV: "test" }).productName).toBe("Spark Preview");
    expect(read("desktop/src/renderer/index.html")).toContain("<title>Spark</title>");
    const nsh = read("desktop/build/installer.nsh");
    expect(nsh).toContain("Spark-installer.log");
    expect(nsh).not.toContain("Forge-installer.log");
    expect(JSON.parse(read("desktop/package.json")).productName).toBe("Spark");
  });
});

describe("patch 5: login screen", () => {
  const w = read("ui/src/WelcomeScreen.tsx");
  it("no vendor browser login, no region switch, no vendor terms links", () => {
    expect(w).not.toContain("login.singleLogin.browserButton");
    expect(w).not.toContain("TID_LOGIN_REGION_SWITCH");
    expect(w).not.toContain("TID_OAUTH_LOGIN_BUTTON");
    expect(w).not.toContain("setLocalePreference");
    expect(w).not.toContain("forge.z.ai");
    expect(w).not.toContain("login.agreement");
  });
  it("keeps the API key route and adds Continue without a model that only closes the card", () => {
    expect(w).toContain("login.useApiKey");
    expect(w).toContain('data-testid="login-continue-without-model"');
    expect(w).toMatch(/login-continue-without-model[\s\S]{0,200}onComplete\("skip"\)/);
  });
  it("all 5 locales carry the new string", () => {
    for (const l of ["en-US", "zh-CN", "ja-JP", "ko-KR", "ru-RU"])
      expect(read(`ui/src/i18n/locales/${l}.ts`)).toContain('"login.continueWithoutModel"');
  });
});

describe("patch 5: languages and migration", () => {
  it("Chinese is not offered; follow-system never picks it", () => {
    expect(SELECTABLE_LOCALES).toEqual(["en-US"]);
    for (const tag of ["zh-CN", "zh", "ja-JP", "ko-KR", "ru-RU", "fr", "", null])
      expect(resolveLocaleFromLanguageTag(tag as string | null)).toBe("en-US");
    for (const f of ["ui/src/settingsPageHelpers.tsx", "ui/src/WorkspaceSidebarFooter.tsx", "ui/src/i18n/LocaleSwitcher.tsx"]) {
      const s = read(f);
      expect(s).toContain("SELECTABLE_LOCALES");
      expect(s).not.toMatch(/\bSUPPORTED_LOCALES\b/);
    }
  });
  it("Migrate from Claude Code has no entry point left", () => {
    expect(read("ui/src/onboarding/OccupationOnboarding.tsx")).toContain('(["suggestions", "memory"] as const)');
    const s = read("ui/src/SettingsPage.tsx");
    expect(s).not.toContain("onOpenMigration");
    expect(s).not.toContain("requestMigrationDialog");
  });
});

describe("47b: Claude-history import warns about raw transcript copies", () => {
  // #47b (R351/R353): importing Claude history copies raw jsonl transcripts that may hold
  // secrets — the import UI must say so plainly, before the user scans/imports.
  it("both import surfaces render the raw-copy notice", () => {
    for (const f of [
      "ui/src/settings/MigrationSection.tsx",
      "ui/src/onboarding/OnboardingFlowParts.tsx",
    ]) {
      const s = read(f);
      expect(s).toContain("migration-raw-copy-notice");
      expect(s).toContain("settings.migration.noticeTitle");
      expect(s).toContain("settings.migration.noticeDescription");
    }
  });
  it("the notice text says secrets are copied too", () => {
    const s = read("ui/src/i18n/locales/en-US.ts");
    expect(s).toContain("settings.migration.noticeDescription");
    expect(s).toMatch(/full, unedited copies of your chats.*secrets.*copied too/s);
  });
});

describe("47c: filesystem MCP workspace append is shown, never silent", () => {
  // #47c (R352): an MCP server named "filesystem" silently gets the current workspace
  // appended at run time — the user must see that before/where they manage the server.
  it("the MCP list and edit form both show the workspace-append note", () => {
    for (const f of [
      "ui/src/settings/McpServerList.tsx",
      "ui/src/settings/McpServerForm.tsx",
    ]) {
      const s = read(f);
      expect(s).toContain("settings.mcp.filesystemWorkspaceNote");
      expect(s).toContain("mcp-filesystem-workspace-note");
    }
  });
  it("the note says the workspace folder is added at run time and not saved", () => {
    const s = read("ui/src/i18n/locales/en-US.ts");
    expect(s).toContain("settings.mcp.filesystemWorkspaceNote");
    expect(s).toMatch(/adds the current workspace folder.*at run time/s);
  });
  it("the runtime still warns at the moment of append (warn, never block)", () => {
    const s = read("services/src/session/mcpWorkspaceScope.ts");
    expect(s).toContain("console.warn");
  });
});

describe("47d: search index redacts secrets and change tracker skips .env/huge files", () => {
  it("every fresh searchableText write goes through redactIndexSecrets", () => {
    const repo = read("services/src/session/taskIndexRepo.ts");
    expect(repo).toContain("redactIndexSecrets(params.searchableText)");
  });
  it("the change tracker gates record() on secret paths and the size cap", () => {
    const tracker = read("services/src/session/fileChangeTracker.ts");
    expect(tracker).toContain("if (isSecretEnvPath(path)) return false;");
    expect(tracker).toContain("if (!shouldTrackFileContent(path, beforeContent, afterContent)) return;");
  });
  it("behavioral tests exist for both halves", () => {
    expect(read("services/test/redactIndexSecrets.test.ts")).toContain("redactIndexSecrets");
    expect(read("services/test/fileChangeTrackerLimits.test.ts")).toContain("isSecretEnvPath");
  });
});

describe("47f: off-peak form says instructions are plain text and unattended", () => {
  it("the form shows both notices and the strings exist", () => {
    const view = read("ui/src/settings/OffPeakEditView.tsx");
    expect(view).toContain("offPeak.form.permissionWarning");
    expect(view).toContain("offPeak.form.plainTextNotice");
    const en = read("ui/src/i18n/locales/en-US.ts");
    expect(en).toContain('"offPeak.form.plainTextNotice"');
    expect(en).toContain("saved on this computer as plain text");
  });
});

describe("patch 5: English only", () => {
  it("old saved languages fall back to English", () => {
    for (const v of ["zh-CN", "ja-JP", "ko-KR", "ru-RU"]) {
      expect(isLocale(v)).toBe(false);
      expect(isLocalePreference(v)).toBe(false);
      expect(toZhOrEnLocale(v as "zh-CN")).toBe("en-US");
      expect(resolvePersistedUiLocale({ locale: v })).toBe("en-US");
      expect(resolvePersistedUiLocale({ locale: "en-US", uiLocale: v })).toBe("en-US");
      expect(resolvePersistedUiLocalePreference({ localePreference: v })).toBe("en-US");
    }
    expect(isLocale("en-US")).toBe(true);
    expect(isLocalePreference("system")).toBe(true);
    expect(resolvePersistedUiLocalePreference({ localePreference: "system" })).toBe("system");
  });
  it("the message table does not import any other language file", () => {
    const m = read("ui/src/i18n/localeMessages.ts");
    expect(m).toContain('import enUS from "./locales/en-US.js"');
    expect(m).not.toMatch(/locales\/(zh-CN|ja-JP|ko-KR|ru-RU)/);
  });
  it("en-US has no Chinese, Japanese, Korean or Russian text in any value", () => {
    const bad = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af\u0400-\u04ff\u3000-\u303f\uff00-\uffef]/;
    const offenders = read("ui/src/i18n/locales/en-US.ts")
      .split("\n")
      .filter((l) => !l.trim().startsWith("//"))
      .map((l) => l.replace(/^\s*"[^"]*":/, ""))
      .filter((l) => bad.test(l));
    expect(offenders).toEqual([]);
  });
  it("every literal message id used in the UI exists in en-US (no raw keys on screen)", async () => {
    const { readdirSync, statSync } = await import("node:fs");
    const keys = new Set([...(read("ui/src/i18n/locales/en-US.ts") + read("ui/src/request-security-edition/messages.ts")).matchAll(/^\s*"([A-Za-z0-9_.\-]+)":/gm)].map((m) => m[1]));
    const missing: string[] = [];
    const walk = (dir: string) => {
      for (const f of readdirSync(resolve(pk, dir))) {
        const rel = `${dir}/${f}`;
        if (f === "node_modules" || f === "locales") continue;
        if (statSync(resolve(pk, rel)).isDirectory()) walk(rel);
        else if (/\.(ts|tsx)$/.test(f))
          for (const m of read(rel).matchAll(/\bid:\s*"([a-zA-Z][A-Za-z0-9_.\-]*\.[A-Za-z0-9_.\-]*[A-Za-z0-9_\-])"/g))
            if (!keys.has(m[1]!)) missing.push(`${m[1]} (${rel})`);
      }
    };
    walk("ui/src");
    expect(missing).toEqual([]);
}, 60000);
});

describe("patch 5: remote log lines", () => {
  it("connect log lines are English", () => {
    const s = read("desktop/src/main/desktopRemoteSessions.ts");
    expect(s).toContain("through the window host");
    expect(s).not.toContain("正在通过窗口");
    expect(s).not.toContain("workspace 已连接");
    expect(s).not.toContain("workspace 已自动重连");
    expect(s).not.toContain("远程工作区连接已结束");
  });
});

describe("patch 5: cafe text", () => {
  it("says files/projects are kept, cafe logins removed, earlier logins kept (5 locales)", () => {
    expect(read("ui/src/i18n/locales/en-US.ts")).toContain(
      "Files and projects are never deleted. Logins added during Cafe mode are removed at the end; logins saved before it are kept.",
    );
    for (const l of ["en-US", "zh-CN", "ja-JP", "ko-KR", "ru-RU"]) {
      const m = /"settings\.cafeModeDescription": "([^"]*)"/.exec(read(`ui/src/i18n/locales/${l}.ts`));
      expect(m, l).toBeTruthy();
      expect(m![1]).not.toMatch(/never deleted\.$|绝不会被删除。$|削除されません。$|삭제되지 않습니다\.$|не удаляются\.$/);
    }
  });
});

describe("patch 5: startup downloads and fetches", () => {
  it("preinstalled-tools auto-install is off by default", () => {
    expect(read("desktop/src/preinstalled-tools/process.ts")).toContain("preinstalledToolsAutoInstall ?? false");
    expect(read("desktop/src/preinstalled-tools/coordinator.ts")).toContain("private autoInstallEnabled = false;");
  });
  it("the client config fetch makes no request when vendor endpoints are off", () => {
    expect(isInertEndpointOrigin(INERT_ENDPOINT_ORIGIN)).toBe(true);
    expect(isInertEndpointOrigin("https://example.org")).toBe(false);
    const s = read("desktop/src/main/desktopContextPromptRollout.ts");
    expect(s.indexOf("isInertEndpointOrigin(endpointOrigin)")).toBeGreaterThan(0);
    expect(s.indexOf("isInertEndpointOrigin(endpointOrigin)")).toBeLessThan(s.indexOf("net.request("));
  });

  it("en-US does not define a key that the spread-in security messages also define (TS2783)", () => {
    const own = [...read("ui/src/i18n/locales/en-US.ts").matchAll(/^\s*"([A-Za-z0-9_.\-]+)":/gm)].map((m) => m[1]);
    const sec = new Set([...read("ui/src/request-security-edition/messages.ts").matchAll(/^\s*"([A-Za-z0-9_.\-]+)":/gm)].map((m) => m[1]));
    expect(own.filter((k) => sec.has(k as string))).toEqual([]);
    expect(new Set(own).size).toBe(own.length);
  });
});
