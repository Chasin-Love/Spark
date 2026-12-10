import { randomUUID } from "node:crypto";
import { chmod, lstat, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { migrateSubagentMarkdownProvider } from "../subagent-markdown-selection.js";
import { importSubagentStateSelections } from "../subagent-state-migration.js";
import { withFileLock } from "./privateFilePersistence.js";

export interface SubagentMarkdownMigrationResult {
  migrated: string[];
  failures: Array<{ path: string; error: unknown }>;
}

/** The shared atomic import boundary: old JSON fields are interpreted only here, and after it is persisted the reader reads only current fields. */
export async function migrateSubagentStateFile(path: string): Promise<void> {
  try {
    await migrateFile(path, (original) => {
      const parsed: unknown = JSON.parse(original);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return original;
      const next = importSubagentStateSelections(parsed as Record<string, unknown>);
      return JSON.stringify(next) === JSON.stringify(parsed)
        ? original
        : JSON.stringify(next, null, 2);
    });
  } catch (error) {
    // A corrupted file keeps the existing empty-override semantics and does not overwrite the original; an IO error does not pose as a successful migration.
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
}

async function migrateFile(
  path: string,
  transform: (original: string) => string,
): Promise<boolean> {
  const info = await lstat(path);
  if (!info.isFile()) return false;
  return withFileLock(path, async () => {
    const before = await lstat(path);
    if (!before.isFile() || (before.mode & 0o222) === 0) return false;
    const original = await readFile(path, "utf8");
    const next = transform(original);
    if (next === original) return false;
    const directory = dirname(path);
    const physicalDirectory = await realpath(directory);
    const temp = join(directory, `.${basename(path)}.${randomUUID()}.tmp`);
    try {
      await writeFile(temp, next, { flag: "wx", mode: before.mode & 0o777 });
      await chmod(temp, before.mode & 0o777);
      // An external editor does not hold the app lock: before writing, compare the original text and the file identity, so a concurrent modification is not overwritten.
      const current = await lstat(path);
      if (
        !current.isFile() ||
        current.ino !== before.ino ||
        current.dev !== before.dev ||
        (await realpath(directory)) !== physicalDirectory ||
        (await readFile(path, "utf8")) !== original
      ) {
        throw new Error("Subagent file changed during migration");
      }
      await rename(temp, path);
      return true;
    } finally {
      await rm(temp, { force: true });
    }
  });
}

/** The caller passes only the user agents root directory of its own environment; project/plugin must not enter the auto-write entry. */
export async function migrateUserSubagentMarkdown(
  userRoot: string,
): Promise<SubagentMarkdownMigrationResult> {
  const result: SubagentMarkdownMigrationResult = { migrated: [], failures: [] };
  try {
    // Do not follow a link inside the user directory to write into a project/plugin or other directory.
    const rootStat = await lstat(userRoot);
    if (!rootStat.isDirectory()) return result;
    // The old migration recursively scanned the historical CLI install directory, slowing workspace cold start.
    // Consistent with the custom Agent loading scope, only files directly in the root directory are checked, without entering subdirectories.
    for (const entry of await readdir(userRoot, { withFileTypes: true })) {
      if (!entry.isFile() || !/\.(md|markdown)$/iu.test(entry.name)) continue;
      const path = join(userRoot, entry.name);
      try {
        if (await migrateFile(path, migrateSubagentMarkdownProvider)) result.migrated.push(path);
      } catch (error) {
        result.failures.push({ path, error });
      }
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      result.failures.push({ path: userRoot, error });
  }
  return result;
}
