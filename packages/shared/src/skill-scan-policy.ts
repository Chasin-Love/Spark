// ============================================================
// Skill scan policy (pure, no I/O)
// ============================================================
//
// The shared policy of skill directory scanning, consumed by both @spark/services (desktop recursive scan) and
// @spark/adapters of apps/spark-cli (agent-side single-level scan),
// so the two ends do not disagree on which directories to enter.
//
// It must stay pure logic and introduce no node:* dependency, otherwise it breaks the web bundle.

/** The skill definition file name. */
export const SKILL_FILE_NAME = "SKILL.md";

/**
 * Names of subdirectories skipped directly during the recursive scan of a skill directory.
 *
 * Skipping only directories that start with `.` is not enough:
 * content directories such as `node_modules` would be swallowed whole by the recursion, and on Windows a single
 * `skills.list` grows to 69-256s. No user skills live in these directories, so they are excluded uniformly.
 */
export const SKILL_SCAN_EXCLUDED_DIRECTORY_NAMES: ReadonlySet<string> = new Set([
  "node_modules",
  "dist",
  "build",
  "out",
  "target",
  "vendor",
  "coverage",
  ".cache",
  ".next",
  ".turbo",
  ".venv",
  "__pycache__",
]);

/**
 * The maximum recursion depth of the scan (relative to the scan root, the root itself is 0).
 *
 * Real skill layouts are shallow: `root/<name>/SKILL.md`, and in the grouped case at most
 * `root/<group>/<name>/SKILL.md`. 8 levels leaves ample margin, and also serves as the fallback brake
 * against very deep directory chains formed by symlinks/junctions.
 */
export const MAX_SKILL_SCAN_DEPTH = 8;

/**
 * Under a skill directory (including ~/.spark/skills etc.), subdirectories starting with . are not entered by default,
 * to avoid vendored copies such as .agents/.cursor and symlink mirrors being listed twice;
 * content directories such as node_modules are skipped at the same time.
 */
const SKILL_DISCOVERY_DOT_DIR_ALLOWLIST = new Set([".system"]);

/** Decide whether the recursive scan should enter a subdirectory entry. */
export function shouldWalkSkillDirectoryEntry(entryName: string): boolean {
  if (SKILL_SCAN_EXCLUDED_DIRECTORY_NAMES.has(entryName)) {
    return false;
  }
  if (!entryName.startsWith(".")) {
    return true;
  }
  return SKILL_DISCOVERY_DOT_DIR_ALLOWLIST.has(entryName);
}
