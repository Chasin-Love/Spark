import { describe, expect, it } from "vitest";
// @ts-expect-error plain mjs build helper
import { copyFileRobust, copyFileRobustSync } from "../../../scripts/robust-copy.mjs";

const busy = () => Object.assign(new Error("busy"), { code: "EBUSY" });

describe("robust copy for locked Windows executables", () => {
  it("retries a locked copy and then succeeds", () => {
    let calls = 0;
    const slept: number[] = [];
    const r = copyFileRobustSync("a", "b", {
      delays: [1, 2, 3],
      sleep: (ms: number) => slept.push(ms),
      copy: () => {
        calls += 1;
        if (calls < 3) throw busy();
      },
    });
    expect(r).toEqual({ method: "copy", attempts: 3 });
    expect(slept).toEqual([1, 2]);
  });
  it("falls back when the lock never clears", () => {
    let fell = false;
    const r = copyFileRobustSync("a", "b", {
      delays: [1],
      sleep: () => {},
      copy: () => {
        throw busy();
      },
      fallback: () => {
        fell = true;
      },
    });
    expect(fell).toBe(true);
    expect(r.method).toBe("fallback");
  });
  it("does not hide a real error such as ENOENT", () => {
    expect(() =>
      copyFileRobustSync("a", "b", {
        delays: [1],
        sleep: () => {},
        copy: () => {
          throw Object.assign(new Error("nope"), { code: "ENOENT" });
        },
      }),
    ).toThrow("nope");
  });
  it("async version retries too", async () => {
    let calls = 0;
    const r = await copyFileRobust("a", "b", {
      delays: [1, 1],
      sleep: async () => {},
      copy: async () => {
        calls += 1;
        if (calls < 2) throw busy();
      },
    });
    expect(r.method).toBe("copy");
  });
});
