import { describe, expect, it } from "vitest";
import { hasChatStartPlanBalance } from "../src/chat-input-toolbar/StartPlanContextBalance.js";
import { buildStartPlanEntitlementOptions } from "../src/lib/startPlanEntitlementOptions.js";

// TEST DATA: hand-made provider views and configs, not real app data.
const startPlanView = (accountState?: unknown) =>
  ({
    revision: 1,
    providers: [
      {
        providerId: "p",
        effectiveConfig: { access: { type: "zhipu-account", accountType: "zai", mode: "start-plan", entitled: false } },
        ...(accountState ? { accountState } : {}),
      },
    ],
  }) as never;

describe("vendor Start Plan quota panel stays dormant without a vendor login (TEST DATA)", () => {
  it("with no vendor login the entitlement query is off, so the composer passes no onAccess", () => {
    const opts = buildStartPlanEntitlementOptions(
      startPlanView({ availability: "unavailable", unavailableReason: "not-authenticated" }),
      "p",
    );
    expect(opts.enabled).toBe(false);
  });
  it("settled state with no snapshot and no refresh hook: panel does not mount", () => {
    expect(hasChatStartPlanBalance({ loading: false, snapshot: null })).toBe(false);
    expect(hasChatStartPlanBalance(undefined)).toBe(false);
  });
  it("a snapshot with only empty quota rows: panel does not mount", () => {
    const snapshot = { quota: { limits: [{ type: "x", number: 0, remaining: 0, usageDetails: [] }] } } as never;
    expect(hasChatStartPlanBalance({ loading: false, snapshot })).toBe(false);
  });
  it("control: the panel still mounts when a real refresh hook, a loading flag or real quota exists", () => {
    expect(hasChatStartPlanBalance({ loading: false, snapshot: null, onAccess: () => undefined })).toBe(true);
    expect(hasChatStartPlanBalance({ loading: true, snapshot: null })).toBe(true);
    const snapshot = { quota: { limits: [{ type: "x", number: 10, remaining: 5, usageDetails: [] }] } } as never;
    expect(hasChatStartPlanBalance({ loading: false, snapshot })).toBe(true);
  });
});
