import { describe, expect, it, vi } from "vitest";
import { restoreSessionsWith } from "../src/forge-protocol/session-data/restore.js";
import { v4SessionRestoreParamsSchema } from "@spark/shared/forge-protocol-v4";

// Spark item 23. Invented ids are TEST DATA.
describe("restoreSessionsWith", () => {
  it("reports restored and notFound ids separately", async () => {
    const store = { restoreSoftDeletedSessions: vi.fn(async () => ["a"] as never) };
    expect(await restoreSessionsWith(store, ["a", "b"])).toEqual({ restored: ["a"], notFound: ["b"] });
    expect(store.restoreSoftDeletedSessions).toHaveBeenCalledWith(["a", "b"]);
  });
  it("fails loudly when the store cannot restore (old CLI)", async () => {
    await expect(restoreSessionsWith({}, ["a"])).rejects.toThrow("Session restore is unavailable");
  });
  it("params must be a non-empty bounded list of ids with no extra keys", () => {
    expect(v4SessionRestoreParamsSchema.safeParse({ sessionIds: ["a"] }).success).toBe(true);
    expect(v4SessionRestoreParamsSchema.safeParse({ sessionIds: [] }).success).toBe(false);
    expect(v4SessionRestoreParamsSchema.safeParse({ sessionIds: ["a"], x: 1 }).success).toBe(false);
    expect(v4SessionRestoreParamsSchema.safeParse({ sessionIds: Array(201).fill("a") }).success).toBe(false);
  });
});
