import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/** The on-disk state of the credential directory: source marker, ciphertext prefix and container read. Shared by key selection and auto reset; contains no key. */
export const SYSTEM_PREFIX = "enc:v2:";
export const OS_CIPHERTEXT_PREFIX = `${SYSTEM_PREFIX}os:`;
export const ENV_CIPHERTEXT_PREFIX = `${SYSTEM_PREFIX}env:`;
/** The source marker in the same directory as the credential file; its content can only be OS_SOURCE_MARKER, and contains no key. */
export const CREDENTIAL_SOURCE_FILE = "credential-source";
export const OS_SOURCE_MARKER = "os\n";

export async function readOptionalBytes(path: string): Promise<Buffer | null> {
  return await readFile(path).catch((error) => {
    if ((error as { code?: string }).code === "ENOENT") return null;
    throw error;
  });
}

/** All values in the credential container; a missing or unparseable file is treated as none (corruption is handled by the existing recovery mechanism). */
export function recordValues(raw: Buffer | null): string[] {
  let record: unknown;
  try {
    record = JSON.parse(raw?.toString("utf8") || "{}");
  } catch {
    return [];
  }
  if (!record || typeof record !== "object" || Array.isArray(record)) return [];
  return Object.values(record).filter((value): value is string => typeof value === "string");
}

/** Whether the credential directory's source is already pinned to os; a missing marker is treated as not pinned, and other read errors are thrown upward. */
export async function isOsSourcePinned(filePath: string): Promise<boolean> {
  const marker = await readFile(join(dirname(filePath), CREDENTIAL_SOURCE_FILE), "utf8").catch(
    (error) => {
      if ((error as { code?: string }).code === "ENOENT") return null;
      throw error;
    },
  );
  return marker === OS_SOURCE_MARKER;
}
