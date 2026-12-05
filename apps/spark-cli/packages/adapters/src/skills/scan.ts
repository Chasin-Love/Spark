import type { Dirent } from "node:fs";
// ============================================================
// Skill-root scan rules (shared implementation)
// ============================================================

// A manifest's skills entry can point to a single skill directory or to one level of skill collections.
// When the plugin root contains a SKILL.md only the root skill loads; otherwise one level of subdirectories is scanned;
// user-level and project-level roots still recognize both the root skill and one level of sub-skills.
// Plugin discovery and the skill adapter share the same async implementation, keeping scan depth and symlink rules consistent.
//
// Error contract: only "routine absence" is swallowed: a missing path (ENOENT) or non-directory returns an empty array; other errors
// (such as EACCES permission, EMFILE) must throw upward, letting the caller decide between a skill_scan_failed diagnostic and
// graceful degradation. The outer catch must not swallow every error: permission errors would degrade to silent empty, making skill_scan_failed
// diagnostics dead code and reintroducing a silent failure path.
//
// Trust boundary: plugin-scope content is untrusted; symlinks (including Windows
// junctions: Dirent.isSymbolicLink/lstat returns true for both) can point to any
// directory or file outside the plugin root (directory-level skills/evil-link -> ../../outside, file-level SKILL.md -> ~/.aws/
// credentials). Realpath containment was tried, but the boundary spread along the data flow as an optional parameter, and every
// file touch point had to remember to validate (file-level links, cross-drive relative predicates, the manifest-failure fallback all became
// gaps). It converged to one rule: plugin scans never follow symlinks: the root itself, subdirectory candidates, and
// SKILL.md files, all three granularities, reject links (rejection means no escape; no need to judge where a link points).
// User-level skill roots (symlink import under ~/.spark/skills is a supported feature) keep the default follow.

import { lstat, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { SKILL_FILE_NAME, shouldWalkSkillDirectoryEntry } from "@spark/shared";

export interface ScanSkillFilesOptions {
  /**
   * Whether to follow symlinks (directory-level and file-level), default true (symlink import from user-level skill roots
   * is a supported feature). Plugin-scope scans must pass false: a link can point outside the plugin root, and rejecting the
   * link rejects the escape, with no realpath judgment of the target.
   */
  followSymbolicLinks?: boolean;
  /** Stops when the plugin entry itself is a skill, without probing its auxiliary directories.*/
  stopAtSkill?: boolean;
  readDirectory?: (path: string) => Promise<Dirent[]>;
  observe?: (path: string) => Promise<"file" | "directory" | "other" | "missing">;
}

/**
 * All genuinely existing SKILL.md absolute paths under the root (including the root itself).
 * Returns an empty array when the root is missing or not a directory; other errors during the scan (EACCES etc.) throw upward.
 */
export async function scanSkillFilesUnderRoot(
  rootPath: string,
  options: ScanSkillFilesOptions = {},
): Promise<string[]> {
  const followSymlinks = options.followSymbolicLinks ?? true;
  // When the root itself is a link (including a junction), the plugin scan judges it empty directly.
  if (!followSymlinks && (await isSymbolicLink(rootPath))) return [];

  if ((await pathKind(rootPath, options.observe)) !== "directory") return [];

  const files: string[] = [];
  const own = join(rootPath, SKILL_FILE_NAME);
  // A root without its own SKILL.md is routine; keep scanning one level of subdirectories.
  if (await isLoadableSkillFile(own, followSymlinks, options.observe)) {
    files.push(own);
    // A single skill's auxiliary directories like scripts, agents are not implicit entries, avoiding extra discovery and wasted IO.
    if (options.stopAtSkill) return files;
  }

  const entries = await (options.readDirectory?.(rootPath) ??
    readdir(rootPath, { withFileTypes: true }));
  for (const entry of entries) {
    const walkable = entry.isDirectory() || (followSymlinks && entry.isSymbolicLink());
    if (!walkable) continue;
    if (!shouldWalkSkillDirectoryEntry(entry.name)) continue;
    // A subdirectory hit must verify the file genuinely exists: a category directory (such as skills/engineering/)
    // is not a skill directory, and the composed path does not exist; parseSkill would silently skip it, but the count and
    // the component enumeration both consume this result, so an unverified "nonexistent skill" would be counted in.
    const candidate = join(rootPath, entry.name, SKILL_FILE_NAME);
    if (await isLoadableSkillFile(candidate, followSymlinks, options.observe))
      files.push(candidate);
  }
  return files;
}

/**
 * Loadability judgment for SKILL.md candidates: only real files are collected. With no-follow, symlink files
 * (including junctions) are always rejected: this is the file-level escape defense (SKILL.md -> any external file).
 */
async function isLoadableSkillFile(
  path: string,
  followSymlinks: boolean,
  observe?: ScanSkillFilesOptions["observe"],
): Promise<boolean> {
  if (!followSymlinks && (await isSymbolicLink(path))) return false;
  return (await pathKind(path, observe)) === "file";
}

async function pathKind(path: string, observe: ScanSkillFilesOptions["observe"]) {
  // The material reader already looked up the file type; reuse that fact instead of stat-ing each skill again.
  if (observe) return observe(path);
  const info = await stat(path).catch((error) => {
    throwIfUnexpectedScanError(error);
    return null;
  });
  return info?.isFile() ? "file" : info?.isDirectory() ? "directory" : info ? "other" : "missing";
}

async function isSymbolicLink(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isSymbolicLink();
  } catch {
    return false;
  }
}

/** ENOENT (path missing) is routine during a scan and is swallowed; other errors (EACCES etc.) throw upward.*/
function throwIfUnexpectedScanError(error: unknown): void {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  ) {
    return;
  }
  throw error;
}
