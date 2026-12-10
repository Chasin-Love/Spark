import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const read = (p: string) => readFileSync(join(__dirname, "../..", p), "utf8");

describe("crash capture is local only unless telemetry is opted in", () => {
  it("passes the remote flag from the opt-in endpoint, not a fixed true", () => {
    const s = read("desktop/src/main/appCrashCaptureBootstrap.ts");
    expect(s).toContain('SPARK_ARMS_RUM_ENDPOINT !== ""');
    expect(s).not.toMatch(/initializeCrashCapture\(logger, true\)/);
  });
  it("the local crash reporter never uploads", () => {
    const s = read("desktop/src/main/desktopCrashCapture.ts");
    expect(s).toContain("uploadToServer: false");
  });
  it("telemetry endpoints are empty unless SPARK_TELEMETRY_ENABLED=1", () => {
    const s = read("shared/src/env.ts");
    expect(s).toContain('SPARK_TELEMETRY_ENABLED === "1"');
    expect(s).toMatch(/TELEMETRY_OPT_IN && typeof __SPARK_ARMS_RUM_ENDPOINT__/);
  });
});
