import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { isVendorEndpointsAllowed } from "../src/zcodeEndpoint.js";

const root = resolve(__dirname, "../..");
const read = (p: string) => readFileSync(resolve(root, p), "utf8");

describe("Spark 7az item 14: off-peak and highspeed surfaces hidden unless the vendor switch is on", () => {
  it("isVendorEndpointsAllowed is true only for SPARK_ALLOW_VENDOR_ENDPOINTS=1", () => {
    expect(isVendorEndpointsAllowed({})).toBe(false);
    expect(isVendorEndpointsAllowed(undefined)).toBe(false);
    expect(isVendorEndpointsAllowed({ SPARK_ALLOW_VENDOR_ENDPOINTS: "0" })).toBe(false);
    expect(isVendorEndpointsAllowed({ SPARK_ALLOW_VENDOR_ENDPOINTS: " 1 " })).toBe(true);
  });

  it("off-peak client config makes no request and reports disabled when the switch is off", () => {
    const src = read("services/src/coding-plan-subscription/bigmodelCodingPlanSubscriptionProvider.ts");
    const start = src.indexOf("async getOffPeakClientConfig");
    const body = src.slice(start, src.indexOf("async getDynamicWorkflowClientConfig", start));
    const gate = body.indexOf("isVendorEndpointsAllowed(process.env)");
    const request = body.indexOf("this.getClientConfigs()");
    expect(gate).toBeGreaterThan(-1);
    expect(request).toBeGreaterThan(gate);
    expect(body.slice(gate, request)).toContain("enabled: false");
  });

  it("highspeed draw is refused before any request when the switch is off (mock scenarios still allowed)", () => {
    const src = read("services/src/node.ts");
    const start = src.indexOf("resolveCodingPlanSupported: mockScenario");
    const block = src.slice(start, start + 500);
    expect(block).toContain("isVendorEndpointsAllowed(process.env)");
  });

  it("the UI entries stay keyed to the service config, so a disabled config renders nothing", () => {
    // v67: OffPeakNewTaskEntry.tsx was deleted in the authorized dead-code sweep; the
    // new-task off-peak entry is gone with it. Guard against silent return:
    expect(existsSync(resolve(root, "ui/src/v4/OffPeakNewTaskEntry.tsx"))).toBe(false);
    expect(read("ui/src/settings/AutomationsSection.tsx")).toMatch(
      /offPeakVisible =\s*VENDOR_UI_ENABLED &&\s*!currentWorkspaceIsRemote &&\s*\(offPeakGrayEnabled \|\| offPeakTasks\.length > 0\)/u,
    );
  });
});
