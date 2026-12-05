import { join, posix, resolve } from "node:path";
import { readdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";

export const E2E_RUNTIME_RELATIVE_ROOT = ".zcode-e2e";
export const E2E_RUNTIME_ROOT_REPLAY_TOKEN = "{{e2eRuntimeRoot}}";
const E2E_AGENT_WORKSPACE_NAME = "SparkProject";

interface ResolveE2EHomeDirOptions {
  cwd?: string;
  env?: Record<string, string | undefined>;
}

export function resolveE2EHomeDir({
  cwd = process.cwd(),
  env = process.env,
}: ResolveE2EHomeDirOptions = {}): string {
  const configuredHome =
    env.SPARK_E2E_HOME_DIR?.trim() ||
    env.SPARK_DATA_BASE_DIR?.trim() ||
    env.SPARK_DESKTOP_HOME_DIR?.trim();
  return resolve(cwd, configuredHome || ".e2e-home");
}

/**
 * Judge whether HOME is a runner-allocated isolated E2E HOME, as a safety guard for cases that rewrite disk fixtures directly.
 * Bug root cause: the old guard only looked at whether the basename starts with `.e2e-home-`; the default `.e2e-home`
 * from running wdio directly was wrongly rejected. Changed to any path segment satisfying `isE2EHomeDirName`: covers `.e2e-home`, `.e2e-home-<runId>[-shard-N]`,
 * and explicit SPARK_E2E_HOME_DIR shard subdirectories whose root name carries `.e2e-home`.
 * An explicit HOME whose root name lacks `.e2e-home` cannot be told apart from a real directory and is conservatively rejected; cases needing to rewrite fixtures should use a root with that prefix.
 */
export function isIsolatedE2EHomeDir(home: string | undefined): home is string {
  if (!home?.trim()) return false;
  return resolve(home).split(/[\\/]/u).some(isE2EHomeDirName);
}

/**
 * The runner's isolated HOME directory names come in only two layouts: `.e2e-home` and `.e2e-home-<runId>[-shard-N]`.
 * Fix reason: a bare `.e2e-home` prefix would let through misconfigured directories like `.e2e-homebackup` and `.e2e-home2`,
 * and destructive fixture steps would keep executing instead of failing early; so only the exact name or a `-`-separated suffix is accepted.
 */
export function isE2EHomeDirName(name: string): boolean {
  return /^\.e2e-home(?:-|$)/u.test(name);
}

export function resolveE2EStorageRoot(e2eHomeDir = resolveE2EHomeDir()): string {
  // Bug root cause: the storage profile rollback deleted a path helper E2E cases still depend on.
  // E2E keeps the isolated HOME, but the CLI root fixedly uses the historical directory .spark, no longer distinguishing dev/stable profiles.
  return join(e2eHomeDir, ".spark");
}

export function resolveE2ERuntimeRoot(e2eHomeDir = resolveE2EHomeDir()): string {
  // Bug root cause: conversation E2E's Agent actual cwd is the
  // SparkProject under the isolated HOME, not the conversation backing workspace. If Node writes to the latter,
  // Bash's relative path waits forever for the same file, and Windows adds shell path differences on top.
  return join(e2eHomeDir, E2E_AGENT_WORKSPACE_NAME, E2E_RUNTIME_RELATIVE_ROOT);
}

export function resolveE2ERuntimePath(...segments: string[]): string {
  return join(resolveE2ERuntimeRoot(), ...segments);
}

export function resolveE2EToolPath(...segments: string[]): string {
  // Bug root cause: Windows Node and Git Bash resolve a bare POSIX temp root into different directories.
  // Tool arguments keep absolute paths, but unified to the forward-slash form the Windows file API also accepts,
  // so the JSON replay fixture does not need to guess drive-letter escaping or Git Bash mounts.
  return resolveE2ERuntimePath(...segments).replaceAll("\\", "/");
}

export function resolveE2EShellPath(...segments: string[]): string {
  return posix.join(E2E_RUNTIME_RELATIVE_ROOT, ...segments);
}

export function createE2EReplayFixtureVariables(
  e2eHomeDir = resolveE2EHomeDir(),
): Readonly<Record<string, string>> {
  return {
    e2eRuntimeRoot: resolveE2ERuntimeRoot(e2eHomeDir).replaceAll("\\", "/"),
  };
}

/** While the foreground Bash is still running there is no tool_result; find the unique output by the real session/tool, never pinning the old HOME root. */
export async function findE2EBashOutputPath(
  sessionId: string,
  toolCallId: string,
  {
    tempRoot = tmpdir(),
    storageRoot = resolveE2EStorageRoot(),
  }: { tempRoot?: string; storageRoot?: string } = {},
): Promise<string | null> {
  const directories = (await readdir(tempRoot, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory() && entry.name.startsWith("zcode-bash-"))
    .map((entry) => join(tempRoot, entry.name));
  const candidates = [...directories, join(storageRoot, "cli", "exec")].map((root) =>
    join(root, sessionId, `${toolCallId}-stdout.log`),
  );
  const existing = (
    await Promise.all(
      candidates.map(async (path) => {
        try {
          return (await stat(path)).isFile() ? path : null;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
          throw error;
        }
      }),
    )
  ).filter((path): path is string => path !== null);
  if (existing.length > 1)
    throw new Error(
      `Bash 没有唯一实际输出文件: ${sessionId}/${toolCallId}; ${JSON.stringify(existing)}`,
    );
  return existing[0] ?? null;
}
