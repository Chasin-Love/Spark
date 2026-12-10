import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { atomicWritePrivateTextFile, withFileLock } from "@spark/shared/node";
import {
  decodeSparkBuiltinRelease,
  serializeSparkBuiltinRelease,
} from "./zcode-builtin-release.js";

export interface MaterializeSparkBuiltinProviderConfigOptions {
  readonly environmentConfigRoot: string;
  readonly content: string;
}

/**
 * Releases the single bundled baseline into the environment directory; upgrades require exiting the old process, and no historical hash copies are kept.
 * Separate from downloaded config, reusing the unified lock and atomic writes so concurrent starts never read half a JSON.
 */
export async function materializeSparkBuiltinProviderConfig(
  options: MaterializeSparkBuiltinProviderConfigOptions,
): Promise<string> {
  const content = `${serializeSparkBuiltinRelease(
    decodeSparkBuiltinRelease(JSON.parse(options.content)),
  )}\n`;
  const filePath = join(
    options.environmentConfigRoot,
    "runtime",
    "provider",
    "bundled",
    "zcode-builtin.json",
  );
  await withFileLock(filePath, async () => {
    if ((await readOptionalFile(filePath)) !== content) {
      await atomicWritePrivateTextFile(filePath, content);
    }
  });
  return filePath;
}

async function readOptionalFile(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, "utf8");
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") return null;
    throw error;
  }
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
