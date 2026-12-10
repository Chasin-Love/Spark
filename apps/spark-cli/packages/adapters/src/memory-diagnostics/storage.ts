import { lstat, mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  CLI_MEMORY_FILE_PATTERN,
  CLI_MEMORY_MAX_FILES,
  CLI_MEMORY_MAX_FILE_BYTES,
  sanitizeCliMemoryDiagnostic,
  type CliMemoryDiagnostic,
} from "@spark/shared";
import { acquireFileLock, atomicWritePrivateTextFile } from "@spark/shared/node";

const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const LOCK_OWNERLESS_GRACE_MS = 100;
const LOCK_TRY_MS = 25;
const MAX_FILES_PER_INSTANCE = 2;
let writing = false;

export async function writeMemoryDiagnostic(
  directory: string,
  record: CliMemoryDiagnostic,
): Promise<void> {
  if (writing) return;
  writing = true;
  let release: (() => Promise<void>) | undefined;
  try {
    const safe = sanitizeCliMemoryDiagnostic(record);
    if (!safe || !safe.instanceId) return;
    const text = JSON.stringify(safe) + "\n";
    if (Buffer.byteLength(text) > CLI_MEMORY_MAX_FILE_BYTES) return;
    await mkdir(directory, { recursive: true, mode: 0o700 });
    // Reuses the liveness-owner criterion of the cross-process lock; contends only once and creates no in-process wait queue.
    release = await acquireFileLock(
      join(directory, "records"),
      [],
      LOCK_OWNERLESS_GRACE_MS,
      LOCK_TRY_MS,
    );
    const files: Array<{ path: string; name: string; mtime: number }> = [];
    for (const name of await readdir(directory)) {
      const path = join(directory, name);
      if (name.startsWith(".memory-") && name.endsWith(".tmp")) {
        await rm(path, { force: true });
      } else if (CLI_MEMORY_FILE_PATTERN.test(name)) {
        const info = await lstat(path);
        if (
          !info.isFile() ||
          info.nlink !== 1 ||
          info.size > CLI_MEMORY_MAX_FILE_BYTES ||
          Date.now() - info.mtimeMs > RETENTION_MS
        ) {
          await rm(path, { force: true });
        } else files.push({ path, name, mtime: info.mtimeMs });
      }
    }
    files.sort((a, b) => b.mtime - a.mtime);
    let ownFiles = 0;
    const retained: typeof files = [];
    for (const file of files) {
      if (
        file.name.endsWith("-" + safe.instanceId + ".jsonl") &&
        ++ownFiles >= MAX_FILES_PER_INSTANCE
      ) {
        await rm(file.path, { force: true });
      } else retained.push(file);
    }
    // First free up a complete file quota and then write; there can be only one temp file, and the next lock holder reclaims it after a crash.
    // First replace this instance's old record, so that a still-active CLI does not quickly squeeze out the last scene left by a crashed instance.
    for (const old of retained.slice(CLI_MEMORY_MAX_FILES - 1)) await rm(old.path, { force: true });
    const filename = "memory-" + Date.now() + "-" + safe.instanceId + ".jsonl";
    await atomicWritePrivateTextFile(join(directory, filename), text, []);
  } catch {
    /* When storage is unavailable drop this round, and it must neither block nor change the task result.*/
  } finally {
    try {
      await release?.();
    } catch {
      /* Next use recovers via the existing abandoned-lock recovery.*/
    }
    writing = false;
  }
}
