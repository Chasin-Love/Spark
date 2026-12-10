import { describe, expect, it } from "vitest";
import { shouldPlayDemo, waitForVisibleHost } from "../src/main/privateUpdateDemoGate.js";

function clock() {
  let t = 0;
  return {
    now: () => t,
    sleep: async (ms: number) => {
      t += ms;
    },
    at: () => t,
  };
}

describe("waitForVisibleHost", () => {
  it("waits until the window appears, then settles", async () => {
    const c = clock();
    const host = await waitForVisibleHost(
      { findHost: () => (c.at() >= 12_000 ? "win" : undefined), sleep: c.sleep, now: c.now },
      { settleMs: 3000 },
    );
    expect(host).toBe("win");
    expect(c.at()).toBeGreaterThanOrEqual(15_000);
  });
  it("returns immediately plus settle when the window is already there", async () => {
    const c = clock();
    const host = await waitForVisibleHost({ findHost: () => "win", sleep: c.sleep, now: c.now }, { settleMs: 3000 });
    expect(host).toBe("win");
    expect(c.at()).toBe(3000);
  });
  it("gives up with undefined after the timeout", async () => {
    const c = clock();
    const host = await waitForVisibleHost({ findHost: () => undefined, sleep: c.sleep, now: c.now }, { timeoutMs: 5000 });
    expect(host).toBeUndefined();
    expect(c.at()).toBeGreaterThanOrEqual(5000);
  });
  it("uses the first host if the window vanishes during settle", async () => {
    const c = clock();
    let calls = 0;
    const host = await waitForVisibleHost(
      { findHost: () => (calls++ === 0 ? "win" : undefined), sleep: c.sleep, now: c.now },
      { settleMs: 100 },
    );
    expect(host).toBe("win");
  });
});

describe("shouldPlayDemo", () => {
  it("plays for env 1", () => expect(shouldPlayDemo({ env: "1", flagFileExists: false })).toEqual({ play: true, reason: "env" }));
  it("plays for the flag file", () =>
    expect(shouldPlayDemo({ env: undefined, flagFileExists: true })).toEqual({ play: true, reason: "flag-file" }));
  it("does not play otherwise", () => {
    expect(shouldPlayDemo({ env: "0", flagFileExists: false }).play).toBe(false);
    expect(shouldPlayDemo({ env: undefined, flagFileExists: false }).play).toBe(false);
  });
});
