export interface CredentialCipher {
  encrypt(value: string): string | Promise<string>;
  decrypt(value: string): string | Promise<string>;
  needsMigration?(value: string): boolean;
}
export interface SystemCredentialCipher extends CredentialCipher {
  /** The standalone Server verifies the secure backend before opening the service; it does not return the key. */
  initialize(): Promise<void>;
  /**
   * After the data root is copied, ensures that the system entry at the target credential path can satisfy the dependencies copied over; it does not read out the key.
   * When the target os ciphertext has only one fingerprint and it also appears in this directory's files, the entry must be this key; when the target has no os ciphertext
   * but both the target's and this directory's credential-source are os, the entry only needs to exist and be valid; in other cases the system store is not accessed.
   * When the target entry is already satisfied, it succeeds directly without loading this directory's key; when the target entry is missing, this directory's key is registered,
   * and when this directory's key is unavailable or the target has already registered a different key, it is rejected with CREDENTIAL_SECURE_STORAGE_UNAVAILABLE and not overwritten.
   * `targetKeyStore` is only for tests to replace the target entry.
   */
  shareKeyWithCopiedCredentials(
    targetFilePath: string,
    targetKeyStore?: CredentialKeyStore,
  ): Promise<void>;
}
/** Held by the backend only; the system key must not be exposed over RPC. */
export interface CredentialKeyStore {
  get(): Promise<string | null>;
  set(value: string): Promise<void>;
}
export interface SystemCredentialCipherOptions {
  filePath: string;
  env?: Readonly<Record<string, string | undefined>>;
  keyStore?: CredentialKeyStore;
}
/** The observation entry point for when Desktop Main enables the private-file key fallback and auto reset; the callback does not receive keys or credential values. */
export interface PrivateFileKeyFallbackOptions {
  /** `diagnostic` is the reason the system store failed, which triggered the fallback. */
  onFallback?(diagnostic: CredentialKeyFailureDiagnostic): void;
  /** Called once when the auto reset of a bound directory finishes in the background (including give-up and failure). */
  onReset?(event: CredentialStoreResetEvent): void;
}
/**
 * The auto reset result. `reset`: the source binding has been released; `clearedEntries` is the number of entries cleared (0 means only a bad private file
 * with no data dependency was moved away). `skipped`: the re-check under the lock no longer meets the condition. `failed`: IO failed midway through the reset,
 * and the failure cache is kept. The path points only to the backup file, and contains no key or credential value.
 */
export type CredentialStoreResetEvent =
  | {
      status: "reset";
      diagnostic: CredentialKeyFailureDiagnostic;
      clearedEntries: number;
      backupPath?: string;
      movedSecretPath?: string;
    }
  | { status: "skipped"; diagnostic: CredentialKeyFailureDiagnostic }
  | { status: "failed"; diagnostic: CredentialKeyFailureDiagnostic; errorCode?: string };
/**
 * The stages at which the default key load fails: explicit config, source marker, credential file, private key file, loading the native module,
 * reading the entry, writing the entry, read-back after write, bound source but missing entry, entry format, writing the source marker, publishing the fallback file,
 * acquiring the keyring lock.
 */
export type CredentialKeyFailureStage =
  | "config"
  | "source"
  | "file"
  | "managed"
  | "load"
  | "read"
  | "create"
  | "verify"
  | "missing"
  | "invalid"
  | "pin"
  | "fallback"
  | "lock";
/** Controlled diagnostics: contains only the stage and fixed-format error codes, without keys, credential values, paths or native error text. */
export interface CredentialKeyFailureDiagnostic {
  stage: CredentialKeyFailureStage;
  /** Node.js error codes, such as `ENOENT`, `EPERM`, `SPARK_FILE_LOCK_TIMEOUT`. */
  errorCode?: string;
  /** The system error number, such as Windows `8` = `ERROR_NOT_ENOUGH_MEMORY`. */
  osCode?: number;
}
/** A process-level observer; called once for each default key load failure. Exceptions are isolated and do not affect the credential result. */
export type CredentialKeyFailureObserver = (diagnostic: CredentialKeyFailureDiagnostic) => void;
