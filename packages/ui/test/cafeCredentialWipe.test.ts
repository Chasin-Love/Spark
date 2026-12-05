import { describe, expect, it } from "vitest";
import {
  CAFE_BASELINE_KEY,
  keysToWipe,
  recordCafeBaseline,
  wipeCafeCredentials,
  type CafeCredentialPort,
} from "../src/cafe/cafeCredentialWipe.js";

function fakePort(initial: Record<string, string>, opts: { failDelete?: boolean; noList?: boolean } = {}) {
  const store = { ...initial };
  const port: CafeCredentialPort = {
    load: async (k) => store[k] ?? null,
    save: async (k, v) => {
      store[k] = v;
    },
    delete: async (k) => {
      delete store[k];
    },
    ...(opts.noList
      ? {}
      : {
          listKeyNames: async () => Object.keys(store),
          deleteKeys: async (keys: string[]) => {
            if (opts.failDelete) throw new Error("disk");
            let n = 0;
            for (const k of keys) if (k in store) (delete store[k], (n += 1));
            return n;
          },
        }),
  };
  return { port, store };
}

describe("cafe credential wipe", () => {
  it("picks only keys that are not in the baseline", () => {
    expect(keysToWipe(["a", "b"], ["a", "b", "c", CAFE_BASELINE_KEY])).toEqual(["c"]);
    expect(keysToWipe([], [])).toEqual([]);
  });

  it("removes SSH password, API key and login token made during cafe mode, keeps the old ones", async () => {
    const { port, store } = fakePort({ "oauth:old:access_token": "x", "remote-workspace:old:password": "y" });
    expect(await recordCafeBaseline(port)).toBe(true);
    store["remote-workspace:new:password"] = "p";
    store["provider:new:api-key"] = "k";
    store["oauth:vendor:access_token"] = "t";
    const result = await wipeCafeCredentials(port);
    expect(result).toEqual({ status: "wiped", removed: 3, failed: 0 });
    expect(Object.keys(store).sort()).toEqual(["oauth:old:access_token", "remote-workspace:old:password"]);
  });

  it("keeps a pre-existing key even if it changed (known limit)", async () => {
    const { port, store } = fakePort({ a: "1" });
    await recordCafeBaseline(port);
    store["a"] = "changed";
    expect(await wipeCafeCredentials(port)).toEqual({ status: "wiped", removed: 0, failed: 0 });
    expect(store["a"]).toBe("changed");
  });

  it("without a baseline it removes nothing", async () => {
    const { port, store } = fakePort({ a: "1", b: "2" });
    expect(await wipeCafeCredentials(port)).toEqual({ status: "no-baseline" });
    expect(Object.keys(store).sort()).toEqual(["a", "b"]);
  });

  it("a broken baseline removes nothing", async () => {
    const { port, store } = fakePort({ a: "1", [CAFE_BASELINE_KEY]: "{oops" });
    expect(await wipeCafeCredentials(port)).toEqual({ status: "no-baseline" });
    expect(store["a"]).toBe("1");
  });

  it("reports failures and keeps the baseline so it can be retried", async () => {
    const { port, store } = fakePort({ a: "1" }, { failDelete: true });
    await recordCafeBaseline(port);
    store["new"] = "n";
    expect(await wipeCafeCredentials(port)).toEqual({ status: "wiped", removed: 0, failed: 1 });
    expect(store[CAFE_BASELINE_KEY]).toBeDefined();
    expect(store["new"]).toBe("n");
  });

  it("is unsupported when the device cannot list keys", async () => {
    const { port } = fakePort({ a: "1" }, { noList: true });
    expect(await recordCafeBaseline(port)).toBe(false);
    expect(await wipeCafeCredentials(port)).toEqual({ status: "unsupported" });
  });
});
