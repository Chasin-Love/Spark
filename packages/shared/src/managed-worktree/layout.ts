// The managed worktree directory layout (docs/git/worktree.md section 5.3).
// Only pure path computation; "is it really a managed worktree" must additionally pass the git worktree list and .git back link checks,
// done by the caller (Git service / Trust identity resolver).
import { basename, isAbsolute, join, relative, sep } from "node:path";

/** The path segments of the managed root directory relative to the data root directory: <dataBaseDir>/.spark/worktrees. */
export const MANAGED_WORKTREE_HOME_SEGMENTS = [".spark", "worktrees"] as const;

/** The bucket is 4 lowercase hex digits; the number of digits also controls the Windows path length. */
export const MANAGED_WORKTREE_BUCKET_LENGTH = 4;
const BUCKET_PATTERN = /^[0-9a-f]{4}$/;

/** A marker file that keeps Spotlight on macOS from indexing the managed root directory. */
export const MANAGED_WORKTREE_SPOTLIGHT_MARKER = ".metadata_never_index";

export interface ManagedWorktreePathParts {
  managedRoot: string;
  bucket: string;
  /** The worktree directory name (= the source repository basename). */
  name: string;
  /** <managedRoot>/<bucket>/<name> */
  worktreeRoot: string;
  /** The part of the input path relative to worktreeRoot; an empty string when the input is the root directory itself. */
  relativePath: string;
}

export function resolveManagedWorktreeRoot(dataBaseDir: string): string {
  return join(dataBaseDir, ...MANAGED_WORKTREE_HOME_SEGMENTS);
}

export function isManagedWorktreeBucket(value: string): boolean {
  return BUCKET_PATTERN.test(value);
}

/**
 * Judges whether two normalized absolute paths point to the same place. path.relative compares case-insensitively on win32,
 * so drive letter / case differences on Windows need no hand-written handling.
 */
export function isSamePath(left: string, right: string): boolean {
  return relative(left, right) === "";
}

/** Whether candidate is inside parent (including equal). */
export function isPathInside(parent: string, candidate: string): boolean {
  const rel = relative(parent, candidate);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

/**
 * Parses <managedRoot>/<bucket>/<name>[/<relativePath>]. Returns null when it does not fit the two-level layout.
 * The caller should first run realpath on managedRoot and candidatePath, to avoid a symlink bypass.
 */
export function parseManagedWorktreePath(
  managedRoot: string,
  candidatePath: string,
): ManagedWorktreePathParts | null {
  if (!isPathInside(managedRoot, candidatePath)) return null;
  const rel = relative(managedRoot, candidatePath);
  if (rel === "") return null;
  const segments = rel.split(sep).filter((segment) => segment.length > 0);
  const [bucket, name, ...rest] = segments;
  if (!bucket || !name || !isManagedWorktreeBucket(bucket)) return null;
  return {
    managedRoot,
    bucket,
    name,
    worktreeRoot: join(managedRoot, bucket, name),
    relativePath: rest.join(sep),
  };
}

/** The worktree directory name takes the basename of the source repository toplevel. */
export function managedWorktreeDirectoryName(sourceRoot: string): string {
  return basename(sourceRoot);
}

/**
 * The additional directory candidates of a worktree task (docs/git/worktree.md section 2.1): a root located inside the source repository maps to the corresponding
 * path in the worktree, other roots are kept as is, and cwd itself is removed. Whether they exist is checked by the caller.
 * Bug guard: the default rule for additional directories is "roots minus cwd", which for a worktree task would hand the source repository itself to the Agent,
 * breaking isolation; so a worktree task must pin it explicitly with this list.
 */
export function mapProjectRootsIntoWorktree(
  roots: readonly string[],
  input: { sourceRoot: string; worktreeRoot: string; cwd: string },
): string[] {
  const mapped = roots.map((root) =>
    isPathInside(input.sourceRoot, root)
      ? join(input.worktreeRoot, relative(input.sourceRoot, root))
      : root,
  );
  return [...new Set(mapped)].filter((path) => !isSamePath(path, input.cwd));
}
