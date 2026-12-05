import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { resolveSetupTimeLimitMs, withSetupTimeLimit } from "../src/remote/remoteSetupTimeLimit.js";

describe("optional remote setup time limit (off by default)", () => {
  it("off unless a whole number above 0 is set", () => {
    for (const v of [undefined, "", "0", "-5", "abc", "1.5", " "]) expect(resolveSetupTimeLimitMs({ SPARK_REMOTE_SETUP_TIME_LIMIT_MINUTES: v })).toBeNull();
    expect(resolveSetupTimeLimitMs({ SPARK_REMOTE_SETUP_TIME_LIMIT_MINUTES: "10" })).toBe(600_000);
  });
  it("off: the original signal is returned untouched", () => {
    const s = new AbortController().signal;
    expect(withSetupTimeLimit(s, {}).signal).toBe(s);
    expect(withSetupTimeLimit(undefined, {}).signal).toBeUndefined();
  });
  it("on: aborts with a plain message when time runs out, and clear() stops the timer", () => {
    vi.useFakeTimers();
    const on = withSetupTimeLimit(undefined, { SPARK_REMOTE_SETUP_TIME_LIMIT_MINUTES: "2" });
    vi.advanceTimersByTime(119_000);
    expect(on.signal?.aborted).toBe(false);
    vi.advanceTimersByTime(2_000);
    expect(on.signal?.aborted).toBe(true);
    expect(String((on.signal?.reason as Error).message)).toContain("2 minute");
    const done = withSetupTimeLimit(undefined, { SPARK_REMOTE_SETUP_TIME_LIMIT_MINUTES: "1" });
    done.clear();
    vi.advanceTimersByTime(120_000);
    expect(done.signal?.aborted).toBe(false);
    vi.useRealTimers();
  });
  it("a user cancel still passes through", () => {
    const parent = new AbortController();
    const on = withSetupTimeLimit(parent.signal, { SPARK_REMOTE_SETUP_TIME_LIMIT_MINUTES: "5" });
    parent.abort(new Error("cancelled"));
    expect(on.signal?.aborted).toBe(true);
    on.clear();
  });
  it("connectRemote uses it", () => {
    expect(readFileSync(join(import.meta.dirname, "../src/remote/connect.ts"), "utf8")).toContain("withSetupTimeLimit(options?.signal");
  });
});
