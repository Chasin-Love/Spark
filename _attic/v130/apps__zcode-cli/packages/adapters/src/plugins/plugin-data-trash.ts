import { cp, lstat, mkdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";

/**
 * Spark item 28 (standing trash law): a plugin's persistent DATA folder is never erased outright.
 * It is COPIED to <home>/.spark/v2/trash/plugin-data/<timestamp>-<id>, checked, then removed.
 * If the copy fails this throws and the original stays. Restore = copy it back.
 */
export function defaultPluginDataTrashRoot(): string {
  return join(homedir(), ".spark", "v2", "trash", "plugin-data");
}

export async function movePluginDataToTrash(
  dataDir: string,
  label: string,
  opts: { trashRoot?: string; now?: Date } = {},
): Promise<string> {
  const source = await lstat(dataDir).catch(() => null);
  if (!source) return "";
  const root = opts.trashRoot ?? defaultPluginDataTrashRoot();
  const stamp = (opts.now ?? new Date()).toISOString().replace(/[:.]/g, "-");
  const safe = (label || basename(dataDir)).replace(/[^A-Za-z0-9._-]/g, "_") || "plugin";
  await mkdir(root, { recursive: true });
  let dest = join(root, `${stamp}-${safe}`);
  for (let n = 1; await lstat(dest).then(() => true, () => false); n++) {
    dest = join(root, `${stamp}-${safe}-${n}`);
  }
  await cp(dataDir, dest, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true });
  await lstat(dest);
  await rm(dataDir, { recursive: true, force: true });
  return dest;
}
