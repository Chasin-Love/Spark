import {
  createSystemCredentialCipher,
  migrateCredentialRecord,
  writeCredentialRecordLocked,
} from "@spark/shared/credential-security";
import { readFile, writeFile } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import {
  atomicWritePrivateTextFile,
  backupCorruptFile,
  withFileLock,
  withCredentialFileRead,
  withCredentialFileMutation,
  withCredentialGeneration,
  captureCredentialFileGuard,
  type CredentialFileGuard,
} from "@spark/shared/node";
import {
  credentialKeySchema,
  credentialRecordSchema,
  credentialValueSchema,
  isCredentialDecryptError,
} from "@spark/shared";
import type { ICredentialService } from "./credential.js";
import { type CredentialCipherProvider } from "./providers/credentialCipherProvider.js";
import { createServiceLogger } from "../logger/serviceLogger.js";
import { getCredentialsFilePath } from "../paths.js";

const logger = createServiceLogger("credentialService");

// LEGACY COMPAT: credentials written before the key rename may still live under the old
// `forgejwttoken` name. Reads fall back to the legacy name; writing or deleting the new name
// also removes the legacy entry, so the old name is never written again.
const LEGACY_CREDENTIAL_KEY_ALIASES: Readonly<Record<string, string>> = {
  sparkjwttoken: "forgejwttoken",
};

function resolveWithLegacyAlias(creds: Record<string, string>, key: string): string | undefined {
  const value = creds[key];
  if (value !== undefined) return value;
  const legacyKey = LEGACY_CREDENTIAL_KEY_ALIASES[key];
  return legacyKey === undefined ? undefined : creds[legacyKey];
}

function deleteWithLegacyAlias(creds: Record<string, string>, key: string): void {
  const legacyKey = LEGACY_CREDENTIAL_KEY_ALIASES[key];
  if (legacyKey !== undefined) delete creds[legacyKey];
  delete creds[key];
}

function getCredentialsFile() {
  return getCredentialsFilePath();
}

function getErrorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return undefined;
  }
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

async function readAll(
  credentialsFile = getCredentialsFile(),
  locked = false,
): Promise<Record<string, string>> {
  if (locked) return readAllUnchecked(credentialsFile);
  return withCredentialFileRead(credentialsFile, () => readAllUnchecked(credentialsFile));
}

function parseRecord(raw: Buffer): Record<string, string> {
  return credentialRecordSchema.parse(
    JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)),
  );
}

function isCorruptRecord(raw: Buffer): boolean {
  try {
    parseRecord(raw);
    return false;
  } catch {
    return true;
  }
}

function fingerprint(raw: Buffer): string {
  return createHash("sha256").update(raw).digest("hex");
}

async function readAllUnchecked(credentialsFile: string): Promise<Record<string, string>> {
  let raw: Buffer;
  try {
    raw = await readFile(credentialsFile);
  } catch (error) {
    if (getErrorCode(error) === "ENOENT") {
      return {};
    }
    throw new Error(`Unable to read Spark credentials: ${credentialsFile}`, { cause: error });
  }

  try {
    return parseRecord(raw);
  } catch (error) {
    // Treating corrupted JSON/schema as an empty store and then continuing to save would wipe out other OAuth and login credentials.
    // Keep the evidence of the corrupted file and pass the error upward; automatic overwrite is forbidden.
    const backupPath = await backupCorruptFile(credentialsFile).catch(() => undefined);
    // Service-layer logs must go uniformly through the leveled logger, ensuring production corrupted-credential warnings
    // enter the same disk/collection policy, while not recording credential content.
    logger.warn(undefined, "read failed; refusing to overwrite corrupt credential store", {
      backupPath,
      credentialsFile,
    });
    throw new Error(`Spark credentials are corrupt: ${credentialsFile}`, { cause: error });
  }
}

async function writeAll(credentialsFile: string, data: Record<string, string>): Promise<void> {
  // The credential path used to be bound to homedir() at module load,
  // so in Windows tests even after switching HOME it kept writing to the real user directory, breaking isolation.
  // Shares the write entry with the CLI: newly produced os ciphertext requires the source to stay fixed as os (preventing mixed writes from a stale key cache after an automatic reset).
  await writeCredentialRecordLocked(credentialsFile, data);
}

interface CredentialServiceDependencies {
  cipherProvider?: CredentialCipherProvider;
  /** Host-private persistence success notification; does not enter the Renderer/RPC credential interface. */
  onDidMutate?: (event: {
    operation: "save" | "delete" | "batch" | "recover";
    keys: readonly string[];
  }) => void;
}

/** Host-private cache recovery capability, not entering the Renderer's ICredentialService contract. */
export interface LocalCredentialService extends ICredentialService {
  listKeyNames(): Promise<string[]>;
  deleteKeys(keys: string[]): Promise<number>;
  captureRecoveryGuard(): Promise<CredentialFileGuard>;
  deleteUnreadable(
    keys: readonly string[],
    options?: {
      expected?: Readonly<Record<string, string | null>>;
      removeKeys?: readonly string[];
      replacements?: Readonly<Record<string, string>>;
    },
  ): Promise<boolean>;
  loadMany(keys: readonly string[]): Promise<Record<string, string | null>>;
  updateMany(
    changes: Readonly<Record<string, string | null>>,
    options?: {
      expected?: Readonly<Record<string, string | null>>;
      assertCurrent?: () => void;
    },
  ): Promise<boolean>;
  recoverUnreadable(key: string, assertCurrent: () => void): Promise<string | null>;
  save(key: string, value: string, assertCurrent?: () => void): Promise<void>;
  delete(key: string, assertCurrent?: () => void): Promise<void>;
  /** "Write only if absent" inside the file lock, returning the value finally stored; when multiple Host processes generate the same credential concurrently it converges on whoever wrote first. */
  saveIfAbsent(key: string, value: string): Promise<string>;
  /** Compare then delete inside the file lock, deleting only a value still equal to expected, so a new value just written by another process is not deleted by mistake. */
  deleteIfEquals(key: string, expected: string): Promise<void>;
}

export function createCredentialService(
  dependencies: CredentialServiceDependencies = {},
): LocalCredentialService {
  // Persistence is already committed when this optional invalidation notification runs.
  // A synchronous observer failure must not turn a durable write into a reported failure.
  function notifyMutation(event: Parameters<NonNullable<CredentialServiceDependencies["onDidMutate"]>>[0]): void {
    try {
      dependencies.onDidMutate?.(event);
    } catch {
      // Do not log arbitrary observer errors: they can contain credential material.
      logger.warn(undefined, "credential mutation notification failed", { operation: event.operation });
    }
  }
  const ciphers = new Map<string, CredentialCipherProvider>();
  function cipherForFile(file: string): CredentialCipherProvider {
    if (dependencies.cipherProvider) return dependencies.cipherProvider;
    let cipher = ciphers.get(file);
    if (!cipher) {
      cipher = createSystemCredentialCipher({ filePath: file });
      ciphers.set(file, cipher);
    }
    return cipher;
  }
  /** The caller must already be inside withCredentialFileMutation; migration writes and recovery share the same generation barrier. */
  async function readCurrentLocked(file: string) {
    const current = await readAll(file, true);
    const migrated = await migrateCredentialRecord(current, cipherForFile(file));
    if (migrated) await writeAll(file, migrated);
    return migrated ?? current;
  }
  async function readCurrent(file: string) {
    // An ordinary read does not take the write lock (a slow write once made login reads time out waiting for the lock), and old results are rejected by the recovery-generation check before and after the read.
    // Only when it still contains old-format values does it enter the mutation lock to migrate once.
    const current = await readAll(file);
    const cipher = cipherForFile(file);
    if (!Object.values(current).some((value) => cipher.needsMigration?.(value))) return current;
    return withCredentialFileMutation(file, () => readCurrentLocked(file));
  }

  return {
    captureRecoveryGuard: () => captureCredentialFileGuard(getCredentialsFile()),
    async inspectStore() {
      const file = getCredentialsFile();
      return withCredentialFileRead(file, async () => {
        let raw: Buffer;
        try {
          raw = await readFile(file);
        } catch (error) {
          if (getErrorCode(error) === "ENOENT") return { status: "healthy" as const };
          throw error;
        }
        return isCorruptRecord(raw)
          ? { status: "corrupt" as const, fingerprint: fingerprint(raw) }
          : { status: "healthy" as const };
      });
    },
    async recoverStore(expected) {
      if (!/^[a-f0-9]{64}$/.test(expected))
        throw new Error("Invalid credential recovery fingerprint");
      const file = getCredentialsFile();
      const result = await withFileLock(file, async () => {
        let raw: Buffer;
        try {
          raw = await readFile(file);
        } catch (error) {
          if (getErrorCode(error) === "ENOENT") return { status: "changed" as const };
          throw error;
        }
        // An old confirmation must not clear a store repaired by another window, nor restore another corrupted content that has since been replaced.
        if (fingerprint(raw) !== expected || !isCorruptRecord(raw))
          return { status: "changed" as const };
        let backupPath = await backupCorruptFile(file);
        if (!(await readFile(backupPath)).equals(raw)) {
          // An old backup may be incomplete due to an interruption; it must not overwrite evidence, nor leave a recovery after explicit confirmation permanently stuck.
          backupPath = `${file}.corrupt-${fingerprint(raw).slice(0, 24)}.${randomUUID()}.bak`;
          await writeFile(backupPath, raw, { flag: "wx", mode: 0o600 });
          if (!(await readFile(backupPath)).equals(raw))
            throw new Error("Credential backup verification failed");
        }
        // Persist the generation first, so old cross-process reads and writes are invalidated. If a later replacement fails the original is still there, and the user can confirm again.
        await atomicWritePrivateTextFile(`${file}.recovery-generation`, randomUUID());
        await atomicWritePrivateTextFile(file, "{}\n");
        logger.info(undefined, "corrupt credential store recovered after confirmation", {
          backupPath,
        });
        return { status: "recovered" as const, backupPath };
      });
      if (result.status === "recovered") {
        notifyMutation({ operation: "recover", keys: [] });
      }
      return result;
    },
    async deleteUnreadable(keys, options) {
      const credentialsFile = getCredentialsFile();
      // Bug cause: the Host goes through the credential bridge and is encrypted by Main before entering the file mutation flow to claim the generation. When encryption happens before the automatic reset
      // and the disk write after the reset, the generation the barrier claims is already the new one, so old-key ciphertext overwrote the new login and returned success, and a cold start could not decrypt.
      // Fix: claim the generation before encryption, protected by the in-lock generation barrier until the disk write; a reset in between is rejected, and the caller retries.
      // The generation scope covers only encryption and the in-lock disk write; the change notification is outside the scope, so tasks started by listeners do not inherit this generation.
      const mutatedKeys = await withCredentialGeneration(credentialsFile, async () => {
        const cipherProvider = cipherForFile(credentialsFile);
        const validatedKeys = keys.map((key) => credentialKeySchema.parse(key));
        const removeKeys = (options?.removeKeys ?? keys).map((key) =>
          credentialKeySchema.parse(key),
        );
        const replacementEntries = await Promise.all(
          Object.entries(options?.replacements ?? {}).map(
            async ([key, value]) =>
              [
                credentialKeySchema.parse(key),
                await cipherProvider.encrypt(credentialValueSchema.parse(value)),
              ] as const,
          ),
        );
        const deleted = await withCredentialFileMutation(credentialsFile, async () => {
          const creds = await readCurrentLocked(credentialsFile);
          for (const [key, expected] of Object.entries(options?.expected ?? {})) {
            const value = creds[credentialKeySchema.parse(key)];
            try {
              if ((value === undefined ? null : await cipherProvider.decrypt(value)) !== expected)
                return false;
            } catch (error) {
              if (!isCredentialDecryptError(error)) throw error;
              return false;
            }
          }
          const unreadable = (
            await Promise.all(
              validatedKeys.map(async (key) => {
                if (creds[key] === undefined) return false;
                try {
                  await cipherProvider.decrypt(creds[key]);
                  return false;
                } catch (error) {
                  if (!isCredentialDecryptError(error)) throw error;
                  return true;
                }
              }),
            )
          ).some(Boolean);
          // After an old read fails, another process may already have repaired it; only if it is still corrupted inside the lock is a whole-group cleanup allowed.
          if (!unreadable) return false;
          for (const key of removeKeys) delete creds[key];
          for (const [key, value] of replacementEntries) creds[key] = value;
          await writeAll(credentialsFile, creds);
          return true;
        });
        return deleted ? [...removeKeys, ...replacementEntries.map(([key]) => key)] : null;
      });
      if (mutatedKeys) notifyMutation({ operation: "batch", keys: mutatedKeys });
      return mutatedKeys !== null;
    },
    async loadMany(keys) {
      const credentialsFile = getCredentialsFile();
      const cipherProvider = cipherForFile(credentialsFile);
      const validatedKeys = keys.map((key) => credentialKeySchema.parse(key));
      const creds = await readCurrent(credentialsFile);
      return Object.fromEntries(
        await Promise.all(
          validatedKeys.map(async (key) => {
            const rawValue = resolveWithLegacyAlias(creds, key);
            return [key, rawValue === undefined ? null : await cipherProvider.decrypt(rawValue)];
          }),
        ),
      );
    },

    async updateMany(changes, options) {
      const credentialsFile = getCredentialsFile();
      // Claim the generation before encryption, and the notification is outside the scope, for the reason see deleteUnreadable.
      const mutatedKeys = await withCredentialGeneration(credentialsFile, async () => {
        const cipherProvider = cipherForFile(credentialsFile);
        const entries = await Promise.all(
          Object.entries(changes).map(
            async ([key, value]) =>
              [
                credentialKeySchema.parse(key),
                value === null
                  ? null
                  : await cipherProvider.encrypt(credentialValueSchema.parse(value)),
              ] as const,
          ),
        );
        const expected = Object.entries(options?.expected ?? {}).map(
          ([key, value]) =>
            [
              credentialKeySchema.parse(key),
              value === null ? null : credentialValueSchema.parse(value),
            ] as const,
        );
        const committed = await withCredentialFileMutation(credentialsFile, async () => {
          const creds = await readCurrentLocked(credentialsFile);
          // The comparison and whole-group replacement share the cross-process lock; an old network result cannot overwrite a new login already completed by another process.
          for (const [key, value] of expected) {
            const rawCurrent = resolveWithLegacyAlias(creds, key);
            const current =
              rawCurrent === undefined ? null : await cipherProvider.decrypt(rawCurrent);
            if (current !== value) return false;
          }
          options?.assertCurrent?.();
          for (const [key, value] of entries) {
            if (value === null) deleteWithLegacyAlias(creds, key);
            else {
              creds[key] = value;
              const legacyKey = LEGACY_CREDENTIAL_KEY_ALIASES[key];
              if (legacyKey !== undefined) delete creds[legacyKey];
            }
          }
          await writeAll(credentialsFile, creds);
          return true;
        });
        return committed ? entries.map(([key]) => key) : null;
      });
      if (mutatedKeys && mutatedKeys.length > 0)
        notifyMutation({ operation: "batch", keys: mutatedKeys });
      return mutatedKeys !== null;
    },

    async recoverUnreadable(key, assertCurrent) {
      const credentialsFile = getCredentialsFile();
      const cipherProvider = cipherForFile(credentialsFile);
      const validatedKey = credentialKeySchema.parse(key);
      let deleted = false;
      const value = await withCredentialFileMutation(credentialsFile, async () => {
        assertCurrent();
        const creds = await readCurrentLocked(credentialsFile);
        assertCurrent();
        const rawValue = creds[validatedKey];
        if (rawValue === undefined) return null;
        try {
          return await cipherProvider.decrypt(rawValue);
        } catch (error) {
          if (!isCredentialDecryptError(error)) throw error;
        }
        // Cache recheck and deletion must share the cross-process lock; separate load/delete would delete by mistake a record already repaired by another window.
        // Here only derived caches explicitly marked by the caller are handled, and a valid OAuth login must not be cleaned because a cache is corrupted.
        assertCurrent();
        delete creds[validatedKey];
        await writeAll(credentialsFile, creds);
        deleted = true;
        return null;
      });
      if (deleted) notifyMutation({ operation: "delete", keys: [validatedKey] });
      return value;
    },

    async load(key: string): Promise<string | null> {
      const credentialsFile = getCredentialsFile();
      const cipherProvider = cipherForFile(credentialsFile);
      const validatedKey = credentialKeySchema.parse(key);
      const creds = await readCurrent(credentialsFile);
      const rawValue = resolveWithLegacyAlias(creds, validatedKey);
      if (rawValue === undefined) {
        return null;
      }

      return await cipherProvider.decrypt(rawValue);
    },

    async save(key: string, value: string, assertCurrent?: () => void): Promise<void> {
      const credentialsFile = getCredentialsFile();
      const validatedKey = credentialKeySchema.parse(key);
      // Claim the generation before encryption, and the notification is outside the scope, for the reason see deleteUnreadable.
      await withCredentialGeneration(credentialsFile, async () => {
        const cipherProvider = cipherForFile(credentialsFile);
        const validatedValue = credentialValueSchema.parse(value);
        const encryptedValue = await cipherProvider.encrypt(validatedValue);
        // The desktop host and the CLI adapter are separate processes, and in-process queuing cannot stop a whole-file
        // read-modify-write from losing updates; the shared directory lock must cover the whole process of read, mutation and atomic replace.
        await withCredentialFileMutation(credentialsFile, async () => {
          const creds = await readCurrentLocked(credentialsFile);
          // A request may become invalid while waiting for the file lock, so it cannot rely only on the generation check the caller did before entering IO.
          assertCurrent?.();
          creds[validatedKey] = encryptedValue;
          // LEGACY COMPAT: writing the new name retires the pre-rename copy.
          const legacyKey = LEGACY_CREDENTIAL_KEY_ALIASES[validatedKey];
          if (legacyKey !== undefined) delete creds[legacyKey];
          await writeAll(credentialsFile, creds);
        });
      });
      notifyMutation({ operation: "save", keys: [validatedKey] });
    },

    /** Names only, never values. Used by Cafe mode to tell which credentials were added during it. */
    async listKeyNames(): Promise<string[]> {
      return Object.keys(await readCurrent(getCredentialsFile()));
    },

    /** Delete several keys under one file lock. Returns how many existed and were removed. */
    async deleteKeys(keys: string[]): Promise<number> {
      const credentialsFile = getCredentialsFile();
      const validatedKeys = keys.map((key) => credentialKeySchema.parse(key));
      if (validatedKeys.length === 0) return 0;
      let removed = 0;
      await withCredentialFileMutation(credentialsFile, async () => {
        const creds = await readCurrentLocked(credentialsFile);
        for (const key of validatedKeys) {
          if (key in creds) {
            delete creds[key];
            removed += 1;
          }
        }
        if (removed > 0) await writeAll(credentialsFile, creds);
      });
      if (removed > 0) notifyMutation({ operation: "batch", keys: validatedKeys });
      return removed;
    },

    async delete(key: string, assertCurrent?: () => void): Promise<void> {
      const credentialsFile = getCredentialsFile();
      const validatedKey = credentialKeySchema.parse(key);
      await withCredentialFileMutation(credentialsFile, async () => {
        const creds = await readCurrentLocked(credentialsFile);
        assertCurrent?.();
        deleteWithLegacyAlias(creds, validatedKey);
        await writeAll(credentialsFile, creds);
      });
      notifyMutation({ operation: "delete", keys: [validatedKey] });
    },

    async saveIfAbsent(key: string, value: string): Promise<string> {
      const validatedKey = credentialKeySchema.parse(key);
      const validatedValue = credentialValueSchema.parse(value);
      const credentialsFile = getCredentialsFile();
      const cipherProvider = cipherForFile(credentialsFile);
      // Upstream conditional writes must also go through the current async cipher and migration path; an old synchronous call would write a Promise as ciphertext.
      // Conditional operations also need to fix the generation before queuing, otherwise an empty store after recovery would be refilled by an old request.
      let saved = false;
      const current = await withCredentialFileMutation(credentialsFile, async () => {
        const creds = await readCurrentLocked(credentialsFile);
        const existing = resolveWithLegacyAlias(creds, validatedKey);
        if (existing !== undefined) {
          return await cipherProvider.decrypt(existing);
        }
        creds[validatedKey] = await cipherProvider.encrypt(validatedValue);
        await writeAll(credentialsFile, creds);
        saved = true;
        return validatedValue;
      });
      if (saved) notifyMutation({ operation: "save", keys: [validatedKey] });
      return current;
    },

    async deleteIfEquals(key: string, expected: string): Promise<void> {
      const validatedKey = credentialKeySchema.parse(key);
      const credentialsFile = getCredentialsFile();
      const cipherProvider = cipherForFile(credentialsFile);
      // Shares the recovery barrier with conditional save; an old delete cannot run the comparison again in a new-generation store.
      const deleted = await withCredentialFileMutation(credentialsFile, async () => {
        const creds = await readCurrentLocked(credentialsFile);
        const existing = resolveWithLegacyAlias(creds, validatedKey);
        if (existing === undefined || (await cipherProvider.decrypt(existing)) !== expected) {
          return false;
        }
        deleteWithLegacyAlias(creds, validatedKey);
        await writeAll(credentialsFile, creds);
        return true;
      });
      if (deleted) notifyMutation({ operation: "delete", keys: [validatedKey] });
    },
  };
}
