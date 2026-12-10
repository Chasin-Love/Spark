import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Spark item 33: the packaged-build endpoint clamp in the auto-updater must not un-gate
// the vendor switch. resolveRuntimeSparkEndpointOrigin() applies SPARK_ALLOW_VENDOR_ENDPOINTS
// and returns the inert loopback origin when the switch is off; the clamp that follows exists
// to stop a generic backend override from hijacking update publication, but if it rewrites the
// inert origin back to the vendor origin, a packaged build phones zcode.z.ai for update
// manifests even with the vendor switch off. The inert origin must pass through unchanged.
describe("auto-updater packaged clamp preserves the vendor gate", () => {
  const src = readFileSync(
    resolve(__dirname, "../../desktop/src/main/autoUpdater.ts"),
    "utf8",
  );
  it("returns the inert origin before the packaged-build clamp", () => {
    const start = src.indexOf("resolveEndpointOrigin: async () => {");
    expect(start).toBeGreaterThan(0);
    const clamp = src.indexOf("return DEFAULT_SPARK_ENDPOINT_ORIGIN;", start);
    expect(clamp).toBeGreaterThan(start);
    const before = src.slice(start, clamp);
    expect(before).toContain("isInertEndpointOrigin(origin)");
    expect(before).toContain("return origin;");
  });
});
