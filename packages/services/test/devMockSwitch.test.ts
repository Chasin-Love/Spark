import { describe, expect, it } from "vitest";
import { isOffPeakMockRequested } from "../src/session/devMockSwitch.js";
import { isOffPeakMockEnabled } from "../src/session/offPeakMockGateway.js";

describe("47e off-peak mock gateway needs two switches", () => {
  it("one variable alone does nothing", () => {
    expect(isOffPeakMockRequested({ SPARK_OFFPEAK_MOCK: "1" })).toBe(false);
    expect(isOffPeakMockRequested({ SPARK_ALLOW_DEV_MOCKS: "1" })).toBe(false);
    expect(isOffPeakMockEnabled({ SPARK_OFFPEAK_MOCK: "1" })).toBe(false);
  });
  it("both together turn it on", () => {
    const env = { SPARK_OFFPEAK_MOCK: "1", SPARK_ALLOW_DEV_MOCKS: "1" };
    expect(isOffPeakMockRequested(env)).toBe(true);
    expect(isOffPeakMockEnabled(env)).toBe(true);
  });
});

import { describe as d47k, expect as e47k, it as i47k } from "vitest";
import { readFileSync } from "node:fs";
d47k("47k workflow offer is local when the vendor switch is off", () => {
  i47k("provider short-circuits before any request", () => {
    const src = readFileSync(new URL("../src/coding-plan-subscription/bigmodelCodingPlanSubscriptionProvider.ts", import.meta.url), "utf8");
    const i = src.indexOf("async getDynamicWorkflowClientConfig");
    const body = src.slice(i, i + 2500);
    e47k(body.indexOf("SPARK_ALLOW_VENDOR_ENDPOINTS")).toBeGreaterThan(0);
    e47k(body.indexOf("SPARK_ALLOW_VENDOR_ENDPOINTS")).toBeLessThan(body.indexOf("getClientConfigs"));
  });
});
