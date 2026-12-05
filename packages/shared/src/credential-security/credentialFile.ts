import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { withFileLock } from "../node/privateFilePersistence.js";
import {
  prepareCredentialSecretLocked,
  prepareServerCredentialStorage,
} from "./systemCredentialCipher.js";

/**
 * Process assembly: when Source Server Core uses its own credential store, the absolute path of the credential file is written, and the Agent launched by Core inherits it.
 * Not user config; Desktop does not set it.
 */
export const SPARK_CREDENTIALS_FILE_ENV = "SPARK_CREDENTIALS_FILE";

const OS_SYSTEM_PREFIX = "enc:v2:os:";
const ENV_SYSTEM_PREFIX = "enc:v2:env:";

/** Reads the process-assembled credential file; an empty value is treated as unset, and a non-absolute path fails directly, not resolved by cwd. */
export function readAssignedCredentialsFile(
  env: Readonly<Record<string, string | undefined>>,
): string | undefined {
  const value = env[SPARK_CREDENTIALS_FILE_ENV]?.trim();
  if (!value) return undefined;
  if (!isAbsolute(value)) {
    throw new Error(`${SPARK_CREDENTIALS_FILE_ENV} must be an absolute file path`);
  }
  return value;
}

interface ServerCredentialFileOptions {
  /** The `<dataBaseDir>/.spark/v2/credentials.json` shared with the local Desktop. */
  sharedFilePath: string;
  /** The Server's own credential file; the existence of its directory means the own store is already in use, and the key in it is ready. */
  serverFilePath: string;
}

/**
 * Cause of the bug (review): the original implementation swallowed all stat errors, and an already isolated Server hitting EACCES/EIO or that path being occupied by an
 * ordinary file was treated as "not isolated", and Core silently switched to the shared store, going to access the Desktop's system store entry, or reporting a credential error that
 * masked the original fault. Only ENOENT means it does not exist; other errors and non-directories are thrown upward, blocking the switch of credential store.
 */
async function isDirectory(path: string): Promise<boolean> {
  const metadata = await stat(path).catch((error) => {
    if ((error as { code?: string }).code === "ENOENT") return null;
    throw error;
  });
  if (!metadata) return false;
  if (!metadata.isDirectory()) {
    throw Object.assign(new Error(`Server credential path is not a directory: ${path}`), {
      code: "ENOTDIR",
    });
  }
  return true;
}

async function readOptionalText(path: string): Promise<string | null> {
  return await readFile(path, "utf8").catch((error) => {
    if ((error as { code?: string }).code === "ENOENT") return null;
    throw error;
  });
}

/**
 * At Core startup it only reads to decide which credential file the Server uses, and does not create directories or keys; the preparation action is the startup command's responsibility.
 */
export async function resolveServerCredentialFile(
  options: ServerCredentialFileOptions,
): Promise<string> {
  const serverFilePath = resolve(options.serverFilePath);
  return (await isDirectory(dirname(serverFilePath)))
    ? serverFilePath
    : resolve(options.sharedFilePath);
}

/**
 * Cause of the bug (review): the original implementation created its own directory first, and published the key after releasing the lock. If interrupted or publishing failed between the two steps,
 * a Core launched by the service (`serve --daemon`, without the prepare parameter) would pick the keyless own store, and when the system store is available
 * create an OS key and pin the source, after which later preparation would no longer generate a file key. The fix: publish credential-secret in a sibling private temporary directory,
 * then rename it as a whole into the own directory, so that "directory exists" and "key ready" hold at the same time.
 * The caller must hold the shared store's credential lock -> key lock.
 */
async function publishServerCredentialDir(serverDir: string): Promise<void> {
  const staging = `${serverDir}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  await mkdir(dirname(serverDir), { recursive: true });
  await mkdir(staging, { mode: 0o700 });
  try {
    // Only this process knows the temporary directory, so there is no need to take a lock on the credential file in it.
    await prepareCredentialSecretLocked(join(staging, "credentials.json"));
    await rename(staging, serverDir);
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}

/**
 * A preparation command initiated by Desktop: decides which credential file the Server uses and prepares its key, returning that file.
 *
 * Cause of the bug (ZCT-2120452663971209216): Source Server and the same-machine Desktop share
 * `~/.spark/v2/credentials.json`. After Desktop pins it to the OS source, the Server process cannot get the Desktop's
 * system key: under the old Supervisor the candidate Core rejects an existing v2 by the compatibility rule, so the online update necessarily fails and rolls back; a Core under the new
 * Supervisor can only reach the system store entry that Desktop created from an SSH/background process, which is likewise unusable.
 * The fix: when the shared store is already pinned to the OS source, the Server uses the credential file and credential-secret in its own directory,
 * and does not read or write the shared store. The decision and the original key preparation complete within the same set of shared locks, so Desktop cannot pin the source in between;
 * once the own directory is created it is the only source of truth, and does not fall back with later Desktop state.
 */
export async function prepareServerCredentialFile(
  options: ServerCredentialFileOptions & {
    env?: Readonly<Record<string, string | undefined>>;
  },
): Promise<string> {
  const env = options.env ?? process.env;
  const sharedFilePath = resolve(options.sharedFilePath);
  const serverFilePath = resolve(options.serverFilePath);
  const serverDir = dirname(serverFilePath);
  if (!(await isDirectory(serverDir))) {
    const managedSecret = Boolean(env.SPARK_CREDENTIAL_SECRET || env.SPARK_CREDENTIAL_SECRET_FILE);
    // The lock order is the same as prepareServerCredentialStorage: credential file lock -> key lock.
    const useServerFile = await withFileLock(sharedFilePath, () =>
      withFileLock(`${sharedFilePath}.keyring`, async () => {
        // When concurrent preparations all see "does not exist" outside the lock, the later one reuses the already published directory inside the lock.
        if (await isDirectory(serverDir)) return true;
        const pinnedSource = await readOptionalText(
          join(dirname(sharedFilePath), "credential-source"),
        );
        const raw = (await readOptionalText(sharedFilePath)) ?? "";
        // Cause of the bug (review): an explicit key takes priority over the OS marker, and the Server can read the v2:env entries it wrote itself in the shared store;
        // switching to an empty own store at that point would invalidate non-allowlist credentials. An existing v2 in the shared store means the host already runs an owner of
        // >=3.18, so there is no problem of an old candidate Core rejecting v2, and the shared store is therefore kept.
        const readableByManagedSecret = managedSecret && raw.includes(ENV_SYSTEM_PREFIX);
        if (
          (pinnedSource === "os\n" || raw.includes(OS_SYSTEM_PREFIX)) &&
          !readableByManagedSecret
        ) {
          await publishServerCredentialDir(serverDir);
          return true;
        }
        if (!managedSecret) await prepareCredentialSecretLocked(sharedFilePath);
        return false;
      }),
    );
    return useServerFile ? serverFilePath : sharedFilePath;
  }
  await prepareServerCredentialStorage({ filePath: serverFilePath, env });
  return serverFilePath;
}
