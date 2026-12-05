import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const src = (p: string) => readFileSync(join(__dirname, "../src", p), "utf8");

// v67: Chasin asked (via main) for a confirm step before the Chrome import
// starts. One click must no longer start the import silently.
describe("chrome import consent gate", () => {
  const section = src("settings/BrowserSettingsSection.tsx");
  const dialog = src("settings/WindowsChromeImportConsentDialog.tsx");

  it("has its copy in the English locale", () => {
    const en = src("i18n/locales/en-US.ts");
    for (const k of [
      '"settings.browser.import.confirmTitle"',
      '"settings.browser.import.confirmDescription"',
      '"settings.browser.import.consent"',
      '"settings.browser.import.confirmAction"',
    ]) {
      expect(en).toContain(k);
    }
    // The Windows admin-elevation wording stays for the App-Bound path.
    for (const k of [
      '"settings.browser.import.adminConfirmTitle"',
      '"settings.browser.import.adminConfirmDescription"',
      '"settings.browser.import.adminConsent"',
      '"settings.browser.import.adminConfirmAction"',
    ]) {
      expect(en).toContain(k);
    }
  });

  it("renders the consent dialog in the browser settings section", () => {
    expect(section).toContain("WindowsChromeImportConsentDialog");
    expect(section).toContain("importConsentOpen");
    expect(section).toContain("importConsentChecked");
  });

  it("the import button opens the consent dialog instead of importing directly", () => {
    // The button click handler must only open the dialog...
    expect(section).toContain("setImportConsentOpen(true);");
    const buttonBlock = section.slice(
      section.indexOf('operation="import"'),
      section.indexOf('operation="import"') + 600,
    );
    expect(buttonBlock).not.toContain("void handleImport()");
    // ...and handleImport runs only from the dialog's confirm callback.
    const confirmIdx = section.indexOf("onConfirm={() => {");
    expect(confirmIdx).toBeGreaterThan(-1);
    expect(section.slice(confirmIdx, confirmIdx + 300)).toContain("void handleImport();");
  });

  it("the dialog keeps confirm disabled until the consent box is ticked", () => {
    expect(dialog).toContain("disabled={!checked || importing}");
    expect(dialog).toContain("onCheckedChange(value === true)");
  });

  it("the dialog supports both the admin-elevation and plain copy variants", () => {
    expect(dialog).toContain("windowsAdminPath");
    expect(dialog).toContain('"settings.browser.import.adminConfirmTitle"');
    expect(dialog).toContain('"settings.browser.import.confirmTitle"');
    // The plain path is what the settings section uses (no elevated access there).
    expect(section).toContain("windowsAdminPath={false}");
  });
});
