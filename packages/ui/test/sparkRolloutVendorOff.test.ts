// Item 30: when the vendor gate is off, the client-config fetch must stay off silently:
// one attempt, no warning, no retry on every refresh. Real behaviour test of the rollout machinery.
import { describe, expect, it, vi } from "vitest";
import { createSingleFeatureRollout } from "../../desktop/src/main/singleFeatureRollout.js";

const VENDOR_OFF = "vendor endpoints are off; client config not fetched";
const make = (fetchConfig: () => Promise<unknown>, warn = vi.fn(), cacheTtlMs?: number) => ({
  warn,
  rollout: createSingleFeatureRollout({
    resolveConfig: (p: unknown) => (p as { enabled?: boolean } | null)?.enabled === undefined ? null : { enabled: (p as { enabled: boolean }).enabled },
    defaultValue: { enabled: false },
    logTag: "t",
    fetchConfig,
    logger: { warn, info: vi.fn() },
    ...(cacheTtlMs ? { cacheTtlMs } : {}),
  }),
});

describe("rollout with vendor endpoints off (item 30)", () => {
  it("tries once, stays silent, and keeps the default decision across many refreshes", async () => {
    const fetchConfig = vi.fn(async () => { throw new Error(VENDOR_OFF); });
    const { rollout, warn } = make(fetchConfig);
    for (let i = 0; i < 5; i++) await rollout.refresh();
    expect(fetchConfig).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
    expect(rollout.getSnapshot()).toEqual({ enabled: false });
  });

  it("still warns and retries for a real failure (not the vendor-off refusal)", async () => {
    const fetchConfig = vi.fn(async () => { throw new Error("socket hang up"); });
    const { rollout, warn } = make(fetchConfig);
    for (let i = 0; i < 3; i++) await rollout.refresh();
    expect(fetchConfig).toHaveBeenCalledTimes(3);
    expect(warn).toHaveBeenCalledTimes(3);
  });

  it("the refusal itself stays in place in the fetcher (gate still blocks)", async () => {
    const { readFileSync } = await import("node:fs");
    const s = readFileSync(new URL("../../desktop/src/main/desktopContextPromptRollout.ts", import.meta.url), "utf8");
    expect(s.indexOf("isInertEndpointOrigin(endpointOrigin)")).toBeGreaterThan(0);
    expect(s.indexOf("isInertEndpointOrigin(endpointOrigin)")).toBeLessThan(s.indexOf("net.request("));
  });
});
