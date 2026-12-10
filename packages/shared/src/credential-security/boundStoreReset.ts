import { randomUUID } from "node:crypto";
import { lstat, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { atomicWritePrivateTextFile, withFileLock } from "../node/privateFilePersistence.js";
import type {
  CredentialKeyFailureDiagnostic,
  CredentialKeyFailureStage,
  CredentialStoreResetEvent,
} from "./contract.js";
import {
  CREDENTIAL_SOURCE_FILE,
  ENV_CIPHERTEXT_PREFIX,
  OS_CIPHERTEXT_PREFIX,
  isOsSourcePinned,
  readOptionalBytes,
  recordValues,
} from "./credentialFileState.js";

/**
 * The failure stages that trigger an auto reset: the key definitely cannot be obtained (system store read failure, missing or malformed entry, private file
 * missing or invalid). load does not trigger: a packaging regression would hit all upgrade users of the same version at once, and a reinstall recovers;
 * lock is transient; config is corrected by the user; file/source are file IO problems, and even clearing could not write.
 */
export const RESET_STAGES: ReadonlySet<CredentialKeyFailureStage> = new Set([
  "read",
  "missing",
  "invalid",
  "managed",
]);

export interface BoundStoreResetOptions<T> {
  /** The normalized credential file path. */
  filePath: string;
  /** The in-process key cache; after a successful reset that path is deleted, and the next getKey re-resolves the source. */
  cache: Map<string, Promise<T>>;
  /** The failed load that triggered this reset. */
  failed: Promise<T>;
  diagnostic: CredentialKeyFailureDiagnostic;
  /** Whether the private credential-secret is currently readable and valid (for the managed re-check). */
  isManagedSecretValid(): Promise<boolean>;
}

/**
 * Desktop auto-resets a credential directory with a bound source (spec: bound directory: auto reset).
 *
 * Cause of the bug: in a directory bound to os, after the system store refuses authorization, or the entry is lost or malformed, the old ciphertext can only be decrypted with the original key;
 * the same applies when the private file of a directory bound to env is lost or corrupted. The failure is cached until the process exits, and logging in again cannot
 * save, so the user cannot log in until they delete the credentials by hand. The fix: after a backup, clear the credential store and release the source binding, so the next
 * getKey re-resolves the source (if the system store is available, the system key is rebuilt, otherwise it falls back to the private file).
 *
 * The lock order is the same as other writes (credential file lock -> keyring lock). It handles only the failure that triggered this reset; the re-check under the lock
 * gives up if the condition is no longer met, so the same failure across multiple processes or requests clears only once. No retry: on failure the failure cache is kept,
 * and it is tried again on the next start. It does not throw: the result is uniformly returned as an event.
 */
export async function resetBoundCredentialStore<T>(
  options: BoundStoreResetOptions<T>,
): Promise<CredentialStoreResetEvent> {
  const { filePath, cache, failed, diagnostic } = options;
  const skipped = { status: "skipped", diagnostic } as const;
  try {
    return await withFileLock(filePath, () =>
      withFileLock(`${filePath}.keyring`, async (): Promise<CredentialStoreResetEvent> => {
        if (cache.get(filePath) !== failed) return skipped;
        const dir = dirname(filePath);
        const secretPath = join(dir, "credential-secret");
        const raw = await readOptionalBytes(filePath);
        const text = raw?.toString("utf8") ?? "";
        let clear: boolean;
        let moveSecret = false;
        if (diagnostic.stage === "managed") {
          // When the private file has already been repaired (readable and valid again), it is left alone.
          if (await options.isManagedSecretValid()) return skipped;
          // The bad file must be moved away, otherwise the next getKey would still find it first, forming a "clear -> fail -> clear again" loop.
          moveSecret = (await lstat(secretPath).catch(() => null)) !== null;
          // When there is only one bad private file and no env ciphertext depends on it, only the file is moved away, and the store is not cleared.
          clear = text.includes(ENV_CIPHERTEXT_PREFIX);
          if (!clear && !moveSecret) return skipped;
        } else {
          if (!(await isOsSourcePinned(filePath)) && !text.includes(OS_CIPHERTEXT_PREFIX))
            return skipped;
          // When the file is corrupted it is also cleared: leaving the original containing os ciphertext would make the next getKey choose the system store again.
          clear = raw !== null;
        }
        let backupPath: string | undefined;
        let clearedEntries = 0;
        if (clear && raw) {
          // The backup is kept permanently: it is still encrypted with the old key, so when the keychain recovers later the data can still be restored.
          backupPath = `${filePath}.key-unavailable-${randomUUID()}.bak`;
          await writeFile(backupPath, raw, { flag: "wx", mode: 0o600 });
          if (!(await readFile(backupPath)).equals(raw))
            throw new Error("Credential backup verification failed");
        }
        // First advance the recovery generation, invalidating cross-process old reads/writes and old key caches, then write the empty store and release the binding.
        // Cause of the bug: it used to advance only when clearing. When the credential file does not exist and only the binding is released, the generation does not change, and the
        // old system key cached by other processes would still be used as the current key after os is pinned again.
        await atomicWritePrivateTextFile(`${filePath}.recovery-generation`, randomUUID());
        if (clear && raw) {
          await atomicWritePrivateTextFile(filePath, "{}\n");
          clearedEntries = recordValues(raw).length;
        }
        await rm(join(dir, CREDENTIAL_SOURCE_FILE), { force: true });
        let movedSecretPath: string | undefined;
        if (moveSecret) {
          movedSecretPath = `${secretPath}.invalid-${randomUUID()}.bak`;
          await rename(secretPath, movedSecretPath);
        }
        cache.delete(filePath);
        return { status: "reset", diagnostic, clearedEntries, backupPath, movedSecretPath };
      }),
    );
  } catch (error) {
    const errorCode = (error as { code?: unknown } | undefined)?.code;
    return {
      status: "failed",
      diagnostic,
      ...(typeof errorCode === "string" && /^[A-Z][A-Z0-9_]*$/.test(errorCode)
        ? { errorCode }
        : {}),
    };
  }
}
