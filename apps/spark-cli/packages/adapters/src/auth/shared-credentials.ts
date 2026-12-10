import { randomUUID } from "node:crypto";
import { OAUTH_SESSION_REVISION_KEY, OAUTH_LINKED_BIGMODEL_KEY } from "@spark/shared";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  backupCorruptFile,
  captureCredentialFileGuard,
  type CredentialFileGuard,
  withCredentialFileRead,
  withCredentialFileMutation,
  withCredentialGeneration,
  withFileLock,
} from "@spark/shared/node";
import type { SparkCredentialCipher } from "./credential-cipher.js";
import {
  createSystemCredentialCipher,
  migrateCredentialRecord,
  readAssignedCredentialsFile,
  writeCredentialRecordLocked,
} from "@spark/shared/credential-security";

const SPARK_DATA_BASE_DIR_ENV_KEY = "SPARK_DATA_BASE_DIR";
const ZAI_PROVIDER_ID = "zai";
const WRITE_PROBE_VALUE = "forge-credential-write-probe";
// LEGACY COMPAT: credentials written before the key rename may still live under the old
// `forgejwttoken` name. Reads fall back to the legacy name; writing or deleting the new name
// also removes the legacy entry, so the old name is never written again.
const LEGACY_CREDENTIAL_KEY_ALIASES: Readonly<Record<string, string>> = {
  sparkjwttoken: "forgejwttoken",
};
const resolveWithLegacyAlias = (raw: Record<string, string>, key: string): string | undefined => {
  const value = raw[key];
  if (value !== undefined) return value;
  const legacyKey = LEGACY_CREDENTIAL_KEY_ALIASES[key];
  return legacyKey === undefined ? undefined : raw[legacyKey];
};
const deleteWithLegacyAlias = (raw: Record<string, string>, key: string): void => {
  const legacyKey = LEGACY_CREDENTIAL_KEY_ALIASES[key];
  if (legacyKey !== undefined) delete raw[legacyKey];
  delete raw[key];
};
const credentialChangeListeners = new Map<string, Set<() => void | Promise<void>>>();

export const SHARED_SPARK_CREDENTIAL_KEYS = {
  activeProvider: "oauth:active_provider",
  sessionRevision: OAUTH_SESSION_REVISION_KEY,
  linkedBigModel: OAUTH_LINKED_BIGMODEL_KEY,
  zaiCnAccessToken: "oauth:zai_cn:access_token",
  zaiCnRefreshToken: "oauth:zai_cn:refresh_token",
  zaiCnUserInfo: "oauth:zai_cn:user_info",
  bigmodelAccessToken: "oauth:bigmodel:access_token",
  bigmodelRefreshToken: "oauth:bigmodel:refresh_token",
  bigmodelUserInfo: "oauth:bigmodel:user_info",
  zaiAccessToken: "oauth:zai:access_token",
  zaiRefreshToken: "oauth:zai:refresh_token",
  zaiUserInfo: "oauth:zai:user_info",
  forgeJwtToken: "sparkjwttoken",
} as const;

export interface SharedSparkCredentialStoreOptions {
  baseDir?: string;
  cipher?: SparkCredentialCipher;
  env?: Record<string, string | undefined>;
  filePath?: string;
}

export interface ZaiLoginCredentialUser {
  avatar?: string;
  email?: string;
  name?: string;
  user_id: string;
}

export interface ZaiLoginCredentialPayload {
  accessToken: string;
  jwtToken: string;
  user: ZaiLoginCredentialUser;
}

export interface SharedCredentialRecoveryGuard {
  readonly run: CredentialFileGuard;
  /** Only protects the final commit of other files; the caller takes the other file locks first, and the callback must not write the credential store again.*/
  readonly commit: CredentialFileGuard;
}

export interface SharedSparkCredentialStore {
  readonly filePath: string;
  /** Confirms writability with the same key path used by the first write; does not write the credential file, and throws the original secure storage error when unavailable.*/
  assertWritable(): Promise<void>;
  /** Captured at startup across request flows; cannot wait for the network to return before claiming the recovered new generation.*/
  captureRecoveryGuard(): Promise<SharedCredentialRecoveryGuard>;
  clearZaiLoginCredentials(): Promise<void>;
  delete(key: string): Promise<void>;
  deleteIfValue(key: string, expectedValue: string): Promise<boolean>;
  deleteIfValues(
    expectedValues: Readonly<Record<string, string>>,
  ): Promise<Record<string, boolean>>;
  deleteManyIfValue(
    guardKey: string,
    expectedGuardValue: string,
    keysToDelete: readonly string[],
  ): Promise<boolean>;
  updateMany(
    changes: Readonly<Record<string, string | null>>,
    options?: { expected?: Readonly<Record<string, string | null>>; assertCurrent?: () => void },
  ): Promise<boolean>;
  load(key: string): Promise<string | null>;
  loadMany(keys: readonly string[]): Promise<Record<string, string | null>>;
  loadOAuthSessionSnapshot(): Promise<Record<string, string | null>>;
  onDidChange?(listener: () => void | Promise<void>): () => void;
  save(key: string, value: string): Promise<void>;
  saveMany(entries: Readonly<Record<string, string>>): Promise<void>;
  saveReplacing(key: string, value: string, replacedKeys: readonly string[]): Promise<void>;
  saveZaiLoginCredentials(
    payload: ZaiLoginCredentialPayload,
    expected?: Readonly<Record<string, string | null>>,
    assertCurrent?: () => void,
  ): Promise<void>;
}

export function createSharedSparkCredentialStore(
  options: SharedSparkCredentialStoreOptions = {},
): SharedSparkCredentialStore {
  const env = options.env ?? process.env;
  const filePath = resolveSharedSparkCredentialsPath(options);
  const cipher = options.cipher ?? createSystemCredentialCipher({ env, filePath });
  const readCurrent = async () => {
    // Plain reads take no write lock (slow writes once made login reads time out waiting for the lock); generation checks before and after the read reject stale results.
    // The mutation-lock migration is entered only when old-format values are still present; migration writes and recovery share the same generation barrier.
    const current = await readRawCredentialRecord(filePath);
    if (!Object.values(current).some((value) => cipher.needsMigration?.(value))) return current;
    return withCredentialFileMutation(filePath, async () => {
      const locked = await readRawCredentialRecord(filePath, true);
      const migrated = await migrateCredentialRecord(locked, cipher);
      if (migrated) await writeCredentialRecordLocked(filePath, migrated);
      return migrated ?? locked;
    });
  };
  type RawMutation = (raw: Record<string, string>) => void | boolean | Promise<void | boolean>;
  const commit = (mutation: RawMutation) =>
    commitRawCredentialRecord(filePath, async (raw) => {
      const migrated = await migrateCredentialRecord(raw, cipher);
      if (migrated) Object.assign(raw, migrated);
      return mutation(raw);
    });
  const mutate = async (mutation: RawMutation) => {
    if (await commit(mutation)) await notifyCredentialChange(filePath);
  };

  const loadMany = async (keys: readonly string[]): Promise<Record<string, string | null>> => {
    const raw = await readCurrent();
    return Object.fromEntries(
      await Promise.all(
        keys.map(async (key) => {
          const value = resolveWithLegacyAlias(raw, validateCredentialKey(key));
          return [key, value === undefined ? null : await cipher.decrypt(value)];
        }),
      ),
    );
  };
  // Bug cause: encrypt first, then take the file lock to claim the generation; when the built-in CLI encrypted via the credential bridge by Main and the encryption happened before the automatic reset,
  // writing after the reset let old-key ciphertext overwrite the new login and still return success. Fix: claim the generation before encryption, and let the in-lock generation
  // barrier protect through the write; if a reset happens meanwhile, reject and let the caller retry.
  // The generation scope only covers encryption and the in-lock write: if the post-commit change notification stayed in scope, background tasks started by the listener
  // (such as the account refresh chain) would keep carrying this claimed generation, and a later recovery or reset would misjudge their reads and writes as external storage changes.
  const updateMany: SharedSparkCredentialStore["updateMany"] = async (changes, options) => {
    const committed = await withCredentialGeneration(filePath, async () => {
      const entries = await Promise.all(
        Object.entries(changes).map(
          async ([key, value]) =>
            [
              validateCredentialKey(key),
              value === null ? null : await cipher.encrypt(validateCredentialValue(value)),
            ] as const,
        ),
      );
      const expected = Object.entries(options?.expected ?? {}).map(
        ([key, value]) =>
          [
            validateCredentialKey(key),
            value === null ? null : validateCredentialValue(value),
          ] as const,
      );
      return commit(async (raw) => {
        for (const [key, value] of expected) {
          const rawCurrent = resolveWithLegacyAlias(raw, key);
          if ((rawCurrent === undefined ? null : await cipher.decrypt(rawCurrent)) !== value)
            return false;
        }
        options?.assertCurrent?.();
        for (const [key, value] of entries) {
          if (value === null) deleteWithLegacyAlias(raw, key);
          else {
            raw[key] = value;
            const legacyKey = LEGACY_CREDENTIAL_KEY_ALIASES[key];
            if (legacyKey !== undefined) delete raw[legacyKey];
          }
        }
        if (
          entries.some(
            ([key]) =>
              key === "sparkjwttoken" || key === "forgejwttoken" || key.startsWith("oauth:"),
          )
        )
          raw[OAUTH_SESSION_REVISION_KEY] = await cipher.encrypt(randomUUID());
        options?.assertCurrent?.();
      });
    });
    if (committed) await notifyCredentialChange(filePath);
    return committed;
  };

  const loadOAuthSessionSnapshot = async (): Promise<Record<string, string | null>> => {
    const raw = await readCurrent();
    const activeRaw = raw[SHARED_SPARK_CREDENTIAL_KEYS.activeProvider];
    const provider = activeRaw === undefined ? null : await cipher.decrypt(activeRaw);
    const keys = [
      SHARED_SPARK_CREDENTIAL_KEYS.activeProvider,
      SHARED_SPARK_CREDENTIAL_KEYS.forgeJwtToken,
      OAUTH_SESSION_REVISION_KEY,
      ...(provider
        ? [
            `oauth:${provider}:access_token`,
            `oauth:${provider}:refresh_token`,
            `oauth:${provider}:user_info`,
          ]
        : []),
    ];
    return Object.fromEntries(
      await Promise.all(
        keys.map(async (key) => {
          const rawValue = resolveWithLegacyAlias(raw, key);
          return [key, rawValue === undefined ? null : await cipher.decrypt(rawValue)];
        }),
      ),
    );
  };

  return {
    filePath,
    async assertWritable() {
      // Bug cause: reading an empty store never calls the cipher, so the first access to the system store happened at the write after login authorization.
      // The encryption probe value goes through the same key path as the first write (creating the key when needed), and the result is discarded.
      await cipher.encrypt(WRITE_PROBE_VALUE);
    },
    async captureRecoveryGuard() {
      const run = await captureCredentialFileGuard(filePath);
      return { run, commit: (operation) => withFileLock(filePath, () => run(operation)) };
    },

    updateMany,
    loadOAuthSessionSnapshot,
    async clearZaiLoginCredentials(): Promise<void> {
      const expected = await loadOAuthSessionSnapshot();
      await updateMany(
        {
          [SHARED_SPARK_CREDENTIAL_KEYS.zaiAccessToken]: null,
          [SHARED_SPARK_CREDENTIAL_KEYS.zaiRefreshToken]: null,
          [SHARED_SPARK_CREDENTIAL_KEYS.zaiUserInfo]: null,
          ...(expected[SHARED_SPARK_CREDENTIAL_KEYS.activeProvider] === ZAI_PROVIDER_ID
            ? {
                [SHARED_SPARK_CREDENTIAL_KEYS.activeProvider]: null,
                [SHARED_SPARK_CREDENTIAL_KEYS.forgeJwtToken]: null,
                [SHARED_SPARK_CREDENTIAL_KEYS.linkedBigModel]: null,
              }
            : {}),
        },
        { expected },
      );
    },

    async delete(key: string): Promise<void> {
      const validatedKey = validateCredentialKey(key);
      await mutate(async (rawCredentials) => {
        deleteWithLegacyAlias(rawCredentials, validatedKey);
      });
    },

    async deleteIfValue(key: string, expectedValue: string): Promise<boolean> {
      const validatedKey = validateCredentialKey(key);
      const validatedExpectedValue = validateCredentialValue(expectedValue);
      let deleted = false;
      await mutate(async (rawCredentials) => {
        const encryptedValue = resolveWithLegacyAlias(rawCredentials, validatedKey);
        if (
          encryptedValue === undefined ||
          (await cipher.decrypt(encryptedValue)) !== validatedExpectedValue
        ) {
          return;
        }
        deleteWithLegacyAlias(rawCredentials, validatedKey);
        deleted = true;
      });
      return deleted;
    },

    async deleteIfValues(
      expectedValues: Readonly<Record<string, string>>,
    ): Promise<Record<string, boolean>> {
      const validatedEntries = Object.entries(expectedValues).map(
        ([key, value]) => [validateCredentialKey(key), validateCredentialValue(value)] as const,
      );
      if (validatedEntries.length === 0) return {};
      const deleted: Record<string, boolean> = {};
      await mutate(async (rawCredentials) => {
        for (const [key, expectedValue] of validatedEntries) {
          const encryptedValue = resolveWithLegacyAlias(rawCredentials, key);
          const matches =
            encryptedValue !== undefined &&
            (await cipher.decrypt(encryptedValue)) === expectedValue;
          deleted[key] = matches;
          if (matches) deleteWithLegacyAlias(rawCredentials, key);
        }
      });
      return deleted;
    },

    /**
     * Conditional transaction: delete all of \`keysToDelete\` only when \`guardKey\`'s current value equals the expected value, otherwise delete none.
     *
     * \`deleteIfValues\` compares and deletes key by key, so it cannot express invalidating the whole set only when the canonical generation matches:
     * when the canonical comparison fails the legacy mirror may still be deleted, and vice versa. OAuth credential invalidation must
     * be all-or-nothing: a stale transaction must not delete the winner's canonical entry, nor only half of its mirror.
     */
    async deleteManyIfValue(
      guardKey: string,
      expectedGuardValue: string,
      keysToDelete: readonly string[],
    ): Promise<boolean> {
      const validatedGuardKey = validateCredentialKey(guardKey);
      const validatedExpectedValue = validateCredentialValue(expectedGuardValue);
      const validatedKeys = keysToDelete.map(validateCredentialKey);
      let deleted = false;
      await mutate(async (rawCredentials) => {
        const encryptedGuard = resolveWithLegacyAlias(rawCredentials, validatedGuardKey);
        if (
          encryptedGuard === undefined ||
          (await cipher.decrypt(encryptedGuard)) !== validatedExpectedValue
        ) {
          return;
        }
        for (const key of validatedKeys) deleteWithLegacyAlias(rawCredentials, key);
        deleted = true;
      });
      return deleted;
    },

    async load(key: string): Promise<string | null> {
      const rawCredentials = await readCurrent();
      const rawValue = resolveWithLegacyAlias(rawCredentials, validateCredentialKey(key));
      if (rawValue === undefined) {
        return null;
      }
      return cipher.decrypt(rawValue);
    },

    loadMany,

    onDidChange(listener: () => void | Promise<void>): () => void {
      let listeners = credentialChangeListeners.get(filePath);
      if (!listeners) {
        listeners = new Set();
        credentialChangeListeners.set(filePath, listeners);
      }
      listeners.add(listener);
      return () => {
        listeners?.delete(listener);
        if (listeners?.size === 0) credentialChangeListeners.delete(filePath);
      };
    },

    async save(key: string, value: string): Promise<void> {
      await updateMany({ [key]: value });
    },

    async saveMany(entries: Readonly<Record<string, string>>): Promise<void> {
      await updateMany(entries);
    },

    async saveReplacing(
      key: string,
      value: string,
      replacedKeys: readonly string[],
    ): Promise<void> {
      const validatedKey = validateCredentialKey(key);
      const validatedReplacedKeys = replacedKeys.map(validateCredentialKey);
      // Same as updateMany: claim the generation before encryption so ciphertext produced before a reset is not written after it; notifications stay outside the scope.
      const committed = await withCredentialGeneration(filePath, async () => {
        const encryptedValue = await cipher.encrypt(validateCredentialValue(value));
        return commit(async (rawCredentials) => {
          rawCredentials[validatedKey] = encryptedValue;
          const legacyKey = LEGACY_CREDENTIAL_KEY_ALIASES[validatedKey];
          if (legacyKey !== undefined) delete rawCredentials[legacyKey];
          for (const replacedKey of validatedReplacedKeys) {
            if (replacedKey !== validatedKey) delete rawCredentials[replacedKey];
          }
        });
      });
      if (committed) await notifyCredentialChange(filePath);
    },

    async saveZaiLoginCredentials(payload, expected, assertCurrent): Promise<void> {
      const snapshot = expected ?? (await loadOAuthSessionSnapshot());
      const committed = await updateMany(
        {
          ...Object.fromEntries(
            Object.values(SHARED_SPARK_CREDENTIAL_KEYS).map((key) => [key, null]),
          ),
          [SHARED_SPARK_CREDENTIAL_KEYS.activeProvider]: ZAI_PROVIDER_ID,
          [SHARED_SPARK_CREDENTIAL_KEYS.zaiAccessToken]: payload.accessToken,
          [SHARED_SPARK_CREDENTIAL_KEYS.forgeJwtToken]: payload.jwtToken,
          [SHARED_SPARK_CREDENTIAL_KEYS.zaiUserInfo]: JSON.stringify(payload.user),
        },
        { expected: snapshot, assertCurrent },
      );
      if (!committed) throw new Error("OAuth session changed before login commit");
    },
  };
}

/** All credential reads are async, so the system keyring cannot block the UI or the CLI event loop.*/
export async function loadSharedSparkCredential(
  key: string,
  options: SharedSparkCredentialStoreOptions = {},
): Promise<string | undefined> {
  const value = await createSharedSparkCredentialStore(options).load(key);
  return value?.trim() ? value : undefined;
}

export function resolveSharedSparkCredentialsPath(
  options: SharedSparkCredentialStoreOptions = {},
): string {
  if (options.filePath) {
    return resolveUserPath(options.filePath);
  }

  const env = options.env ?? process.env;
  if (options.baseDir === undefined) {
    // When Source Server Core uses its own credential store, the file is specified via SPARK_CREDENTIALS_FILE (ZCT-2120452663971209216),
    // and the Agent it launches must read and write the same file; explicit call arguments still take precedence.
    const assigned = readAssignedCredentialsFile(env);
    if (assigned) return assigned;
  }
  const baseDir = options.baseDir ?? env[SPARK_DATA_BASE_DIR_ENV_KEY] ?? homedir();
  return join(resolveUserPath(baseDir), ".spark", "v2", "credentials.json");
}

async function readRawCredentialRecord(
  filePath: string,
  locked = false,
): Promise<Record<string, string>> {
  if (locked) return readRawCredentialRecordUnchecked(filePath);
  return withCredentialFileRead(filePath, () => readRawCredentialRecordUnchecked(filePath));
}

async function readRawCredentialRecordUnchecked(filePath: string): Promise<Record<string, string>> {
  let raw: Buffer;
  try {
    raw = await readFile(filePath);
  } catch (error) {
    if (getErrorCode(error) === "ENOENT") {
      return {};
    }
    throw new Error(`Unable to read shared Spark credentials: ${filePath}`, { cause: error });
  }

  try {
    // Lenient UTF-8 decoding would replace bad bytes and keep using or writing back the file, breaking the corruption boundary shared with Desktop.
    return parseCredentialRecord(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)));
  } catch (error) {
    // If a corrupted credential file were saved as an empty object, it would wipe every other process's credentials at once.
    // Preserve the scene before failing; the caller must handle recovery explicitly and cannot silently overwrite.
    const backupPath = await backupCorruptFile(filePath).catch(() => undefined);
    const evidence = backupPath ? ` Backup: ${backupPath}` : "";
    throw new Error(`Shared Spark credentials are corrupt: ${filePath}.${evidence}`, {
      cause: error,
    });
  }
}

async function commitRawCredentialRecord(
  filePath: string,
  mutation: (value: Record<string, string>) => void | boolean | Promise<void | boolean>,
): Promise<boolean> {
  // The CLI, the settings page, and the session may live in different Node processes; the lock must cover the full
  // read-modify-write. A lone atomic rename only prevents half-written files, not an old snapshot overwriting a new key.
  return withCredentialFileMutation(filePath, async () => {
    const value = await readRawCredentialRecord(filePath, true);
    if ((await mutation(value)) === false) return false;
    await writeCredentialRecordLocked(filePath, value);
    return true;
  });
}

async function notifyCredentialChange(filePath: string): Promise<void> {
  const listeners = [...(credentialChangeListeners.get(filePath) ?? [])];
  // An in-process Registry Source must observe the new credential before login returns; a single listener failing must not
  // disguise an already atomically persisted credential as a write failure.
  await Promise.allSettled(listeners.map((listener) => Promise.resolve().then(() => listener())));
}

function parseCredentialRecord(value: unknown): Record<string, string> {
  if (!isRecord(value)) {
    throw new Error("Credential record must be an object");
  }

  const result: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== "string") {
      throw new Error(`Credential record value must be a string: ${key}`);
    }
    result[key] = entry;
  }
  return result;
}

function getErrorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return undefined;
  }
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

function validateCredentialKey(key: string): string {
  const trimmed = key.trim();
  if (trimmed.length === 0) {
    throw new Error("Credential key must not be empty");
  }
  return trimmed;
}

function validateCredentialValue(value: string): string {
  if (value.length === 0) {
    throw new Error("Credential value must not be empty");
  }
  return value;
}

function resolveUserPath(value: string): string {
  if (value === "~") {
    return homedir();
  }
  if (value.startsWith("~/")) {
    return join(homedir(), value.slice(2));
  }
  return resolve(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
