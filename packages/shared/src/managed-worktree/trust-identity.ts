// The only resolver of Hook Trust identity (docs/specs/workspace-hook-trust.md D23).
// The CLI snapshot builder and the Host hooksService must call the same implementation, to guarantee digest/identity parity on both sides.
// It covers only local Spark managed worktrees: only if strict validation passes is it normalized to the source repository, and if any step fails it falls back to its own path,
// i.e. "no inheritance", producing no extra authorization.
import { dirname, isAbsolute, join, resolve } from "node:path";
import { remoteWorkspaceTrustIdentity } from "../remote-workspace-identity.js";
import { isSamePath, parseManagedWorktreePath, resolveManagedWorktreeRoot } from "./layout.js";

/** A read-only file port; on the CLI side it is injected by an adapter, and on the Host side adapted with node:fs/promises. */
export interface WorkspaceHookTrustIdentityFs {
  readFile(path: string): Promise<string>;
  realpath(path: string): Promise<string>;
  /** Returning null means the path does not exist. */
  stat(path: string): Promise<{ isFile: boolean; isDirectory: boolean } | null>;
}

export interface ResolveWorkspaceHookTrustIdentityInput {
  workspacePath: string;
  workspaceIdentity?: string;
  /** The data root directory (SPARK_DATA_BASE_DIR first, otherwise homedir); the managed root = <dataBaseDir>/.spark/worktrees. */
  dataBaseDir: string;
}

const GITDIR_PREFIX = "gitdir:";
const WORKTREES_DIRNAME = "worktrees";
const GIT_DIRNAME = ".git";

export async function resolveWorkspaceHookTrustIdentity(
  input: ResolveWorkspaceHookTrustIdentityInput,
  fs: WorkspaceHookTrustIdentityFs,
): Promise<string> {
  const identity = input.workspaceIdentity?.trim();
  // Reason for the fix: the old implementation returned any non-empty identity as is, so a protocol call could pass workspacePath=B, workspaceIdentity=A,
  // and use A's Trust to run B's Hook. A remote identity now keeps the host namespace and takes the execution directory as the path;
  // it does not enter the local and managed worktree branches below, and does not hit the authorization of a local bare path (CR-01).
  const remote = identity ? remoteWorkspaceTrustIdentity(identity, input.workspacePath) : null;
  if (remote) return remote;
  const fallback = input.workspacePath;
  try {
    const mapped = await resolveManagedWorktreeSourcePath(
      input.workspacePath,
      input.dataBaseDir,
      fs,
    );
    return mapped ?? fallback;
  } catch {
    // Any IO exception during validation is handled as "no inheritance" (fail closed to self).
    return fallback;
  }
}

/**
 * A path inside a managed worktree -> the corresponding path in the source repository; returns null when it is not a managed worktree or validation fails.
 * Exposed for Host-side scenarios that need the same judgment (for example Settings showing "inherited from").
 */
export async function resolveManagedWorktreeSourcePath(
  workspacePath: string,
  dataBaseDir: string,
  fs: WorkspaceHookTrustIdentityFs,
): Promise<string | null> {
  const managedRoot = await fs.realpath(resolveManagedWorktreeRoot(dataBaseDir));
  const realWorkspace = await fs.realpath(workspacePath);
  const parts = parseManagedWorktreePath(managedRoot, realWorkspace);
  if (!parts) return null;

  // 1. <worktree root>/.git must be a regular file, with the content gitdir: <common>/worktrees/<id>
  const dotGit = join(parts.worktreeRoot, GIT_DIRNAME);
  const dotGitStat = await fs.stat(dotGit);
  if (!dotGitStat?.isFile) return null;
  const adminDir = await fs.realpath(
    resolveGitPointer(parts.worktreeRoot, await fs.readFile(dotGit), GITDIR_PREFIX),
  );
  const worktreesDir = dirname(adminDir);
  if (!isSamePath(join(dirname(worktreesDir), WORKTREES_DIRNAME), worktreesDir)) return null;
  const common = dirname(worktreesDir);

  // 2. Back link: <admin>/gitdir must point back to this checkout's .git, to prevent an arbitrary directory from posing as the source repository.
  const backlink = await fs.realpath(
    resolveGitPointer(adminDir, await fs.readFile(join(adminDir, "gitdir")), ""),
  );
  if (!isSamePath(backlink, await fs.realpath(dotGit))) return null;

  // 3. <admin>/commondir resolves to equal common.
  const commondir = await fs.realpath(
    resolveGitPointer(adminDir, await fs.readFile(join(adminDir, "commondir")), ""),
  );
  if (!isSamePath(commondir, common)) return null;

  // 4. common must be exactly the <source repository toplevel>/.git directory (not bare, not nested).
  const sourceRoot = dirname(common);
  const sourceDotGit = join(sourceRoot, GIT_DIRNAME);
  const sourceDotGitStat = await fs.stat(sourceDotGit);
  if (!sourceDotGitStat?.isDirectory) return null;
  if (!isSamePath(await fs.realpath(sourceDotGit), common)) return null;

  return parts.relativePath ? join(sourceRoot, parts.relativePath) : sourceRoot;
}

/** Parses the path in a `.git` file / admin pointer file; a relative path is resolved against the directory containing the pointer. */
function resolveGitPointer(baseDir: string, content: string, prefix: string): string {
  const line = content.split(/\r?\n/, 1)[0]?.trim() ?? "";
  const value = prefix ? (line.startsWith(prefix) ? line.slice(prefix.length).trim() : "") : line;
  if (!value) throw new Error("invalid git pointer file");
  return isAbsolute(value) ? value : resolve(baseDir, value);
}
