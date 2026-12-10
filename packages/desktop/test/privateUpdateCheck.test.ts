import { describe, expect, it } from "vitest";
import {
  PRIVATE_UPDATE_CHECK_INTERVAL_MS,
  checkPrivateRelease,
  compareDeliveryIds,
  shouldRunPrivateUpdateCheck,
} from "../src/main/privateUpdateCheck";

// v142: private update check. Only his private GitHub repo, once a day at most, off switch, nothing downloaded here.
const REPO = "Chasin-Love/Spark";
const release = (tag: string) => ({
  tag_name: tag,
  html_url: `https://github.com/${REPO}/releases/tag/${tag}`,
  assets: [
    { name: `Spark-Setup-B7c-${tag}.exe`, size: 1234, url: `https://api.github.com/repos/${REPO}/releases/assets/1` },
    { name: `Spark-Setup-B7c-${tag}.sha256.txt`, size: 90, url: `https://api.github.com/repos/${REPO}/releases/assets/2` },
  ],
});
const okFetch = (body: unknown, calls: Array<{ url: string; auth: string | null }> = []) =>
  (async (url: string, init?: { headers?: Record<string, string> }) => {
    calls.push({ url, auth: init?.headers?.Authorization ?? null });
    return { ok: true, status: 200, json: async () => body };
  });

describe("delivery ids", () => {
  it("compares v-numbers as numbers", () => {
    expect(compareDeliveryIds("v142", "v141")).toBe(1);
    expect(compareDeliveryIds("v9", "v10")).toBe(-1);
    expect(compareDeliveryIds("v141", "v141")).toBe(0);
    expect(compareDeliveryIds("junk", "v141")).toBeNull();
  });
});

describe("when to check", () => {
  const now = 1_000_000_000_000;
  it("never when switched off", () => {
    expect(shouldRunPrivateUpdateCheck({ enabled: false, lastCheckMs: undefined, nowMs: now, hasToken: true })).toBe(false);
  });
  it("never without a token", () => {
    expect(shouldRunPrivateUpdateCheck({ enabled: true, lastCheckMs: undefined, nowMs: now, hasToken: false })).toBe(false);
  });
  it("first run and after 24 hours, not before", () => {
    expect(shouldRunPrivateUpdateCheck({ enabled: true, lastCheckMs: undefined, nowMs: now, hasToken: true })).toBe(true);
    expect(shouldRunPrivateUpdateCheck({ enabled: true, lastCheckMs: now - PRIVATE_UPDATE_CHECK_INTERVAL_MS + 1, nowMs: now, hasToken: true })).toBe(false);
    expect(shouldRunPrivateUpdateCheck({ enabled: true, lastCheckMs: now - PRIVATE_UPDATE_CHECK_INTERVAL_MS, nowMs: now, hasToken: true })).toBe(true);
  });
  it("a clock that went backwards does not block forever", () => {
    expect(shouldRunPrivateUpdateCheck({ enabled: true, lastCheckMs: now + 5 * PRIVATE_UPDATE_CHECK_INTERVAL_MS, nowMs: now, hasToken: true })).toBe(true);
  });
});

describe("the check itself", () => {
  it("asks only api.github.com for the latest release of his repo, with the token", async () => {
    const calls: Array<{ url: string; auth: string | null }> = [];
    const r = await checkPrivateRelease({ fetchImpl: okFetch(release("v142"), calls), repo: REPO, token: "tok", currentId: "v141" });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`https://api.github.com/repos/${REPO}/releases/latest`);
    expect(calls[0].auth).toBe("Bearer tok");
    expect(r.kind).toBe("available");
    if (r.kind === "available") {
      expect(r.latestId).toBe("v142");
      expect(r.installer?.name).toBe("Spark-Setup-B7c-v142.exe");
      expect(r.checksum?.name).toContain("sha256");
    }
  });
  it("says up to date when not newer", async () => {
    const r = await checkPrivateRelease({ fetchImpl: okFetch(release("v141")), repo: REPO, token: "t", currentId: "v141" });
    expect(r.kind).toBe("up-to-date");
  });
  it("refuses a repo name that is not owner/name (no other host or path)", async () => {
    const calls: Array<{ url: string; auth: string | null }> = [];
    const r = await checkPrivateRelease({ fetchImpl: okFetch(release("v142"), calls), repo: "../evil/x?y", token: "t", currentId: "v141" });
    expect(r.kind).toBe("error");
    expect(calls).toHaveLength(0);
  });
  it("reports a failed request as an error, never throws, never leaks the token", async () => {
    const bad = async () => ({ ok: false, status: 401, json: async () => ({}) });
    const r = await checkPrivateRelease({ fetchImpl: bad, repo: REPO, token: "SECRET-TOKEN", currentId: "v141" });
    expect(r.kind).toBe("error");
    expect(JSON.stringify(r)).not.toContain("SECRET-TOKEN");
    const boom = async () => { throw new Error("offline SECRET-TOKEN"); };
    const r2 = await checkPrivateRelease({ fetchImpl: boom as never, repo: REPO, token: "SECRET-TOKEN", currentId: "v141" });
    expect(r2.kind).toBe("error");
    expect(JSON.stringify(r2)).not.toContain("SECRET-TOKEN");
  });
  it("ignores a release whose tag is not a delivery id", async () => {
    const r = await checkPrivateRelease({ fetchImpl: okFetch(release("nightly")), repo: REPO, token: "t", currentId: "v141" });
    expect(r.kind).toBe("error");
  });
});
