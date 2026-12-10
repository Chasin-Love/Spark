import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { INERT_ENDPOINT_ORIGIN, gateVendorOrigin } from "../src/forgeEndpoint.js";

const reader = readFileSync(
  join(__dirname, "../../services/src/model-provider/legacySparkConfigProviderReader.ts"),
  "utf8",
);

// v69: the old-config BigModel base URL (production fallback or stored value) must not reach the
// vendor host unless the master switch is on.
describe("legacy config reader vendor gate", () => {
  it("passes the BigModel base URL through the vendor gate", () => {
    expect(reader).toContain("gateVendorOrigin,");
    expect(reader).toContain("function gateVendorBaseUrl(");
    expect(reader).toContain(
      "gateVendorBaseUrl(normalizeBigModelCodingPlanAnthropicBaseUrlUngated(baseUrl, env), env)",
    );
  });

  it("the gate swaps the vendor origin for the inert loopback unless the switch is 1", () => {
    expect(gateVendorOrigin("https://open.bigmodel.cn", {})).toBe(INERT_ENDPOINT_ORIGIN);
    expect(gateVendorOrigin("https://open.bigmodel.cn", { SPARK_ALLOW_VENDOR_ENDPOINTS: "0" })).toBe(
      INERT_ENDPOINT_ORIGIN,
    );
    expect(
      gateVendorOrigin("https://open.bigmodel.cn", { SPARK_ALLOW_VENDOR_ENDPOINTS: "1" }),
    ).toBe("https://open.bigmodel.cn");
    expect(gateVendorOrigin("https://my.own.server", {})).toBe("https://my.own.server");
  });
});
