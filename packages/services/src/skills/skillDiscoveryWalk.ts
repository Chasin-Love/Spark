import { readdir, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  MAX_SKILL_SCAN_DEPTH,
  SKILL_FILE_NAME,
  shouldWalkSkillDirectoryEntry,
} from "@spark/shared";

// The scan policy comes from @spark/shared, shared by the desktop side (this package) and the agent side (@spark/adapters),
// avoiding the two sides disagreeing on "which directories to enter". It is re-exported here so existing import paths stay unchanged.
export {
  MAX_SKILL_SCAN_DEPTH,
  SKILL_FILE_NAME,
  SKILL_SCAN_EXCLUDED_DIRECTORY_NAMES,
  shouldWalkSkillDirectoryEntry,
} from "@spark/shared";

export interface WalkSkillMarkdownOptions {
  /** Callback when readdir / stat fails; if not passed, the directory is skipped silently and the caller collects diagnostics as needed. */
  onError?: (path: string, error: unknown) => void;
  /** A plugin skill is an independent entry and no longer implicitly traverses its auxiliary directories. */
  stopAtSkill?: boolean;
}

/**
 * Depth-first traversal from the root directory, producing the absolute path of every SKILL.md.
 *
 * Constrained by the scan policy of @spark/shared:
 * - skip content directories such as node_modules and dot directories (except .system);
 * - limit the max depth (MAX_SKILL_SCAN_DEPTH) as a backstop brake for overly deep directory chains;
 * - dedupe by realpath only for symlinked directories, avoiding duplicates or infinite scans from Windows junctions / cycles,
 *   and ordinary directory trees do not form cycles, so no extra realpath is done on the hot path.
 *
 */
export async function* walkSkillMarkdownPaths(
  rootPath: string,
  options: WalkSkillMarkdownOptions = {},
): AsyncGenerator<string> {
  const stack: Array<{ dir: string; depth: number }> = [{ dir: rootPath, depth: 0 }];
  const visitedSymlinkTargets = new Set<string>();

  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) {
      continue;
    }
    const { dir, depth } = current;

    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      options.onError?.(dir, error);
      continue;
    }

    let hasSkillFile = false;
    const childDirectories: string[] = [];
    const childSymlinks: string[] = [];
    for (const entry of entries) {
      // An ordinary file, or a symlink pointing to a file, named SKILL.md is treated as a skill definition.
      if (entry.name === SKILL_FILE_NAME && !entry.isDirectory()) {
        hasSkillFile = true;
        continue;
      }
      if (!shouldWalkSkillDirectoryEntry(entry.name)) {
        continue;
      }
      const entryPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        childDirectories.push(entryPath);
      } else if (entry.isSymbolicLink()) {
        childSymlinks.push(entryPath);
      }
    }

    if (hasSkillFile) {
      yield join(dir, SKILL_FILE_NAME);
      // Consistent with the Agent's single-skill boundary, sub-skills must be declared separately, so the page does not list skills that cannot be loaded.
      if (options.stopAtSkill) continue;
    }

    if (depth >= MAX_SKILL_SCAN_DEPTH) {
      continue;
    }

    for (const childDirectory of childDirectories) {
      stack.push({ dir: childDirectory, depth: depth + 1 });
    }

    // Symlinked directory: first confirm it points to a directory, then dedupe by realpath, avoiding junction / cycle duplicates or infinite scans.
    for (const childSymlink of childSymlinks) {
      let targetStat;
      try {
        targetStat = await stat(childSymlink);
      } catch (error) {
        options.onError?.(childSymlink, error);
        continue;
      }
      if (!targetStat.isDirectory()) {
        continue;
      }
      const canonical = await realpath(childSymlink).catch(() => childSymlink);
      if (visitedSymlinkTargets.has(canonical)) {
        continue;
      }
      visitedSymlinkTargets.add(canonical);
      stack.push({ dir: childSymlink, depth: depth + 1 });
    }
  }
}
