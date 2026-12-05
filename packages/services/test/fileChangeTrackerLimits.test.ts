import { describe, expect, it } from "vitest";
import {
  SessionFileChangeTracker,
  isSecretEnvPath,
  shouldTrackFileContent,
} from "../src/session/fileChangeTracker.js";

describe("47d change tracker keeps no secret files and no huge files", () => {
  it("spots .env style names", () => {
    for (const p of [".env", "/a/b/.env.local", "C:\\x\\.ENV.production"]) expect(isSecretEnvPath(p)).toBe(true);
    for (const p of ["/a/env.ts", "/a/.envrc.md", "/a/my.env"]) expect(isSecretEnvPath(p)).toBe(false);
  });
  it("applies the size cap with an override", () => {
    expect(shouldTrackFileContent("/a.txt", null, "x".repeat(10), {})).toBe(true);
    expect(shouldTrackFileContent("/a.txt", null, "x".repeat(3 * 1024 * 1024), {})).toBe(false);
    expect(shouldTrackFileContent("/a.txt", "y".repeat(50), "x", { SPARK_CHANGE_TRACKER_MAX_BYTES: "10" })).toBe(false);
  });
  it("the tracker skips a .env write and keeps a normal one", () => {
    const t = new SessionFileChangeTracker();
    t.newTurn();
    t.record("/w/.env", null, "KEY=secret");
    t.record("/w/a.txt", null, "hello");
    expect(t.getChangesForTurn(0).map((c) => c.path)).toEqual(["/w/a.txt"]);
  });
});
