import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { appSettingsPatchSchema, appSettingsSchema } from "../src/validationAppSettings.js";

const uiRoot = resolve(import.meta.dirname, "../../ui/src");
describe("vendor engine setting", () => {
  it("is off by default and the patch accepts true/false", () => {
    expect((appSettingsSchema.parse({}) as { vendorEngineEnabled: boolean }).vendorEngineEnabled).toBe(false);
    expect(appSettingsPatchSchema.parse({ vendorEngineEnabled: true }).vendorEngineEnabled).toBe(true);
  });
  it("Settings row exists, warns when on, never disables itself because of the warning", () => {
    const p = resolve(uiRoot, "settings/VendorEngineSetting.tsx");
    expect(existsSync(p)).toBe(true);
    const src = readFileSync(p, "utf8");
    expect(src).toContain("settings.vendorEngineWarning");
    expect(src).toContain("vendorEngineEnabled");
    expect(src).not.toMatch(/disabled=\{[^}]*enabled/);
  });
  it("all 5 locales carry the 4 strings", () => {
    for (const l of ["en-US", "zh-CN", "ja-JP", "ko-KR", "ru-RU"]) {
      const s = readFileSync(resolve(uiRoot, `i18n/locales/${l}.ts`), "utf8");
      for (const k of ["settings.vendorEngine", "settings.vendorEngineDescription", "settings.vendorEngineWarning", "settings.vendorEngineSaveError"])
        expect(s).toContain(`"${k}"`);
    }
  });
});
