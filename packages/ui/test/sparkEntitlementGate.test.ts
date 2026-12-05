import { describe, expect, it } from "vitest";
import { resolveAccountProviderInspectionAccess } from "../src/lib/accountProviderAccess.js";
import { buildStartPlanEntitlementOptions } from "../src/lib/startPlanEntitlementOptions.js";

// TEST DATA: hand-made provider views, not real app data.
const access = (mode: string, entitled: boolean) => ({ type: "zhipu-account", accountType: "zai", mode, entitled });
const view = (providerId: string, a: unknown, accountState?: unknown) =>
  ({ revision: 1, providers: [{ providerId, effectiveConfig: { access: a }, ...(accountState ? { accountState } : {}) }] }) as never;
const ID = "p";

describe("plan entitlement queries stay off when no vendor login exists (TEST DATA views)", () => {
  it("no account state and not entitled: no query", () => {
    expect(resolveAccountProviderInspectionAccess(view(ID, access("individual-coding-plan", false)), ID)).toBeNull();
    expect(resolveAccountProviderInspectionAccess(view(ID, access("start-plan", false)), ID)).toBeNull();
  });
  it("logged-out reasons (not-authenticated, not-connected): no query, even for start-plan", () => {
    for (const reason of ["not-authenticated", "not-connected"]) {
      for (const mode of ["start-plan", "individual-coding-plan", "team-coding-plan"]) {
        const v = view(ID, access(mode, false), { availability: "unavailable", unavailableReason: reason });
        expect(resolveAccountProviderInspectionAccess(v, ID), `${mode}/${reason}`).toBeNull();
      }
    }
  });
  it("unknown provider id: no query", () => {
    expect(resolveAccountProviderInspectionAccess(view(ID, access("start-plan", true)), "other")).toBeNull();
    expect(buildStartPlanEntitlementOptions(view(ID, access("start-plan", false)), ID).enabled).toBe(false);
  });
  it("a real linked account still queries (control, proves the gate is not just always-off)", () => {
    const v = view(ID, access("individual-coding-plan", true), { availability: "available" });
    expect(resolveAccountProviderInspectionAccess(v, ID)).not.toBeNull();
  });
});
