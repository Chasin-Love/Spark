import { describe, expect, it } from "vitest";
import { SETTLE_CAP_MS, settleDecision } from "../src/main/welcomeSettle.js";

const base = { readyAt: 1000, lastChange: 1000, workspaceReadDone: false, lastKeyCall: 0 };

describe("welcome settle decision", () => {
  it("waits right after the ready flag", () => {
    expect(settleDecision({ ...base, now: 1500 }).done).toBe(false);
    expect(settleDecision({ ...base, now: 3000, lastChange: 2900 }).done).toBe(false);
  });
  it("waits while the workspace read is not done, even when the page is quiet", () => {
    expect(settleDecision({ ...base, now: 3000 }).done).toBe(false);
  });
  it("is done 0.9 s after the last key call when the page is quiet (v167 log shape: ready 43.70, read done 49.165, subscribe 51.09)", () => {
    const readyAt = 0;
    const r = settleDecision({ now: 3400, readyAt, lastChange: 2000, workspaceReadDone: true, lastKeyCall: 2390 });
    expect(r.done).toBe(true);
    expect(settleDecision({ now: 3200, readyAt, lastChange: 2000, workspaceReadDone: true, lastKeyCall: 2390 }).done).toBe(false);
  });
  it("is not done while the page still changes or the main process stalled", () => {
    expect(settleDecision({ now: 3100, readyAt: 0, lastChange: 2800, workspaceReadDone: true, lastKeyCall: 2000 }).done).toBe(false);
  });
  it("falls back after 4.5 s when no workspace read is ever seen", () => {
    expect(settleDecision({ ...base, now: 5400, lastChange: 1000 }).done).toBe(false);
    expect(settleDecision({ ...base, now: 5500, lastChange: 1000 }).done).toBe(true);
  });
  it("always goes on at the cap", () => {
    const r = settleDecision({ ...base, now: 1000 + SETTLE_CAP_MS, lastChange: 1000 + SETTLE_CAP_MS - 10 });
    expect(r.done).toBe(true);
    expect(r.outcome).toBe("cap reached");
  });
});
