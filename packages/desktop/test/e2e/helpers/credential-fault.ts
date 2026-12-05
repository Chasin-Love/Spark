import { readFile } from "node:fs/promises";
import { atomicWritePrivateTextFile, withFileLock } from "@spark/shared/node";

/** The connection flow also saves credentials during the fault; a whole-file snapshot from before the test start must not overwrite these new values. */
export async function withCredentialFault<T>(
  file: string,
  key: string,
  invalidValue: string,
  operation: () => Promise<T>,
): Promise<T> {
  const previous = await withFileLock(file, async () => {
    const current: Record<string, string> = JSON.parse(await readFile(file, "utf8"));
    const previous = current[key];
    current[key] = invalidValue;
    await atomicWritePrivateTextFile(file, JSON.stringify(current));
    return previous;
  });
  try {
    return await operation();
  } finally {
    await withFileLock(file, async () => {
      const current: Record<string, string> = JSON.parse(await readFile(file, "utf8"));
      if (previous === undefined) delete current[key];
      else current[key] = previous;
      await atomicWritePrivateTextFile(file, JSON.stringify(current));
    });
  }
}
