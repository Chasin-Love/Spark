import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createLinuxDeepLinkDesktopEntry } from "../../desktop/src/main/desktopLinuxDeepLinkRegistration.js";

// English desktop main-process strings must say Spark, not Forge.
describe("desktop main-process names say Spark", () => {
  it("linux desktop entry falls back to Spark (real function call)", () => {
    const entry = createLinuxDeepLinkDesktopEntry({ executablePath: "/usr/bin/spark" });
    expect(entry).toContain("Name=Spark");
    expect(entry).not.toContain("Name=Forge");
  });
  it("no English Forge error strings remain in the touched desktop files (source wiring check, weaker)", () => {
    const files = [
      "packages/desktop/src/main/desktopCuaPermissionIpc.ts",
      "packages/desktop/src/host/index.ts",
      "packages/desktop/src/host/sourceServerConnectionManager.ts",
      "packages/desktop/src/main/desktopSparkDataSizeTelemetry.ts",
      "packages/desktop/src/main/forgeDataSizeScanner.ts",
      "packages/desktop/src/main/forgeDataSizeTelemetryState.ts",
      "packages/desktop/src/main/forgeDataSizeWorkerClient.ts",
    ];
    for (const f of files) {
      const src = readFileSync(f, "utf-8");
      expect(src, f).not.toMatch(/Forge quit during CUA|return to Forge within|Forge task service|Forge Desktop \$\{currentVersion\}|Forge data size/);
    }
  });
});
