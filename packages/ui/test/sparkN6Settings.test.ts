import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ui = join(import.meta.dirname, "..", "src");
const read = (p: string) => readFileSync(join(ui, p), "utf8");

describe("N6 settings rows", () => {
  it("every locale has the four new keys", () => {
    for (const f of readdirSync(join(ui, "i18n", "locales")).filter((n) => n.endsWith(".ts"))) {
      const text = read(join("i18n", "locales", f));
      for (const key of ["settings.sidebarAutoHide", "settings.sidebarAutoHideDescription", "settings.buildLabel", "settings.buildLabelDescription"]) {
        expect(text, `${f} ${key}`).toContain(`"${key}":`);
      }
    }
  });
  it("auto-hide stays OFF unless the stored value is 1, and the switch uses the same key", () => {
    const panels = read("hooks/useAppPanels.ts");
    expect(panels).toContain('readSafeLocalStorage(SIDEBAR_AUTO_HIDE_STORAGE_KEY) !== "0"');
    expect(panels).toContain("SIDEBAR_AUTO_HIDE_REQUEST_EVENT");
    const row = read("settings/SidebarAutoHideSetting.tsx");
    expect(row).toContain("SIDEBAR_AUTO_HIDE_STORAGE_KEY");
    expect(row).toContain("SIDEBAR_AUTO_HIDE_REQUEST_EVENT");
  });
  it("the settings page shows both rows and the build label is N6", () => {
    const page = read("settingsPageHelpers.tsx");
    expect(page).toContain("<SidebarAutoHideSetting />");
    expect(page).toContain("<BuildLabelSetting />");
    expect(read("lib/sparkBuildLabel.ts")).toContain("Spark native build");
  });
  it("both searchIds are registered in the settings search index (the type check needs this)", () => {
    const idx = read("settings-search/settingsSearchIndex.ts");
    for (const key of ["settings.sidebarAutoHide", "settings.buildLabel"]) {
      expect(idx).toContain(`id: "${key}"`);
    }
  });
});
