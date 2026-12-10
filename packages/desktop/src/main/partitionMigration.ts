import { app } from "electron";
import { existsSync, renameSync } from "node:fs";
import { join } from "node:path";

// Batch 5 (B4): the on-disk session partition directories keep their pre-rename
// names until they are moved once. Renaming only the partition string would make
// Chromium create a fresh empty partition and silently log the user out of the
// embedded browser and the embedded plan/rewards pages, so the legacy directory
// is moved to the new name on the first start after the upgrade. The legacy
// names are kept ONLY here, to find data written by older versions.
const PARTITION_DIRECTORY_MIGRATIONS: ReadonlyArray<readonly [string, string]> = [
  ["forge-embedded-browser", "spark-embedded-browser"],
  ["forge-coding-plan", "spark-coding-plan"],
  ["forge-rewards", "spark-rewards"],
];

export function migrateLegacyPartitionDirectories(
  log: (message: string) => void,
): void {
  let partitionsDir: string;
  try {
    partitionsDir = join(app.getPath("sessionData"), "Partitions");
  } catch {
    return;
  }
  for (const [legacyName, currentName] of PARTITION_DIRECTORY_MIGRATIONS) {
    const legacyDir = join(partitionsDir, legacyName);
    const currentDir = join(partitionsDir, currentName);
    try {
      if (!existsSync(legacyDir) || existsSync(currentDir)) continue;
      renameSync(legacyDir, currentDir);
      log(
        `[partition-migration] moved legacy session partition ${legacyName} -> ${currentName}`,
      );
    } catch {
      // On failure the legacy directory stays in place: the new partition starts
      // empty and no old data is deleted.
    }
  }
}
