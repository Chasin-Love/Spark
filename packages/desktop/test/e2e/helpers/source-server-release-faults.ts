import { randomUUID } from "node:crypto";
import { rename, rm, writeFile } from "node:fs/promises";
import type { SourceServerReleaseArchive, SourceServerReleaseDescriptor } from "@spark/shared";
import { normalizeRemoteArch, normalizeRemotePlatform } from "@spark/server/remote/detectEnv.js";

export function selectSourceServerReleaseArchive(
  descriptor: SourceServerReleaseDescriptor,
  environment: { platform: string; arch: string },
): SourceServerReleaseArchive {
  // Root cause: the old case always corrupted the x64 package, so ARM64 targets still installed fine and were then misjudged as swallowing the error.
  // Use each remote's own architecture and descriptor file name; never infer them from the Desktop architecture or another target.
  const target = `${normalizeRemotePlatform(environment.platform)}-${normalizeRemoteArch(environment.arch)}`;
  const matches = descriptor.archives.filter((archive) => archive.target === target);
  if (matches.length !== 1) {
    throw new Error(
      `Expected exactly one Source Server archive for ${target}, received ${matches.length}`,
    );
  }
  return matches[0]!;
}

export async function withSourceServerReleaseFileFault<T>(
  path: string,
  replacement: string | Uint8Array | null,
  run: () => Promise<T>,
): Promise<T> {
  const backup = `${path}.${randomUUID()}.fault-backup`;
  // Root cause: the assertion throw used to skip file restoration; overwriting the staged hard link directly also corrupts the source package.
  // Keep the original inode, create a new fault file, and restore the original file on every exit path.
  await rename(path, backup);
  try {
    if (replacement !== null) await writeFile(path, replacement);
    return await run();
  } finally {
    await rm(path, { force: true });
    await rename(backup, path);
  }
}
