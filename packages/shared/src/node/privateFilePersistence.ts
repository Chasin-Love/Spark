import { createHash } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { acquireFileLock } from "./atomicFileLock.js";

const DEFAULT_LOCK_RETRY_DELAYS_MS = [25, 50, 100, 200, 400] as const;
const DEFAULT_LOCK_OWNERLESS_GRACE_MS = 100;
const DEFAULT_LOCK_MAX_WAIT_MS = 8_000;
const DEFAULT_RENAME_RETRY_DELAYS_MS = [50, 100, 200, 400, 800] as const;
const processFileLockTails = new Map<string, Promise<void>>();
const credentialOperationScope = new AsyncLocalStorage<ReadonlyMap<string, string>>();
export type CredentialFileGuard = <T>(operation: () => Promise<T>) => Promise<T>;

/** A cross-request flow such as login keeps the original generation, and must not claim a new generation when a late response is written. */
export async function captureCredentialFileGuard(filePath: string): Promise<CredentialFileGuard> {
  const generation =
    credentialOperationScope.getStore()?.get(filePath) ?? (await credentialGeneration(filePath));
  const scope = new Map(credentialOperationScope.getStore());
  scope.set(filePath, generation);
  return (operation) =>
    credentialOperationScope.run(scope, async () => {
      await assertCredentialGeneration(filePath, generation);
      const result = await operation();
      await assertCredentialGeneration(filePath, generation);
      return result;
    });
}

/** The current recovery generation; an empty string when the file does not exist. Both auto reset and corruption recovery advance it. */
export async function credentialGeneration(filePath: string): Promise<string> {
  try {
    return await readFile(`${filePath}.recovery-generation`, "utf8");
  } catch (error) {
    if (getErrorCode(error) === "ENOENT") return "";
    throw error;
  }
}

async function assertCredentialGeneration(filePath: string, expected: string): Promise<void> {
  if ((await credentialGeneration(filePath)) !== expected) {
    throw Object.assign(new Error("Credential store changed; retry with the current store"), {
      code: "SPARK_CREDENTIAL_STORE_CHANGED",
    });
  }
}

/**
 * A request that encrypts before writing to disk claims the recovery generation before encrypting, and withCredentialFileMutation inside it validates inside the lock up to the disk write.
 * When already inside a generation scope (such as captureCredentialFileGuard of the login flow), the outer generation is reused.
 *
 * Cause of the bug: the writer claimed the generation in the file mutation flow only after encrypting; when encryption (possibly finished in Main through the credential bridge) happened before the auto reset
 * and the disk write after the reset, the barrier claimed the new generation, and ciphertext from the old key overwrote the new login and returned success.
 * Basis of the fix: the generation is a new random value on each advance; if the generation inside the lock still equals the claimed value, no reset happened in between.
 */
export async function withCredentialGeneration<T>(
  filePath: string,
  operation: () => Promise<T>,
): Promise<T> {
  if (credentialOperationScope.getStore()?.has(filePath)) return operation();
  const scope = new Map(credentialOperationScope.getStore());
  scope.set(filePath, await credentialGeneration(filePath));
  return credentialOperationScope.run(scope, operation);
}

/** Recovery invalidates already received old reads and writes; the generation is separate from credentials, and an in-process counter cannot replace a cross-process check. */
export async function withCredentialFileRead<T>(
  filePath: string,
  read: () => Promise<T>,
): Promise<T> {
  // An ordinary read must not contend for the write lock: a slow write once made a normal login read wait 8 seconds and time out.
  // The before/after generation check rejects old results spanning a recovery; a corrupted original before the recovery replacement is still strictly parsed and rejected by the reader.
  const expected = credentialOperationScope.getStore()?.get(filePath);
  const current = await credentialGeneration(filePath);
  if (expected !== undefined) await assertCredentialGeneration(filePath, expected);
  const generation = expected ?? current;
  let result: T;
  try {
    result = await read();
  } catch (error) {
    await assertCredentialGeneration(filePath, generation);
    throw error;
  }
  await assertCredentialGeneration(filePath, generation);
  return result;
}

export async function withCredentialFileMutation<T>(
  filePath: string,
  mutate: () => Promise<T>,
): Promise<T> {
  const generation =
    credentialOperationScope.getStore()?.get(filePath) ?? (await credentialGeneration(filePath));
  return withFileLock(filePath, async () => {
    await assertCredentialGeneration(filePath, generation);
    return mutate();
  });
}

export interface SharedFileLockOptions {
  lockRetryDelaysMs?: readonly number[];
  lockOwnerlessGraceMs?: number;
  lockMaxWaitMs?: number;
}

function getErrorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return undefined;
  }
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

function isRetryableRenameError(error: unknown): boolean {
  const code = getErrorCode(error);
  return code === "EPERM" || code === "EBUSY" || code === "EACCES";
}

async function renameWithRetry(
  tempFile: string,
  filePath: string,
  retryDelaysMs: readonly number[],
): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rename(tempFile, filePath);
      return;
    } catch (error) {
      const delayMs = retryDelaysMs[attempt];
      if (delayMs === undefined || !isRetryableRenameError(error)) {
        throw error;
      }
      await sleep(delayMs);
    }
  }
}

export async function withFileLock<T>(
  filePath: string,
  operation: () => Promise<T>,
  options: SharedFileLockOptions = {},
): Promise<T> {
  // Dozens of callers in one process polling the directory lock at once cause a thundering herd, and later requests may still hit the 8-second timeout
  // even after a very short actual write. Do an in-process FIFO first, so each process lets only the head of the queue compete for the OS lock.
  const previousTail = processFileLockTails.get(filePath) ?? Promise.resolve();
  let releaseProcessQueue!: () => void;
  const currentTail = new Promise<void>((resolve) => {
    releaseProcessQueue = resolve;
  });
  processFileLockTails.set(filePath, currentTail);
  await previousTail;

  let releaseLock: (() => Promise<void>) | undefined;
  try {
    await mkdir(dirname(filePath), { recursive: true });
    releaseLock = await acquireFileLock(
      filePath,
      options.lockRetryDelaysMs ?? DEFAULT_LOCK_RETRY_DELAYS_MS,
      options.lockOwnerlessGraceMs ?? DEFAULT_LOCK_OWNERLESS_GRACE_MS,
      options.lockMaxWaitMs ?? DEFAULT_LOCK_MAX_WAIT_MS,
    );
    return await operation();
  } finally {
    try {
      await releaseLock?.();
    } finally {
      releaseProcessQueue();
      if (processFileLockTails.get(filePath) === currentTail) {
        processFileLockTails.delete(filePath);
      }
    }
  }
}

export async function atomicWritePrivateTextFile(
  filePath: string,
  content: string,
  renameRetryDelaysMs: readonly number[] = DEFAULT_RENAME_RETRY_DELAYS_MS,
): Promise<void> {
  const directory = dirname(filePath);
  const tempPath = join(
    directory,
    `.${basename(filePath)}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`,
  );
  await mkdir(directory, { recursive: true });
  try {
    await writeFile(tempPath, content, { encoding: "utf-8", mode: 0o600 });
    await renameWithRetry(tempPath, filePath, renameRetryDelaysMs);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

export async function backupCorruptFile(filePath: string): Promise<string> {
  const content = await readFile(filePath);
  const contentId = createHash("sha256").update(content).digest("hex").slice(0, 24);
  const backupPath = `${filePath}.corrupt-${contentId}.bak`;
  try {
    // The same corrupted credential is read repeatedly by Desktop, the CLI and retry loops. The backup name is determined by content and
    // created exclusively, so the failure path converges stably to one piece of evidence, while avoiding copyFile inheriting historical loose permissions.
    await writeFile(backupPath, content, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (getErrorCode(error) !== "EEXIST") throw error;
  }
  await chmod(backupPath, 0o600);
  return backupPath;
}
