import { describe, expect, it } from "vitest";
import enUS from "../src/i18n/locales/en-US";

// Real-value test: the failed-download message must say where the download source comes from,
// not blame the user's network when Spark has no vendor server by default.
describe("preinstalled tools network error message", () => {
  const msg = enUS["preinstalledTools.error.network"] ?? "";
  it("names the download source setting", () => {
    expect(msg).toContain("SPARK_PREINSTALLED_TOOLS_CDN_BASE_URL");
  });
  it("is not just a network blame", () => {
    expect(msg).toMatch(/no download source|not set|does not use/i);
  });
});
