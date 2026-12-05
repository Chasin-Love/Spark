import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createLinuxDeepLinkDesktopEntry } from "../../desktop/src/main/desktopLinuxDeepLinkRegistration.js";

// English desktop main-process strings must say Spark, not ZCode.
describe("desktop main-process names say Spark", () => {
  it("linux desktop entry falls back to Spark (real function call)", () => {
    const entry = createLinuxDeepLinkDesktopEntry({ executablePath: "/usr/bin/spark" });
    expect(entry).toContain("Name=Spark");
    expect(entry).not.toContain("Name=ZCode");
  });
  it("no English ZCode error strings remain in the touched desktop files (source wiring check, weaker)", () => {
    const files = [
      "packages/desktop/src/main/desktopCuaPermissionIpc.ts",
      "packages/desktop/src/host/index.ts",
      "packages/desktop/src/host/sourceServerConnectionManager.ts",
      "packages/desktop/src/main/desktopSparkDataSizeTelemetry.ts",
      "packages/desktop/src/main/zcodeDataSizeScanner.ts",
      "packages/desktop/src/main/zcodeDataSizeTelemetryState.ts",
      "packages/desktop/src/main/zcodeDataSizeWorkerClient.ts",
    ];
    for (const f of files) {
      const src = readFileSync(f, "utf-8");
      expect(src, f).not.toMatch(/ZCode quit during CUA|return to ZCode within|ZCode task service|ZCode Desktop \$\{currentVersion\}|ZCode data size/);
    }
  });
});
