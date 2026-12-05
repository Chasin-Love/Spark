// SWEEP-IGNORE-FILE: this module names both the old and the new names on purpose.
import { existsSync, renameSync } from "node:fs";
import { join } from "node:path";

export type LegacyCompatResult = {
  copiedEnv: string[];
  movedDir: string | null;
  fallbackDir: string | null;
  notes: string[];
};

const KEEP_OLD = new Set(["ZCODE_LOGO_LINES", "ZCODE_MANIFEST_PATH", "ZCODE_PLUGIN_MANIFEST_PATH"]);

/**
 * New name first, old name only if it alone exists.
 * 1. Every old ZCODE_X variable the user set is copied to SPARK_X when SPARK_X is not set.
 * 2. If ~/.zcode exists and ~/.spark does not, the folder is renamed to ~/.spark (same disk, no copy).
 *    If the rename fails, the old folder is used in place and a note says so. Nothing blocks.
 */
export function applyLegacyCompat(env: Record<string, string | undefined>, home: string): LegacyCompatResult {
  const result: LegacyCompatResult = { copiedEnv: [], movedDir: null, fallbackDir: null, notes: [] };
  for (const key of Object.keys(env)) {
    if (!key.startsWith("ZCODE_") || KEEP_OLD.has(key)) continue;
    const next = "SPARK_" + key.slice("ZCODE_".length);
    if (env[next] === undefined && env[key] !== undefined) {
      env[next] = env[key];
      result.copiedEnv.push(next);
    }
  }
  if (env.SPARK_STORAGE_DIR?.trim()) return result;
  const oldDir = join(home, ".zcode");
  const newDir = join(home, ".spark");
  if (existsSync(oldDir) && !existsSync(newDir)) {
    try {
      renameSync(oldDir, newDir);
      result.movedDir = newDir;
      result.notes.push(`Moved ${oldDir} to ${newDir}.`);
    } catch (error) {
      env.SPARK_STORAGE_DIR = oldDir;
      result.fallbackDir = oldDir;
      result.notes.push(`Could not move ${oldDir} to ${newDir} (${(error as Error).message}); using ${oldDir} as it is.`);
    }
  }
  return result;
}
