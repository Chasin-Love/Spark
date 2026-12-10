/**
 * v142 (Spark): "Download now" for the private update check. Runs only after his click.
 *
 * Rules (the owner's, 6:18 PM Dec 6 2026):
 * - downloads only the release assets the check returned, and only from api.github.com;
 * - the installer is kept only when its sha256 matches the release's checksum file;
 * - a mismatch or a failed write leaves no file behind (the .part file is removed);
 * - the token never appears in a result or a log line.
 */

import { createHash } from "node:crypto";
import { rename, rm, writeFile } from "node:fs/promises";

import type { PrivateReleaseAsset } from "./privateUpdateCheck.js";

const API_ORIGIN = "https://api.github.com";
const HEX64 = /^[0-9a-f]{64}$/u;

export type PrivateDownloadResult =
  | { kind: "downloaded"; filePath: string; sha256: string }
  | { kind: "error"; reason: string };

export type PrivateUpdateFetchBytesLike = (
  url: string,
  init?: { headers?: Record<string, string> },
) => Promise<{
  ok: boolean;
  status: number;
  bytes: () => Promise<Uint8Array>;
  /** Optional: the body as chunks, so the caller can report real progress. Falls back to bytes(). */
  chunks?: () => AsyncIterable<Uint8Array>;
}>;

/** First 64-hex token in the file, lowercase, or null. Accepts "hash  name" and bare hash. */
export function parseSha256File(text: string): string | null {
  for (const token of text.split(/\s+/u)) {
    const lower = token.toLowerCase();
    if (HEX64.test(lower)) return lower;
  }
  return null;
}

export async function downloadPrivateInstaller(input: {
  fetchImpl: PrivateUpdateFetchBytesLike;
  token: string;
  installer: PrivateReleaseAsset;
  checksum: PrivateReleaseAsset | undefined;
  targetPath: string;
  /** Real bytes received so far. Called per chunk, never with the token. */
  onProgress?: ((receivedBytes: number, totalBytes: number) => void) | undefined;
}): Promise<PrivateDownloadResult> {
  if (!input.token) return { kind: "error", reason: "no update token" };
  if (!input.checksum) return { kind: "error", reason: "release has no checksum file" };
  if (
    !input.installer.url.startsWith(`${API_ORIGIN}/`) ||
    !input.checksum.url.startsWith(`${API_ORIGIN}/`)
  ) {
    return { kind: "error", reason: "asset is not on the update server" };
  }
  const headers = { Authorization: `Bearer ${input.token}`, Accept: "application/octet-stream" };
  const partPath = `${input.targetPath}.part`;
  try {
    const sumResp = await input.fetchImpl(input.checksum.url, { headers });
    if (!sumResp.ok) return { kind: "error", reason: `checksum download answered ${sumResp.status}` };
    const expected = parseSha256File(new TextDecoder().decode(await sumResp.bytes()));
    if (!expected) return { kind: "error", reason: "checksum file has no sha256" };
    const instResp = await input.fetchImpl(input.installer.url, { headers });
    if (!instResp.ok) return { kind: "error", reason: `installer download answered ${instResp.status}` };
    const hash = createHash("sha256");
    let payload: Uint8Array;
    if (instResp.chunks && input.onProgress) {
      const parts: Uint8Array[] = [];
      let received = 0;
      for await (const chunk of instResp.chunks()) {
        hash.update(chunk);
        parts.push(chunk);
        received += chunk.byteLength;
        input.onProgress(received, input.installer.size);
      }
      payload = Buffer.concat(parts);
    } else {
      payload = await instResp.bytes();
      hash.update(payload);
      input.onProgress?.(payload.byteLength, input.installer.size || payload.byteLength);
    }
    const actual = hash.digest("hex");
    if (actual !== expected) return { kind: "error", reason: "checksum mismatch, download discarded" };
    await writeFile(partPath, payload);
    await rename(partPath, input.targetPath);
    return { kind: "downloaded", filePath: input.targetPath, sha256: actual };
  } catch {
    // The error text can carry request details; keep only a fixed reason, remove any partial file.
    await rm(partPath, { force: true }).catch(() => {});
    return { kind: "error", reason: "download failed (offline or blocked)" };
  }
}
