import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ui = (p: string) => readFileSync(resolve(__dirname, "../src", p), "utf8");
const boot = (p: string) => readFileSync(resolve(__dirname, "../../..", "apps/spark-cli/packages/bootstrap/src", p), "utf8");
const shared = (p: string) => readFileSync(resolve(__dirname, "../../shared/src", p), "utf8");

// Spark item 26: git-status switch wiring, default ON.
describe("git context sharing toggle wiring", () => {
  it("Settings has the Switch row, default ON, with plain-words text", () => {
    expect(ui("settingsPageHelpers.tsx")).toContain("settings.gitContextSharing");
    expect(ui("SettingsPage.tsx")).toContain("sharedSettings?.gitContextSharingEnabled !== false");
    const en = ui("i18n/locales/en-US.ts");
    expect(en).toContain("Share git status with the model");
    expect(en).toMatch(/branch name, git user name, the names of changed files, and your last 5 commit messages/);
  });
  it("is synced to the runtime on every preference sync", () => {
    expect(ui("Root.tsx").match(/gitContextSharingEnabled: appSettings\.gitContextSharingEnabled !== false/g)?.length).toBe(2);
    expect(ui("hooks/useSettingService.ts")).toContain("gitContextSharingEnabled");
  });
  it("defaults are ON in shared schemas and the runtime", () => {
    expect(shared("app-runtime-preferences.ts")).toContain("gitContextSharingEnabled: z.boolean().default(true)");
    expect(shared("zcode-protocol/index.ts").match(/gitContextEnabled: z\.boolean\(\)\.default\(true\)/g)?.length).toBe(2);
    expect(boot("zcode-protocol/server.ts")).toContain("gitContextSharingEnabled: true");
    expect(boot("zcode-protocol/model-io-preferences.ts")).toContain("setGitContextSharingEnabled");
    expect(boot("app/create-app.ts")).toContain("setGitContextSharingEnabled(options.gitContextSharingEnabled ?? true)");
  });
});
