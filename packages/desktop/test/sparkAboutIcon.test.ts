import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const src = (p: string) => readFileSync(join(__dirname, "../src/main", p), "utf8");

// v67 (his word): the About dialog showed the vendor Z logo. It now shows the
// app's real icon (Spark), passed from the main process as a data URL.
describe("about window icon", () => {
  it("has no vendor Z SVG left", () => {
    const html = src("aboutWindow.ts");
    expect(html).not.toContain("viewBox=\"0 0 256 218\"");
    expect(html).not.toContain("M256 0.130127L102.401 217.732");
  });
  it("renders the app icon from a data URL, with a safe fallback", () => {
    const html = src("aboutWindow.ts");
    expect(html).toContain('src="${input.iconDataUrl}"');
    const main = src("about.ts");
    expect(main).toContain("readAboutIconDataUrl(iconPath)");
    expect(main).toContain("ABOUT_ICON_FALLBACK_DATA_URL");
  });
});
