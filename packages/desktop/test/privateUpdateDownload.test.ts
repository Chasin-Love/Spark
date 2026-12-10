import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { downloadPrivateInstaller, parseSha256File } from "../src/main/privateUpdateDownload";

// v142: "Download now". Only after his click. Only from his private repo's release assets on
// api.github.com, sha256 checked against the release's checksum file before the file is kept.
const REPO = "Chasin-Love/Spark";
const enc = new TextEncoder();
const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const INSTALLER_URL = `https://api.github.com/repos/${REPO}/releases/assets/1`;
const CHECKSUM_URL = `https://api.github.com/repos/${REPO}/releases/assets/2`;

type Call = { url: string; auth: string | null; accept: string | null };
const bytesFetch = (bodies: Record<string, Uint8Array>, calls: Call[] = []) =>
  (async (url: string, init?: { headers?: Record<string, string> }) => {
    calls.push({ url, auth: init?.headers?.Authorization ?? null, accept: init?.headers?.Accept ?? null });
    const body = bodies[url];
    if (body === undefined) return { ok: false, status: 404, bytes: async () => new Uint8Array() };
    return { ok: true, status: 200, bytes: async () => body };
  });

const installerAsset = { name: "Spark-Setup-B7c-v142.exe", size: 5, url: INSTALLER_URL };
const checksumAsset = { name: "Spark-Setup-B7c-v142.sha256.txt", size: 90, url: CHECKSUM_URL };

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "spark-v142-dl-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("parseSha256File", () => {
  it("reads the hash from 'hash  filename', a bare hash, and mixed case", () => {
    const h = "A".repeat(64);
    expect(parseSha256File(`${h}  Spark-Setup-B7c-v142.exe\r\n`)).toBe(h.toLowerCase());
    expect(parseSha256File(h.toLowerCase())).toBe(h.toLowerCase());
    expect(parseSha256File(`junk\n${h}\nmore`)).toBe(h.toLowerCase());
  });
  it("rejects junk and short hex", () => {
    expect(parseSha256File("not a hash")).toBeNull();
    expect(parseSha256File("abcd1234")).toBeNull();
    expect(parseSha256File("")).toBeNull();
  });
});

describe("downloadPrivateInstaller", () => {
  it("downloads with the token, verifies sha256, then keeps the file", async () => {
    const payload = enc.encode("fake installer bytes");
    const sum = sha256(payload);
    const calls: Call[] = [];
    const target = join(dir, "Spark-Setup-B7c-v142.exe");
    const r = await downloadPrivateInstaller({
      fetchImpl: bytesFetch({ [INSTALLER_URL]: payload, [CHECKSUM_URL]: enc.encode(`${sum}  Spark-Setup-B7c-v142.exe`) }, calls),
      token: "tok",
      installer: installerAsset,
      checksum: checksumAsset,
      targetPath: target,
    });
    expect(r).toEqual({ kind: "downloaded", filePath: target, sha256: sum });
    expect(new Uint8Array(await readFile(target))).toEqual(payload);
    expect(calls.map((c) => c.url).sort()).toEqual([CHECKSUM_URL, INSTALLER_URL].sort());
    for (const c of calls) {
      expect(c.auth).toBe("Bearer tok");
      expect(c.accept).toBe("application/octet-stream");
    }
  });

  it("refuses an asset url that is not on api.github.com before any request", async () => {
    const calls: Call[] = [];
    const target = join(dir, "x.exe");
    const r = await downloadPrivateInstaller({
      fetchImpl: bytesFetch({}, calls),
      token: "t",
      installer: { ...installerAsset, url: "https://evil.example/Spark-Setup.exe" },
      checksum: checksumAsset,
      targetPath: target,
    });
    expect(r.kind).toBe("error");
    expect(calls).toHaveLength(0);
    const r2 = await downloadPrivateInstaller({
      fetchImpl: bytesFetch({}, calls),
      token: "t",
      installer: installerAsset,
      checksum: { ...checksumAsset, url: "https://evil.example/sum.txt" },
      targetPath: target,
    });
    expect(r2.kind).toBe("error");
    expect(calls).toHaveLength(0);
  });

  it("will not download when the release has no checksum asset", async () => {
    const calls: Call[] = [];
    const r = await downloadPrivateInstaller({
      fetchImpl: bytesFetch({}, calls),
      token: "t",
      installer: installerAsset,
      checksum: undefined,
      targetPath: join(dir, "x.exe"),
    });
    expect(r.kind).toBe("error");
    expect(calls).toHaveLength(0);
  });

  it("throws away a download whose sha256 does not match", async () => {
    const payload = enc.encode("tampered bytes");
    const calls: Call[] = [];
    const target = join(dir, "Spark-Setup-B7c-v142.exe");
    const r = await downloadPrivateInstaller({
      fetchImpl: bytesFetch({ [INSTALLER_URL]: payload, [CHECKSUM_URL]: enc.encode(`${"0".repeat(64)}  x`) }),
      token: "t",
      installer: installerAsset,
      checksum: checksumAsset,
      targetPath: target,
    });
    expect(r.kind).toBe("error");
    if (r.kind === "error") expect(r.reason).toContain("mismatch");
    await expect(stat(target)).rejects.toThrow();
    await expect(stat(`${target}.part`)).rejects.toThrow();
  });

  it("reports a failed request as an error, never throws, never leaks the token", async () => {
    const notFound = async () => ({ ok: false, status: 404, bytes: async () => new Uint8Array() });
    const r = await downloadPrivateInstaller({
      fetchImpl: notFound,
      token: "SECRET-TOKEN",
      installer: installerAsset,
      checksum: checksumAsset,
      targetPath: join(dir, "x.exe"),
    });
    expect(r.kind).toBe("error");
    expect(JSON.stringify(r)).not.toContain("SECRET-TOKEN");
    const boom = async () => {
      throw new Error("offline SECRET-TOKEN");
    };
    const r2 = await downloadPrivateInstaller({
      fetchImpl: boom as never,
      token: "SECRET-TOKEN",
      installer: installerAsset,
      checksum: checksumAsset,
      targetPath: join(dir, "x.exe"),
    });
    expect(r2.kind).toBe("error");
    expect(JSON.stringify(r2)).not.toContain("SECRET-TOKEN");
  });

  it("rejects a checksum file with no sha256 in it", async () => {
    const calls: Call[] = [];
    const target = join(dir, "x.exe");
    const r = await downloadPrivateInstaller({
      fetchImpl: bytesFetch({ [CHECKSUM_URL]: enc.encode("no hash here"), [INSTALLER_URL]: enc.encode("x") }, calls),
      token: "t",
      installer: installerAsset,
      checksum: checksumAsset,
      targetPath: target,
    });
    expect(r.kind).toBe("error");
    expect(calls.map((c) => c.url)).toEqual([CHECKSUM_URL]);
    await expect(stat(target)).rejects.toThrow();
  });
});
