import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const src = (p: string) => readFileSync(join(__dirname, "../src", p), "utf8");

// v68 (his ask): local profile - name + photo at the sidebar bottom, no account.
describe("local profile spot", () => {
  it("is local only: one localStorage key, no network, no account", () => {
    const lib = src("lib/localProfile.ts");
    expect(lib).toContain('"spark.localProfile"');
    expect(lib).not.toContain("fetch(");
    expect(lib).not.toContain("XMLHttpRequest");
    expect(lib).not.toContain("WebSocket");
  });

  it("is edited in Settings > General as the first card", () => {
    const helpers = src("settingsPageHelpers.tsx");
    expect(helpers).toContain("<ProfileSettingsCard />");
    const card = src("settings/ProfileSettingsCard.tsx");
    expect(card).toContain("writeLocalProfile");
    expect(card).toContain("downscaleProfilePhoto");
    expect(card).toContain('accept="image/*"');
  });

  it("shows name and photo at the sidebar bottom when signed out", () => {
    const footer = src("WorkspaceSidebarFooter.tsx");
    expect(footer).toContain("useLocalProfile");
    expect(footer).toContain("localProfile.photoDataUrl");
    expect(footer).toContain("localProfile?.name");
    // A signed-in account still wins over the local profile.
    expect(footer).toContain("if (user) {");
  });

  it("has its copy in the English locale", () => {
    const en = src("i18n/locales/en-US.ts");
    for (const k of [
      '"settings.profile.title"',
      '"settings.profile.description"',
      '"settings.profile.namePlaceholder"',
      '"settings.profile.choosePhoto"',
      '"settings.profile.removePhoto"',
      '"settings.profile.photoUpdated"',
      '"settings.profile.photoFailed"',
    ]) {
      expect(en).toContain(k);
    }
  });
});
