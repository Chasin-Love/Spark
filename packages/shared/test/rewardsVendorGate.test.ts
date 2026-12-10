import { describe, expect, it } from "vitest";
import { INERT_ENDPOINT_ORIGIN } from "../src/forgeEndpoint.js";
import { resolveRewardsOrigin } from "../src/rewardsEmbedded.js";

describe("rewards origin vendor gate", () => {
  it("returns the inert address when the master switch is off", () => {
    expect(resolveRewardsOrigin({ env: "production" })).toBe(INERT_ENDPOINT_ORIGIN);
    expect(resolveRewardsOrigin({ env: "test", allowVendor: false })).toBe(INERT_ENDPOINT_ORIGIN);
  });
  it("returns the vendor host only when the switch is on", () => {
    expect(resolveRewardsOrigin({ env: "production", allowVendor: true })).toBe(
      "https://forge.z.ai",
    );
  });
  it("gates a trusted override that points at the vendor host", () => {
    expect(
      resolveRewardsOrigin({ env: "production", override: "https://forge.z.ai" }),
    ).toBe(INERT_ENDPOINT_ORIGIN);
  });
});
