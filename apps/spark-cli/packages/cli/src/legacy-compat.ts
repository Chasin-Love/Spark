// SWEEP-IGNORE-FILE: this module names both the old and the new names on purpose.
import { existsSync, renameSync } from "node:fs";
import { join } from "node:path";

export type LegacyCompatResult = {
  copiedEnv: string[];
  movedDir: string | null;
  fallbackDir: string | null;
  notes: string[];
};

const KEEP_OLD = new Set(["FORGE_LOGO_LINES", "FORGE_MANIFEST_PATH", "FORGE_PLUGIN_MANIFEST_PATH"]);

/**
 * New name first, old name only if it alone exists.
 * 1. Every old FORGE_X variable the user set is copied to SPARK_X when SPARK_X is not set.
 * 2. If ~/.forge exists and ~/.spark does not, the folder is renamed to ~/.spark (same disk, no copy).
 *    If the rename fails, the old folder is used in place and a note says so. Nothing blocks.
 */
export function applyLegacyCompat(env: Record<string, string | undefined>, home: string): LegacyCompatResult {
  const result: LegacyCompatResult = { copiedEnv: [], movedDir: null, fallbackDir: null, notes: [] };
  for (const key of Object.keys(env)) {
    if (!key.startsWith("FORGE_") || KEEP_OLD.has(key)) continue;
    const next = "SPARK_" + key.slice("FORGE_".length);
    if (env[next] === undefined && env[key] !== undefined) {
      env[next] = env[key];
      result.copiedEnv.push(next);
    }
  }
  if (env.SPARK_STORAGE_DIR?.trim()) return result;
  const oldDir = join(home, ".forge");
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
