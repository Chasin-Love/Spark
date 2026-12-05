import { cp, lstat, mkdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";

/**
 * Spark item 27: deleting a skill never erases it. The folder (or symlink) is COPIED to
 * <home>/.spark/v2/trash/skills/<timestamp>-<name>, checked, and only then removed from its place.
 * If the copy fails, this throws and the original is left untouched. Restore = copy it back.
 */
export function defaultSkillTrashRoot(): string {
  return join(homedir(), ".spark", "v2", "trash", "skills");
}

export async function moveSkillToTrash(
  entryPath: string,
  opts: { trashRoot?: string; now?: Date } = {},
): Promise<string> {
  const root = opts.trashRoot ?? defaultSkillTrashRoot();
  const now = opts.now ?? new Date();
  const safeName = basename(entryPath).replace(/[^A-Za-z0-9._-]/g, "_") || "skill";
  await mkdir(root, { recursive: true });
  let dest = join(root, `${now.toISOString().replace(/[:.]/g, "-")}-${safeName}`);
  for (let n = 1; ; n++) {
    try {
      await lstat(dest);
      dest = join(root, `${now.toISOString().replace(/[:.]/g, "-")}-${safeName}-${n}`);
    } catch {
      break;
    }
  }
  const source = await lstat(entryPath).catch(() => null);
  if (!source) return "";
  await cp(entryPath, dest, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true });
  await lstat(dest); // throws if the copy is not there
  await rm(entryPath, { recursive: true, force: true });
  return dest;
}
