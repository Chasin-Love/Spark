import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ui = join(import.meta.dirname, "..", "src");
const shared = join(import.meta.dirname, "..", "..", "shared", "src");
const read = (p: string) => readFileSync(join(ui, p), "utf8");

// v142: the "Check for updates" settings switch - default on, off switch honoured, registered for search.
describe("private update check settings row", () => {
  it("every locale has the description key", () => {
    for (const f of readdirSync(join(ui, "i18n", "locales")).filter((n) => n.endsWith(".ts"))) {
      expect(read(join("i18n", "locales", f)), f).toContain('"settings.privateUpdateCheckDescription":');
    }
  });
  it("the searchId is registered in the settings search index (the type check needs this)", () => {
    expect(read("settings-search/settingsSearchIndex.ts")).toContain('id: "settings.privateUpdateCheck"');
  });
  it("the settings page shows the row, default on with the off switch", () => {
    expect(read("settingsPageHelpers.tsx")).toContain("<PrivateUpdateCheckSetting />");
    const row = read("settings/PrivateUpdateCheckSetting.tsx");
    expect(row).toContain("privateUpdateCheckEnabled");
    expect(row).toContain("!== false");
    expect(row).toContain('searchId="settings.privateUpdateCheck"');
  });
  it("the settings schema defaults the check to on and keeps the daily timestamp", () => {
    const schema = readFileSync(join(shared, "validationAppSettings.ts"), "utf8");
    expect(schema).toContain("privateUpdateCheckEnabled: z.boolean().default(true)");
    expect(schema).toContain("privateUpdateLastCheckMs");
    const protocol = readFileSync(join(shared, "protocol.ts"), "utf8");
    expect(protocol).toContain("privateUpdateCheckEnabled?: boolean");
    expect(protocol).toContain("privateUpdateLastCheckMs?: number");
  });
});
