import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { homedir, platform, userInfo } from "node:os";
import { link, lstat, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { CREDENTIAL_DECRYPT_ERROR_CODE, CREDENTIAL_DECRYPT_ERROR_PREFIX } from "@spark/shared";
import {
  atomicWritePrivateTextFile,
  credentialGeneration,
  withFileLock,
} from "../node/privateFilePersistence.js";
import { RESET_STAGES, resetBoundCredentialStore } from "./boundStoreReset.js";
import {
  CREDENTIAL_SOURCE_FILE,
  OS_CIPHERTEXT_PREFIX,
  OS_SOURCE_MARKER,
  SYSTEM_PREFIX,
  isOsSourcePinned,
  readOptionalBytes,
  recordValues,
} from "./credentialFileState.js";
import type {
  CredentialCipher,
  CredentialKeyFailureDiagnostic,
  CredentialKeyFailureObserver,
  CredentialKeyFailureStage,
  CredentialKeyStore,
  PrivateFileKeyFallbackOptions,
  SystemCredentialCipherOptions,
  SystemCredentialCipher,
} from "./contract.js";

const LEGACY_PREFIX = "enc:v1:";
const ALGORITHM = "aes-256-gcm";
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const SYSTEM_SERVICE = "ZCode Credential Encryption";
// The system key belongs to the in-process credential directory, not to some short-lived cipher.
// Shared by success and failure: after authorization is refused, a background read request cannot trigger the system dialog again.
interface KeyMaterial {
  key: Buffer;
  source: "os" | "env";
  legacySecret?: string;
  /** The recovery generation at load time; only the cached default key has it (an explicitly configured key is not cached). */
  generation?: string;
}
const systemKeys = new Map<string, Promise<KeyMaterial>>();
const injectedSystemKeys = new WeakMap<CredentialKeyStore, Map<string, Promise<KeyMaterial>>>();
// Off by default; only Desktop Main turns it on (all platforms). Server and the standalone CLI keep the explicit-config requirement.
let privateFileKeyFallback: PrivateFileKeyFallbackOptions | undefined;
let keyFailureObserver: CredentialKeyFailureObserver | undefined;

/**
 * Desktop Main only (all platforms): when the system store is unavailable, a credential directory not yet bound to any source uses a same-directory private
 * credential-secret instead; a directory with a bound source is auto-reset in the background after a determinable key loss (see
 * resetBoundCredentialStore). The source decision is shared per process and must come before the first credential access;
 * when a load result already exists it returns false and changes no behavior, to avoid two source rules in the same process.
 */
export function enablePrivateFileKeyFallback(options: PrivateFileKeyFallbackOptions = {}): boolean {
  if (systemKeys.size > 0) return false;
  privateFileKeyFallback = options;
  return true;
}

/**
 * Reason for the fix: when the 3.18.2 Windows user's Credential Manager was full, CredWrite returned
 * ERROR_NOT_ENOUGH_MEMORY, but every failure was left with only the same generic unavailable text, and logs could not tell whether it was module loading,
 * system store read/write or the file layer, and troubleshooting needed several rounds of user-side probes. This gives default key loading a process-level observation entry point.
 * Notified once per load failure (at the same moment as the failure cache), so log volume does not grow with request volume. Returns false when already registered.
 */
export function observeCredentialKeyFailures(observer: CredentialKeyFailureObserver): boolean {
  if (keyFailureObserver) return false;
  keyFailureObserver = observer;
  return true;
}

function notifyKeyFailure(diagnostic: CredentialKeyFailureDiagnostic): void {
  try {
    keyFailureObserver?.({ ...diagnostic });
  } catch {
    /* The observer is for diagnostics only; an exception must not change the credential result. */
  }
}

function keyCacheFor(store?: CredentialKeyStore): Map<string, Promise<KeyMaterial>> {
  if (!store) return systemKeys;
  let cache = injectedSystemKeys.get(store);
  if (!cache) {
    cache = new Map();
    injectedSystemKeys.set(store, cache);
  }
  return cache;
}

function digest(value: string | Buffer): Buffer {
  return createHash("sha256").update(value).digest();
}
function decryptError(): Error {
  return Object.assign(
    new Error(`${CREDENTIAL_DECRYPT_ERROR_PREFIX}Invalid encrypted credential`),
    { code: CREDENTIAL_DECRYPT_ERROR_CODE },
  );
}
const UNAVAILABLE_CODE = "CREDENTIAL_SECURE_STORAGE_UNAVAILABLE";
function unavailable(diagnostic?: CredentialKeyFailureDiagnostic): Error {
  // A locked or missing system library must not pose as ciphertext corruption, otherwise the existing OAuth recovery logic would wrongly delete the login.
  return Object.assign(
    new Error(
      "System credential storage is unavailable. Unlock the OS credential store and restart to retry; headless servers require Secret Service, SPARK_CREDENTIAL_SECRET, or a readable SPARK_CREDENTIAL_SECRET_FILE of 32–4096 bytes. Do not configure both managed secret sources.",
    ),
    { code: UNAVAILABLE_CODE, ...(diagnostic ? { diagnostic } : {}) },
  );
}

// Only fixed formats are accepted: Node.js uppercase error codes; for Windows platform errors, keyring-core's
// "Windows error code N" / "Windows ERROR_*", and std::io::Error's "os error N".
// The native error text may contain paths or system details and is never kept whole.
const NODE_ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9_]{1,63}$/;
const OS_ERROR_NUMBER_PATTERN = /\b(?:Windows error code|os error) (\d{1,10})\b/;
const WINDOWS_ERROR_NAME_PATTERN = /\bWindows (ERROR_[A-Z_]{1,48})\b/;
// windows-native-keyring-store outputs names for only these few errors, and numbers for the rest.
const WINDOWS_NAMED_ERRORS: Readonly<Record<string, number>> = {
  ERROR_INVALID_PARAMETER: 87,
  ERROR_INVALID_FLAGS: 1004,
  ERROR_NOT_FOUND: 1168,
  ERROR_NO_SUCH_LOGON_SESSION: 1312,
  ERROR_BAD_USERNAME: 2202,
};

function nativeErrorCodes(error: unknown): Omit<CredentialKeyFailureDiagnostic, "stage"> {
  const codes: Omit<CredentialKeyFailureDiagnostic, "stage"> = {};
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  if (typeof code === "string" && NODE_ERROR_CODE_PATTERN.test(code)) codes.errorCode = code;
  if (typeof message === "string") {
    const number = OS_ERROR_NUMBER_PATTERN.exec(message)?.[1];
    const name = WINDOWS_ERROR_NAME_PATTERN.exec(message)?.[1];
    const osCode = number !== undefined ? Number(number) : name && WINDOWS_NAMED_ERRORS[name];
    if (typeof osCode === "number" && Number.isSafeInteger(osCode)) codes.osCode = osCode;
  }
  return codes;
}

function diagnosticOf(error: unknown): CredentialKeyFailureDiagnostic | undefined {
  return (error as { diagnostic?: CredentialKeyFailureDiagnostic } | undefined)?.diagnostic;
}

/** Annotates a failure with its stage; an error that already has a diagnostic (such as an earlier load/config) keeps its original stage. */
function keyFailure(stage: CredentialKeyFailureStage, error: unknown): Error {
  if (diagnosticOf(error)) return error as Error;
  // The unavailable thrown by this module itself has no native info, so only the stage is recorded.
  if ((error as { code?: unknown } | undefined)?.code === UNAVAILABLE_CODE)
    return unavailable({ stage });
  return unavailable({ stage, ...nativeErrorCodes(error) });
}
function seal(value: string, key: Buffer): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  const bytes = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), bytes].map((part) => part.toString("base64url")).join(".");
}
function open(payload: string, key: Buffer): string {
  const parts = payload.split(".");
  if (parts.length !== 3 || parts.some((part) => !/^[A-Za-z0-9_-]*$/.test(part)))
    throw decryptError();
  const [iv, tag, bytes] = parts.map((part) => Buffer.from(part, "base64url"));
  if (!iv || !tag || !bytes || iv.length !== IV_BYTES || tag.length !== TAG_BYTES)
    throw decryptError();
  try {
    const cipher = createDecipheriv(ALGORITHM, key, iv);
    cipher.setAuthTag(tag);
    return Buffer.concat([cipher.update(bytes), cipher.final()]).toString("utf8");
  } catch {
    throw decryptError();
  }
}

function legacyKeyCandidates(env: Readonly<Record<string, string | undefined>>): Buffer[] {
  let username = "unknown";
  try {
    username = userInfo().username;
  } catch {
    /* Compatible with the same default derivation rule of older versions. */
  }
  const fallback = `zcode-credential-fallback:${platform()}:${homedir()}:${username}`;
  const secret = env.SPARK_CREDENTIAL_SECRET;
  // The old Desktop used the raw string and the old CLI trims; the shared decoder must not break the upgrade of either side.
  // GCM authentication decides the correct historical key; ciphertext that fails to decrypt is never returned as plaintext.
  // When a random key is configured for the first time, old records may still use the default derived key, so the old value must be read first and then migrated.
  const keys = [...new Set([secret || fallback, secret?.trim() || fallback, fallback])].map(digest);
  return keys;
}

/** Only for compatibility with the old container and explicit fixtures; the default runtime must use createSystemCredentialCipher. */
export function createLegacyCredentialCipher(
  env: Readonly<Record<string, string | undefined>> = process.env,
): { encrypt(value: string): string; decrypt(value: string): string } {
  return createLegacyCipher(legacyKeyCandidates(env));
}

function createLegacyCipher(keys: Buffer[], writeKey = keys[0]!) {
  return {
    encrypt: (value: string) => LEGACY_PREFIX + seal(value, writeKey),
    decrypt(value: string) {
      if (value.startsWith(LEGACY_PREFIX)) {
        for (const key of keys) {
          try {
            return open(value.slice(LEGACY_PREFIX.length), key);
          } catch {
            /* Continue trying the historical rule of the other side. */
          }
        }
        throw decryptError();
      }
      if (value.startsWith("enc:")) throw decryptError();
      return value;
    },
  };
}

async function resolveManagedSecret(
  options: Pick<SystemCredentialCipherOptions, "filePath" | "env">,
  discoverDefault = false,
): Promise<string | undefined> {
  const env = options.env ?? process.env;
  if (env.SPARK_CREDENTIAL_SECRET && env.SPARK_CREDENTIAL_SECRET_FILE)
    throw unavailable({ stage: "config" });
  if (env.SPARK_CREDENTIAL_SECRET) return env.SPARK_CREDENTIAL_SECRET;
  const explicit = env.SPARK_CREDENTIAL_SECRET_FILE;
  if (!explicit && !discoverDefault) return undefined;
  const stage = explicit ? "config" : "managed";
  const path = explicit || join(dirname(resolve(options.filePath)), "credential-secret");
  const metadata = await stat(path).catch((error) => {
    if (!explicit && (error as { code?: string }).code === "ENOENT") return null;
    throw keyFailure(stage, error);
  });
  if (!metadata) return undefined;
  if (
    !metadata.isFile() ||
    (!explicit && process.platform !== "win32" && (metadata.mode & 0o077) !== 0)
  )
    throw unavailable({ stage });
  const value = await readFile(path, "utf8").catch((error) => {
    throw keyFailure(stage, error);
  });
  const bytes = Buffer.byteLength(value, "utf8");
  if (bytes < 32 || bytes > 4096) throw unavailable({ stage });
  return value;
}

function systemKeyStore(filePath: string): CredentialKeyStore {
  let entry: Promise<import("@napi-rs/keyring").AsyncEntry> | undefined;
  const getEntry = () => {
    // Cause of the bug: module load failure and entry object creation failure once shared one catch, and both were labeled load. When Linux has no
    // D-Bus or Secret Service, the module loads but new AsyncEntry() throws; load does not trigger the auto reset,
    // so a directory bound to os could never log in again. The fix: only an import failure is labeled load (a packaging regression, no reset);
    // a construction failure keeps the native error, which getKey labels by its stage (read), and like an entry read failure it triggers the reset.
    entry ??= import("@napi-rs/keyring")
      .catch((error) => {
        throw keyFailure("load", error);
      })
      .then(
        ({ AsyncEntry }) =>
          new AsyncEntry(SYSTEM_SERVICE, digest(resolve(filePath)).toString("hex"), {
            linux: { store: "secret-service" },
          }),
      )
      .catch((error) => {
        entry = undefined;
        throw error;
      });
    return entry;
  };
  // Native read/write errors are handed to the caller as is: getKey extracts a controlled error code by stage,
  // and a data root switch likewise turns it into unavailable. The native error text does not leave this module.
  return {
    async get() {
      return await (await getEntry()).getPassword();
    },
    async set(value) {
      await (await getEntry()).setPassword(value);
    },
  };
}

const KEY_FINGERPRINT_PATTERN = /^[a-f0-9]{24}$/;
const ENCODED_KEY_PATTERN = /^[A-Za-z0-9_-]{43}$/;

function keyFingerprint(key: Buffer): string {
  return digest(key).toString("hex").slice(0, 24);
}

/** The fingerprint of the key encoded in the system entry; returns null when the format is invalid. */
function encodedKeyFingerprint(encoded: string): string | null {
  return ENCODED_KEY_PATTERN.test(encoded)
    ? keyFingerprint(Buffer.from(encoded, "base64url"))
    : null;
}

/** Reads the key fingerprint of the os-source ciphertext in the credential container; a missing or unparseable file is treated as none (corruption is handled by the existing recovery mechanism). */
async function readOsKeyFingerprints(filePath: string): Promise<Set<string>> {
  const raw = await readFile(filePath, "utf8").catch((error) => {
    if ((error as { code?: string }).code === "ENOENT") return "";
    throw error;
  });
  const fingerprints = new Set<string>();
  let record: unknown;
  try {
    record = JSON.parse(raw || "{}");
  } catch {
    return fingerprints;
  }
  if (!record || typeof record !== "object") return fingerprints;
  for (const value of Object.values(record)) {
    if (typeof value !== "string" || !value.startsWith(OS_CIPHERTEXT_PREFIX)) continue;
    const fingerprint = value.slice(OS_CIPHERTEXT_PREFIX.length).split(":")[0];
    if (fingerprint && KEY_FINGERPRINT_PATTERN.test(fingerprint)) fingerprints.add(fingerprint);
  }
  return fingerprints;
}

export function createSystemCredentialCipher(
  options: SystemCredentialCipherOptions,
): SystemCredentialCipher {
  const env = options.env ?? process.env;
  let managedSecret: Promise<string | undefined> | undefined;
  // Only the explicit config is parsed here; the default file must be discovered inside the keyring lock shared by all callers below, to avoid a source race.
  // The result is remembered per instance, and a failure is also notified only once.
  const getManagedSecret = () =>
    (managedSecret ??= resolveManagedSecret(options).catch((error) => {
      if (!options.keyStore) notifyKeyFailure(diagnosticOf(error) ?? { stage: "config" });
      throw error;
    }));
  const filePath = resolve(options.filePath);
  const store = options.keyStore ?? systemKeyStore(filePath);
  const cache = keyCacheFor(options.keyStore);
  const getKey = async (create: boolean): Promise<KeyMaterial> => {
    const secret = await getManagedSecret();
    if (secret) return { key: digest(secret), source: "env", legacySecret: secret };
    const existing = cache.get(filePath);
    if (existing) {
      const material = await existing;
      // Cause of the bug: the cached key used to stay valid in the process forever. After another process auto-resets (missing) and logs in again, it creates a
      // new system key and pins os again, while this process still encrypted with the old key; the write succeeds but a cold start cannot decrypt.
      // The fix: the cache belongs to the recovery generation at load time; when the generation has changed, the cache is discarded and reloaded inside the keyring lock.
      if (material.generation === (await credentialGeneration(filePath))) return material;
      if (cache.get(filePath) === existing) cache.delete(filePath);
      return getKey(create);
    }
    // Creation and reading are separate: when decrypting an old file with a missing key, generating a replacement key, misjudging corruption and cleaning up the identity is forbidden.
    let lockAcquired = false;
    const pendingKey = withFileLock(`${filePath}.keyring`, async () => {
      lockAcquired = true;
      // The current step; any failure is labeled with this stage by the single catch below, keeping the diagnostic consistent with the actual failure point.
      let stage: CredentialKeyFailureStage = "source";
      try {
        const sourcePath = join(dirname(filePath), CREDENTIAL_SOURCE_FILE);
        const pinnedSource = await readFile(sourcePath, "utf8").catch((error) => {
          if ((error as { code?: string }).code === "ENOENT") return null;
          throw error;
        });
        if (pinnedSource !== null && pinnedSource !== OS_SOURCE_MARKER) throw unavailable();
        stage = "file";
        const raw = await readFile(filePath, "utf8").catch((error) => {
          if ((error as { code?: string }).code === "ENOENT") return "";
          throw error;
        });
        // The reset advances the generation inside the credential file lock and the keyring lock, so the generation read here matches the key of this load.
        const generation = await credentialGeneration(filePath);
        // The source must also be pinned between OS initialization and the first write, and must not be switched to a file key by a concurrent remote preparation.
        const useOs = pinnedSource !== null || raw.includes("enc:v2:os:");
        if (!useOs) {
          stage = "managed";
          const value = await resolveManagedSecret({ filePath, env: {} }, true);
          if (value)
            return { key: digest(value), source: "env", legacySecret: value, generation } as const;
          if (raw.includes("enc:v2:env:")) throw unavailable();
        }
        // The directory is not yet bound to any source (no source marker, no v2 ciphertext, no private file), so no data depends on the system key.
        const unbound = create && !useOs && !raw.includes(SYSTEM_PREFIX);
        let encoded: string | null;
        try {
          stage = "read";
          encoded = await store.get();
          if (encoded === null && unbound) {
            stage = "create";
            encoded = randomBytes(KEY_BYTES).toString("base64url");
            await store.set(encoded);
            stage = "verify";
            if ((await store.get()) !== encoded) throw unavailable();
          }
          stage = encoded ? "invalid" : "missing";
          if (!encoded || !ENCODED_KEY_PATTERN.test(encoded)) throw unavailable();
        } catch (error) {
          // Cause of the bug: the system library may be unavailable (Linux without Secret Service, Windows Credential Manager
          // full, macOS authorization refused, etc.), and Desktop's failure cache lasts until the process exits, so a login could never be saved,
          // and deleting credentials.json could not recover. The fix: only for a directory with no bound source, exclusively publish a same-directory 0600
          // private file and use it; afterwards all processes discover that file first by the existing rules above, and no longer access the system library.
          // A directory with a bound source is not switched here (existing ciphertext cannot do without the original key), and is left to the background auto reset.
          if (!privateFileKeyFallback || !unbound) throw error;
          const reason = diagnosticOf(keyFailure(stage, error))!;
          stage = "fallback";
          await publishPrivateSecretFile(join(dirname(filePath), "credential-secret"));
          const value = await resolveManagedSecret({ filePath, env: {} }, true);
          if (!value) throw unavailable();
          privateFileKeyFallback.onFallback?.(reason);
          return { key: digest(value), source: "env", legacySecret: value, generation } as const;
        }
        stage = "invalid";
        const key = Buffer.from(encoded, "base64url");
        if (key.length !== KEY_BYTES) throw unavailable();
        stage = "pin";
        if (!pinnedSource) await atomicWritePrivateTextFile(sourcePath, OS_SOURCE_MARKER);
        return { key, source: "os", generation } as const;
      } catch (error) {
        throw keyFailure(stage, error);
      }
    });
    cache.set(filePath, pendingKey);
    // Cause of the bug: when another process holds the lock waiting for system authorization beyond the lock wait limit, the lock timeout was also cached as a system library failure,
    // and after the lock was released this process still failed forever. Without the lock there was no access to the system library, so it is not cached; a refused authorization still pops up only once.
    pendingKey.catch((error) => {
      if (!lockAcquired && cache.get(filePath) === pendingKey) cache.delete(filePath);
      // Failures inside the lock all carry a diagnostic; a failure to get the lock keeps the original error (the caller judges by the lock timeout error code), and only notifies.
      if (!options.keyStore)
        notifyKeyFailure(diagnosticOf(error) ?? { stage: "lock", ...nativeErrorCodes(error) });
      // Only failures inside the lock that were cached are handled: a failure to get the lock is not cached, and the next request reloads.
      // It must not reset within this request: the request may come from a Host that holds the credential file lock, and taking the file lock here would deadlock.
      const diagnostic = diagnosticOf(error);
      const fallback = privateFileKeyFallback;
      if (fallback && lockAcquired && diagnostic && RESET_STAGES.has(diagnostic.stage)) {
        void resetBoundCredentialStore({
          filePath,
          cache,
          failed: pendingKey,
          diagnostic,
          isManagedSecretValid: () =>
            resolveManagedSecret({ filePath, env: {} }, true).then(
              (value) => value !== undefined,
              () => false,
            ),
        }).then((event) => {
          try {
            fallback.onReset?.(event);
          } catch {
            /* The observer is for logging only; an exception must not change the credential result. */
          }
        });
      }
    });
    return pendingKey;
  };
  return {
    async initialize() {
      await getKey(true);
    },
    needsMigration: (value) => !value.startsWith(SYSTEM_PREFIX),
    async shareKeyWithCopiedCredentials(targetFilePath, targetKeyStore) {
      // Reason for the fix (ZCT-2120723935487688704): system entries are distinguished by credential file path, and switching the data storage path
      // copies only credentials.json and credential-source; the new root has no entry and the source is pinned to os,
      // so after startup it can neither decrypt the original credentials nor generate a new key, and the user is logged out and cannot log in again.
      // Here the key owner registers the same key at the target path, so the ciphertext and fingerprint need no rewrite.
      const target = resolve(targetFilePath);
      if (target === filePath) return;
      const [sourcePrints, targetPrints, sourcePinned, targetPinned] = await Promise.all([
        readOsKeyFingerprints(filePath),
        readOsKeyFingerprints(target),
        isOsSourcePinned(filePath),
        isOsSourcePinned(target),
      ]);
      // The key the target entry must satisfy: when the target has os ciphertext from this directory it must be the key that generated it; null means any valid entry.
      let requiredFingerprint: string | null;
      if (targetPrints.size === 1) {
        const [fingerprint] = targetPrints;
        // The ciphertext does not come from this directory (the target's own credentials were not overwritten): no data depends on this directory's key.
        if (!fingerprint || !sourcePrints.has(fingerprint)) return;
        requiredFingerprint = fingerprint;
      } else if (targetPrints.size === 0 && targetPinned && sourcePinned) {
        // Reason for the fix (review): the source is pinned to os but there is no os ciphertext (after deleting everything having used only an API Key, after aborting following a probe written before CLI login,
        // after restoring the credential store); the copy carries credential-source to the new root; when the new root has no entry,
        // getKey refuses to generate a new key on the grounds of "key lost", and logging in again fails. The marker depends on "the target path has an entry",
        // not on any specific key. When the source is not pinned, the target marker was not brought by this copy, and by the principle below it is not handled.
        requiredFingerprint = null;
      } else {
        // Never built a key, a managed key, etc.: the system library is not accessed and this directory's key is not loaded; loading on an empty directory fails and
        // is cached until the process exits, blocking the first login afterwards.
        return;
      }
      const targetStore = targetKeyStore ?? systemKeyStore(target);
      // Reason for the fix (review): an affected root (missing its own entry after the 3.18.0 switch) being remedied per spec by switching back to the original path,
      // the directory bound by Main has no key; loading this directory's key first would fail and abort the switch, trapping the user in the affected root.
      // The switch only needs to ensure the target entry can decrypt the target ciphertext: when the target entry fingerprint already matches it succeeds directly, without loading this directory's key.
      const registered = await targetStore.get().catch(() => {
        throw unavailable();
      });
      const registeredFingerprint = registered === null ? null : encodedKeyFingerprint(registered);
      if (
        registeredFingerprint !== null &&
        (requiredFingerprint === null || registeredFingerprint === requiredFingerprint)
      )
        return;
      const { key, source } = await getKey(false);
      if (
        source !== "os" ||
        (requiredFingerprint !== null && keyFingerprint(key) !== requiredFingerprint)
      )
        return;
      const encoded = key.toString("base64url");
      // Uses the same target keyring lock as getKey, to avoid racing with the first creation on the target path.
      await withFileLock(`${target}.keyring`, async () => {
        try {
          const existing = await targetStore.get();
          if (existing === encoded) return;
          // When the target path already has a different key, data may still depend on it and it cannot be overwritten; it fails explicitly so the caller aborts the switch.
          if (existing !== null) throw unavailable();
          await targetStore.set(encoded);
          if ((await targetStore.get()) !== encoded) throw unavailable();
        } catch {
          throw unavailable();
        }
      });
    },
    async encrypt(value) {
      const { key, source } = await getKey(true);
      const fingerprint = keyFingerprint(key);
      return `${SYSTEM_PREFIX}${source}:${fingerprint}:${seal(value, key)}`;
    },
    async decrypt(value) {
      if (!value.startsWith(SYSTEM_PREFIX)) {
        if (value.startsWith("enc:") && !value.startsWith(LEGACY_PREFIX)) throw decryptError();
        const { legacySecret } = await getKey(true);
        return createLegacyCredentialCipher({
          ...env,
          SPARK_CREDENTIAL_SECRET: legacySecret,
        }).decrypt(value);
      }
      const parts = value.slice(SYSTEM_PREFIX.length).split(":");
      if (
        parts.length !== 3 ||
        !parts[0] ||
        !parts[1] ||
        !parts[2] ||
        !["os", "env"].includes(parts[0]) ||
        !/^[a-f0-9]{24}$/.test(parts[1])
      )
        throw decryptError();
      const { key, source } = await getKey(false);
      if (parts[0] !== source) throw unavailable();
      if (keyFingerprint(key) !== parts[1]) throw unavailable();
      return open(parts[2], key);
    },
  };
}

/** Desktop explicitly requests remote preparation; the random key is generated only on the target machine and must not be returned with the connection result. */
export async function prepareServerCredentialStorage(
  options: Pick<SystemCredentialCipherOptions, "filePath" | "env">,
): Promise<void> {
  const env = options.env ?? process.env;
  if (env.SPARK_CREDENTIAL_SECRET || env.SPARK_CREDENTIAL_SECRET_FILE) return;
  const filePath = resolve(options.filePath);
  // Keeps the same lock order as the migration, to avoid mutual blocking when the migration holds the credential lock and waits for the key lock.
  await withFileLock(filePath, () =>
    withFileLock(`${filePath}.keyring`, () => prepareCredentialSecretLocked(filePath)),
  );
}

/** The caller must already hold the locks in the order "credential file lock -> key lock" and have no explicit key config. */
export async function prepareCredentialSecretLocked(filePath: string): Promise<void> {
  const secretPath = join(dirname(filePath), "credential-secret");
  const existing = await lstat(secretPath).catch((error) => {
    if ((error as { code?: string }).code === "ENOENT") return null;
    throw error;
  });
  if (existing) return;
  const pinnedSource = await readFile(
    join(dirname(filePath), CREDENTIAL_SOURCE_FILE),
    "utf8",
  ).catch((error) => {
    if ((error as { code?: string }).code === "ENOENT") return null;
    throw error;
  });
  if (pinnedSource !== null) {
    if (pinnedSource !== OS_SOURCE_MARKER) throw unavailable();
    return;
  }
  const raw = await readFile(filePath, "utf8").catch((error) => {
    if ((error as { code?: string }).code === "ENOENT") return "";
    throw error;
  });
  // Existing v2 data means an independent key source already exists. When the key is lost, a replacement must not be generated and the source must not be switched.
  if (raw.includes(SYSTEM_PREFIX)) return;
  await publishPrivateSecretFile(secretPath);
}

/**
 * Writes the credential container; the caller must hold the credential file lock.
 *
 * Cause of the bug: after the auto reset deletes credential-source, a standalone CLI in the same directory may still cache the old system key and write
 * enc:v2:os; getKey prefers the system library when it sees os ciphertext, and Desktop fails again on next start and clears again.
 * The fix: a newly produced os ciphertext (whose value is absent from the current record on disk) requires the source to still be pinned to os, otherwise the
 * write is rejected; the reset advanced the recovery generation, and that process re-resolves the source by the file rules after re-checking the generation on its next request.
 * Values already on disk are not checked (older versions before the marker existed may have left os ciphertext without a marker); env ciphertext is not checked
 * (the explicit key of a same-machine Server may write into a shared store already pinned to os).
 *
 * Whether a new os ciphertext comes from the old key before the reset is not judged here: before encrypting, the writer claims a generation with withCredentialGeneration,
 * and the generation barrier inside the lock rejects writes that span a reset (encryption may finish in another process, which is unknowable here).
 */
export async function writeCredentialRecordLocked(
  filePath: string,
  record: Readonly<Record<string, string>>,
): Promise<void> {
  const osValues = Object.values(record).filter((value) => value.startsWith(OS_CIPHERTEXT_PREFIX));
  if (osValues.length > 0 && !(await isOsSourcePinned(resolve(filePath)))) {
    const existing = new Set(recordValues(await readOptionalBytes(filePath)));
    if (osValues.some((value) => !existing.has(value))) throw unavailable();
  }
  await atomicWritePrivateTextFile(filePath, `${JSON.stringify(record, null, 2)}\n`);
}

/** The caller must hold the keyring lock and confirm the directory is not bound to a source; an existing file is never overwritten. */
async function publishPrivateSecretFile(secretPath: string): Promise<void> {
  const temporary = `${secretPath}.${process.pid}.${randomBytes(12).toString("hex")}.tmp`;
  try {
    await writeFile(temporary, randomBytes(KEY_BYTES).toString("base64url"), {
      mode: 0o600,
      flag: "wx",
    });
    // Write it fully first, then publish exclusively; rename would overwrite another creator, and writing straight to the target would expose half a key.
    await link(temporary, secretPath).catch((error) => {
      if ((error as { code?: string }).code !== "EEXIST") throw error;
    });
  } finally {
    await rm(temporary, { force: true });
  }
}

/** The Server has no interactive shell; it reads the persistent private file, and the preparation action is explicitly the startup command's responsibility. */
export async function createLegacyServerCredentialCipher(
  options: Pick<SystemCredentialCipherOptions, "filePath" | "env">,
): Promise<CredentialCipher> {
  return await withFileLock(options.filePath, async () => {
    const raw = await readFile(options.filePath, "utf8").catch((error) => {
      if ((error as { code?: string }).code === "ENOENT") return "";
      throw error;
    });
    // The old Supervisor may automatically pull the old Core back; before the handoff it must not write new ciphertext it does not recognize.
    if (raw.includes(SYSTEM_PREFIX)) throw unavailable();
    const env = options.env ?? process.env;
    const secret = await resolveManagedSecret(options, true);
    const keys = legacyKeyCandidates({ ...env, SPARK_CREDENTIAL_SECRET: secret });
    let values: string[] = [];
    try {
      values = Object.values(JSON.parse(raw || "{}")).filter(
        (value): value is string => typeof value === "string" && value.startsWith(LEGACY_PREFIX),
      );
    } catch {
      /* A corrupted container is still handled by the existing Store recovery path. */
    }
    // The random file may have just been prepared for an upgrade. Keep using the authenticated historical key, and do not make the old Core lose read access early.
    const writeKey =
      keys.find((key) =>
        values.some((value) => {
          try {
            open(value.slice(LEGACY_PREFIX.length), key);
            return true;
          } catch {
            return false;
          }
        }),
      ) ??
      (env.SPARK_CREDENTIAL_SECRET || env.SPARK_CREDENTIAL_SECRET_FILE
        ? keys[0]!
        : legacyKeyCandidates(env)[0]!);
    const cipher = createLegacyCipher(keys, writeKey);
    return {
      ...cipher,
      decrypt(value: string) {
        if (value.startsWith(SYSTEM_PREFIX)) throw unavailable();
        return cipher.decrypt(value);
      },
    };
  });
}

export async function createServerCredentialCipher(
  options: SystemCredentialCipherOptions,
): Promise<SystemCredentialCipher> {
  const env = options.env ?? process.env;
  const defaultFile = join(dirname(resolve(options.filePath)), "credential-secret");
  try {
    const cipher = createSystemCredentialCipher({ ...options, env });
    await cipher.initialize();
    return cipher;
  } catch (error) {
    // The first sentence keeps the operating method, so that the Supervisor's bounded error summary and the Desktop connection details can still show it.
    throw Object.assign(
      new Error(
        `Remote credential storage unavailable. Restore or create the correct private (0600), 32–4096 byte credential-secret file in the remote ZCode config directory (${dirname(defaultFile)}), then reconnect. Or configure SPARK_CREDENTIAL_SECRET_FILE before starting the remote service. Existing encrypted data requires its original key.`,
        { cause: error },
      ),
      { code: "CREDENTIAL_SECURE_STORAGE_UNAVAILABLE" },
    );
  }
}

/** The caller must read, migrate and write inside the existing file lock; it does not modify the passed object, and a failure leaves no half migration. */
export async function migrateCredentialRecord(
  record: Readonly<Record<string, string>>,
  cipher: CredentialCipher,
): Promise<Record<string, string> | null> {
  const needsMigration = cipher.needsMigration;
  if (!needsMigration) return null;
  if (!Object.values(record).some((value) => needsMigration(value))) return null;
  // A mixed old/new container first verifies the key source of the existing new format; it must not migrate halfway and only then find the original key unusable.
  for (const value of Object.values(record)) {
    if (needsMigration(value)) continue;
    try {
      await cipher.decrypt(value);
    } catch (error) {
      if ((error as { code?: unknown })?.code !== CREDENTIAL_DECRYPT_ERROR_CODE) throw error;
    }
  }
  const next = { ...record };
  let changed = false;
  for (const [key, value] of Object.entries(record)) {
    if (!needsMigration(value)) continue;
    let plain: string;
    try {
      plain = await cipher.decrypt(value);
    } catch (error) {
      if ((error as { code?: unknown })?.code === CREDENTIAL_DECRYPT_ERROR_CODE) continue;
      throw error;
    }
    next[key] = await cipher.encrypt(plain);
    changed = true;
  }
  return changed ? next : null;
}
