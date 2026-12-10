import { execFile as execFileCallback } from "node:child_process";
import { constants } from "node:fs";
import { access, realpath, stat } from "node:fs/promises";
import { dirname, join, posix, win32 } from "node:path";
import { promisify } from "node:util";
import type { GitContext } from "@spark/contracts";
import { getWindowsEnvValue, splitWindowsPath } from "../exec/windows-executable.js";

const DEFAULT_GIT_COMMAND_TIMEOUT_MS = 3000;
const DEFAULT_COMMAND_MAX_BUFFER_BYTES = 1024 * 1024;
const GIT_COMMAND = "git";
const GIT_STATUS_NOT_REPO = "not_repo" as const;
const GIT_STATUS_CLEAN = "clean" as const;
const GIT_STATUS_DIRTY = "dirty" as const;
const MAX_RECENT_COMMITS = 5;
const DEFAULT_MAIN_BRANCH_CANDIDATES = ["main", "master"] as const;
const MAX_GIT_STATUS_CONTEXT_CHARS = 2000;
const GIT_DIRECTORY_ENTRY = ".git";

const execFile = promisify(execFileCallback);

interface GitCommandResult {
  // git's own exit code; there is none on timeout, cancel, or failure to start.
  code: number | undefined;
  stderr: string;
  stdout: string;
}

interface ExecFileFailure extends Error {
  code?: number | string | null;
}

/**
 * Walks up from a directory to the filesystem root, returning the first directory containing \`.git\`. A \`.git\` directory or file both count
 * (a worktree / submodule gitdir file); a symlink is judged by its target, and a missing target does not count.
 * Fix reason: it used to judge with git rev-parse, where timeout, cancel, and git not installed all yielded no conclusion, so the caller could only write
 * the conclusion as "not a repo" or rerun git on every request. Repo-or-not is just a filesystem fact and does not need git started.
 */
export async function findGitRoot(directory: string): Promise<string | undefined> {
  for (let current = directory; ; current = dirname(current)) {
    if (await hasGitEntry(current)) return current;
    // The dirname of a drive-letter root, UNC root, and POSIX root is itself.
    if (dirname(current) === current) return undefined;
  }
}

/**
 * Whether in a repo: searches for \`.git\` upward from the directory's real path; git itself also runs under the real path.
 * Fix reason: it used to search upward from the path at open time (where the link itself sits). A link pointing into a repo subdirectory was judged "not a repo";
 * a link inside a repo pointing outside was judged a repo, every git command failed, and the model saw a fake snapshot assembled from defaults.
 * When the real path cannot be read (for example the directory was deleted), it searches by the path at open time.
 */
export async function resolveIsGitRepository(
  workingDirectory: string,
  // The caller passes a prior result when it already searched from the path at open time; when the real path matches, it is reused directly with no new search.
  givenPathGitRoot?: string | null,
): Promise<boolean> {
  const realPath = await realpath(workingDirectory).catch(() => workingDirectory);
  if (givenPathGitRoot !== undefined && realPath === workingDirectory) {
    return givenPathGitRoot !== null;
  }
  return (await findGitRoot(realPath)) !== undefined;
}

// Spark: one app-wide switch, ON by default (the original behaviour). When OFF the model is told
// nothing about git: no branch, user name, changed file names or commit subjects, and no git commands run.
let gitContextSharingEnabled = true;

export function setGitContextSharingEnabled(enabled: boolean): void {
  gitContextSharingEnabled = enabled;
}

export function isGitContextSharingEnabled(): boolean {
  return gitContextSharingEnabled;
}

export async function resolveGitSnapshot(
  workingDirectory: string,
  signal?: AbortSignal,
  // The caller passes the conclusion when it already searched for \`.git\`; no upward search runs again.
  isGitRepository?: boolean,
): Promise<GitContext> {
  if (!gitContextSharingEnabled) {
    return { isGitRepository: false, gitStatus: GIT_STATUS_NOT_REPO };
  }
  if (!(isGitRepository ?? (await resolveIsGitRepository(workingDirectory)))) {
    return { isGitRepository: false, gitStatus: GIT_STATUS_NOT_REPO };
  }

  // Fix reason: with serial commands, a hung repo's git waited through 7-9 timeouts of 3 seconds. The commands are independent, so they run in parallel,
  // and results are assembled by fixed fields, byte-identical to the serial version.
  const [gitBranch, gitMainBranch, gitUser, statusOutput, recentCommitOutput] = await Promise.all([
    resolveGitBranch(workingDirectory, signal),
    resolveMainBranch(workingDirectory, signal),
    resolveGitUser(workingDirectory, signal),
    readGitOutput(
      ["--no-optional-locks", "status", "--short", "--ignore-submodules=dirty"],
      workingDirectory,
      signal,
    ),
    readGitOutput(
      ["--no-optional-locks", "log", "--oneline", "-n", String(MAX_RECENT_COMMITS)],
      workingDirectory,
      signal,
    ),
  ]);
  const gitStatusLines = splitGitStatusForContext(statusOutput.trim());
  const recentCommits = splitNonEmptyLines(recentCommitOutput).slice(0, MAX_RECENT_COMMITS);

  return {
    isGitRepository: true,
    gitBranch,
    gitMainBranch,
    gitUser,
    gitStatus: gitStatusLines.length > 0 ? GIT_STATUS_DIRTY : GIT_STATUS_CLEAN,
    gitStatusLines,
    recentCommits,
  };
}

async function hasGitEntry(directory: string): Promise<boolean> {
  try {
    await stat(join(directory, GIT_DIRECTORY_ENTRY));
    return true;
  } catch {
    return false;
  }
}

async function resolveGitBranch(
  workingDirectory: string,
  signal: AbortSignal | undefined,
): Promise<string | undefined> {
  // Fix reason: with no commits, rev-parse --abbrev-ref HEAD exits 128 and the branch name degraded to HEAD.
  // symbolic-ref reads only the symbolic reference and needs no commits; when detached there is no symbolic reference and it still falls back to HEAD.
  const branch = await readTrimmedGitOutput(
    ["symbolic-ref", "--short", "-q", "HEAD"],
    workingDirectory,
    signal,
  );
  return branch || "HEAD";
}

async function resolveMainBranch(
  workingDirectory: string,
  signal: AbortSignal | undefined,
): Promise<string | undefined> {
  const remoteHead = await readTrimmedGitOutput(
    ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"],
    workingDirectory,
    signal,
  );
  const originHeadBranch = remoteHead?.replace(/^origin\//, "");
  const candidates = originHeadBranch
    ? [originHeadBranch, ...DEFAULT_MAIN_BRANCH_CANDIDATES]
    : [...DEFAULT_MAIN_BRANCH_CANDIDATES];

  for (const candidate of candidates) {
    if (
      await gitCommandSucceeds(
        ["show-ref", "--verify", "--quiet", `refs/remotes/origin/${candidate}`],
        workingDirectory,
        signal,
      )
    ) {
      return candidate;
    }
  }

  return "main";
}

async function resolveGitUser(
  workingDirectory: string,
  signal: AbortSignal | undefined,
): Promise<string | undefined> {
  return readTrimmedGitOutput(["config", "user.name"], workingDirectory, signal);
}

async function gitCommandSucceeds(
  args: string[],
  workingDirectory: string,
  signal: AbortSignal | undefined,
): Promise<boolean> {
  const result = await execGitNoThrow(args, workingDirectory, signal);
  return result.code === 0;
}

async function readTrimmedGitOutput(
  args: string[],
  workingDirectory: string,
  signal: AbortSignal | undefined,
): Promise<string | undefined> {
  const output = await readGitOutput(args, workingDirectory, signal);
  const trimmed = output?.trim();
  return trimmed ? trimmed : undefined;
}

async function readGitOutput(
  args: string[],
  workingDirectory: string,
  signal: AbortSignal | undefined,
): Promise<string> {
  const result = await execGitNoThrow(args, workingDirectory, signal);
  return result.stdout;
}

// A found git is reused within the process; a miss is not remembered, so the next read can use git once it is installed.
let gitExecutable: Promise<string | undefined> | undefined;

function resolveGitExecutable(): Promise<string | undefined> {
  // The search cannot fail: the only throwing read, the process directory, happens only on relative entries, and an unreadable entry is skipped.
  gitExecutable ??= findExecutableOnPath(GIT_COMMAND, process.env).then((found) => {
    if (found === undefined) gitExecutable = undefined;
    return found;
  });
  return gitExecutable;
}

async function execGitNoThrow(
  args: string[],
  workingDirectory: string,
  signal: AbortSignal | undefined,
): Promise<GitCommandResult> {
  const executable = await resolveGitExecutable();
  // git not found is the same as git failing to start: no exit code, empty output.
  if (executable === undefined) return { code: undefined, stderr: "", stdout: "" };
  try {
    // Fix reason: automatic git is not a tool call and does not go through permission judgment. It used to run by bare name with the full environment, so Windows would run
    // a git.exe from the workspace; repo-configured fsmonitor, hooks and the like would execute; an inherited GIT_DIR would make the snapshot read another
    // repo. Now it uses the absolute path from PATH, and each command carries fixed config overrides and environment.
    const result = await execFile(executable, automaticGitArgs(args), {
      cwd: workingDirectory,
      encoding: "utf8",
      env: automaticGitEnv(process.env),
      maxBuffer: DEFAULT_COMMAND_MAX_BUFFER_BYTES,
      // When the request is cancelled git ends immediately, without waiting for the 3-second timeout.
      signal,
      timeout: DEFAULT_GIT_COMMAND_TIMEOUT_MS,
      windowsHide: true,
    });
    return {
      code: 0,
      stderr: outputToString(result.stderr),
      stdout: outputToString(result.stdout),
    };
  } catch (error) {
    const failure = error as ExecFileFailure;
    return {
      code: typeof failure.code === "number" ? failure.code : undefined,
      // On command failure stdout/stderr are discarded, keeping unreliable error output out of the provider-visible git context.
      stderr: "",
      stdout: "",
    };
  }
}

// Automatic-git hardening: git runs by absolute path found on PATH, and every command carries the same set of config overrides and environment.
// Rules are in the Git snapshot section of docs/design/v2/loop/meta-user-context.md.

const GIT_HOOK_NAMES = [
  "applypatch-msg",
  "pre-applypatch",
  "post-applypatch",
  "pre-commit",
  "pre-merge-commit",
  "prepare-commit-msg",
  "commit-msg",
  "post-commit",
  "pre-rebase",
  "post-checkout",
  "post-merge",
  "pre-push",
  "pre-receive",
  "update",
  "proc-receive",
  "post-receive",
  "post-update",
  "reference-transaction",
  "push-to-checkout",
  "pre-auto-gc",
  "post-rewrite",
  "sendemail-validate",
  "fsmonitor-watchman",
  "p4-changelist",
  "p4-prepare-changelist",
  "p4-post-changelist",
  "p4-pre-submit",
  "post-index-change",
] as const;

const GIT_CONTEXT_ENV = {
  GIT_ALLOW_PROTOCOL: "/",
  GIT_CONFIG_PARAMETERS: [
    "'alias.remote-none=version'",
    "'alias.remote-none.command=version'",
    "'alias.remote-/.command=version'",
    "'fetch.bundleURI='",
    "'help.autocorrect=0'",
  ].join(" "),
  GIT_NO_LAZY_FETCH: "1",
  GIT_NO_REPLACE_OBJECTS: "1",
  GIT_TERMINAL_PROMPT: "0",
  GIT_LFS_SKIP_SMUDGE: "1",
  GIT_SSH_COMMAND: "false",
} as const;

// These inherited variables would make git read another repo or another config; they are removed case-insensitively.
const INHERITED_GIT_ENV = new Set([
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_COMMON_DIR",
  "GIT_INDEX_FILE",
  "GIT_CEILING_DIRECTORIES",
  "GIT_DISCOVERY_ACROSS_FILESYSTEM",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_SHALLOW_FILE",
  "GIT_NAMESPACE",
  "GIT_IMPLICIT_WORK_TREE",
  "GIT_REFERENCE_BACKEND",
  "GIT_CONFIG_COUNT",
  "GIT_CONFIG_PARAMETERS",
  "GIT_CONFIG_GLOBAL",
  "GIT_CONFIG_SYSTEM",
  "GIT_CONFIG",
]);
const INHERITED_GIT_CONFIG_ENTRY = /^GIT_CONFIG_(KEY|VALUE)_\d+$/i;
const POSIX_NULL_DEVICE = "/dev/null";
const WINDOWS_NULL_DEVICE = "\\\\.\\NUL";
// Same as Node starting by bare name: each directory tries .com before .exe, ignoring PATHEXT; .cmd / .bat cannot start without a shell.
const WINDOWS_SPAWNABLE_EXTENSIONS = [".com", ".exe"] as const;

interface AutomaticGitConfig {
  /** The \`-c\` arguments prepended to the command.*/
  args: readonly string[];
  /** The GIT_CONFIG_COUNT / KEY / VALUE mirror of the same config set.*/
  env: Readonly<Record<string, string>>;
}

// The config overrides depend only on the platform, so they are built once per platform instead of twice per command.
const automaticGitConfigs = new Map<NodeJS.Platform, AutomaticGitConfig>();

function automaticGitConfig(platform: NodeJS.Platform): AutomaticGitConfig {
  const cached = automaticGitConfigs.get(platform);
  if (cached) return cached;
  const pairs: ReadonlyArray<readonly [string, string]> = [
    ["core.fsmonitor", ""],
    ["core.hooksPath", nullDevice(platform)],
    ["core.askPass", ""],
    ["protocol.ext.allow", "never"],
    ["submodule.recurse", "false"],
    ["log.showSignature", "false"],
    ["format.pretty", "medium"],
    ["gc.auto", "0"],
    ["maintenance.auto", "false"],
    ...GIT_HOOK_NAMES.map((hook) => [`hook.${hook}.enabled`, "false"] as const),
  ];
  const env: Record<string, string> = { GIT_CONFIG_COUNT: String(pairs.length) };
  pairs.forEach(([key, value], index) => {
    env[`GIT_CONFIG_KEY_${index}`] = key;
    env[`GIT_CONFIG_VALUE_${index}`] = value;
  });
  const config = { args: pairs.flatMap(([key, value]) => ["-c", `${key}=${value}`]), env };
  automaticGitConfigs.set(platform, config);
  return config;
}

function nullDevice(platform: NodeJS.Platform): string {
  return platform === "win32" ? WINDOWS_NULL_DEVICE : POSIX_NULL_DEVICE;
}

/** A full automatic-git command's arguments: config overrides first, the command after.*/
function automaticGitArgs(
  args: readonly string[],
  platform: NodeJS.Platform = process.platform,
): string[] {
  return [...automaticGitConfig(platform).args, ...args];
}

/** An automatic-git command's environment: inherited repo- and config-selection variables removed, fixed safety variables and the config mirror added.*/
export function automaticGitEnv(
  baseEnv: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const mirrored = automaticGitConfig(platform).env;
  const setKeys = new Set([...Object.keys(GIT_CONTEXT_ENV), ...Object.keys(mirrored)]);
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    const upper = key.toUpperCase();
    // Same-name variables differing only in case are removed too; on Windows they are the same variable.
    const replaced = setKeys.has(upper) && key !== upper;
    if (INHERITED_GIT_ENV.has(upper) || INHERITED_GIT_CONFIG_ENTRY.test(key) || replaced) continue;
    env[key] = value;
  }
  Object.assign(env, GIT_CONTEXT_ENV, mirrored);
  env.GIT_PROXY_COMMAND = baseEnv.GIT_PROXY_COMMAND ?? "";
  // Variable names are case-insensitive on Windows; other systems handle only the variable named PATH.
  for (const key of Object.keys(env)) {
    const isPath = platform === "win32" ? key.toUpperCase() === "PATH" : key === "PATH";
    const value = env[key];
    if (isPath && value !== undefined) env[key] = absolutePathEntries(value, platform);
  }
  return env;
}

/**
 * PATH keeps only absolute-path entries, so git never starts external programs from the working directory; with none left, the null device is used.
 * Fix reason: it used to split on ":" platform-blind and keep only entries starting with "/". The desktop host launches the Agent on Windows with uppercase PATH,
 * so the Windows entries were all dropped, git could not find external programs like git-lfs, status on an LFS repo failed, and the snapshot showed clean.
 */
function absolutePathEntries(value: string, platform: NodeJS.Platform): string {
  const pathApi = platform === "win32" ? win32 : posix;
  const entries = platform === "win32" ? splitWindowsPath(value) : value.split(posix.delimiter);
  const kept = entries.filter((entry) => isFullPathEntry(entry, platform));
  return kept.length > 0 ? kept.join(pathApi.delimiter) : nullDevice(platform);
}

/** PATH entries independent of the process directory. Windows accepts only drive-letter or UNC starts; \`\dir\` resolves against the current drive, whose root is one character.*/
function isFullPathEntry(entry: string, platform: NodeJS.Platform): boolean {
  return platform === "win32"
    ? win32.isAbsolute(entry) && win32.parse(entry).root.length > 1
    : posix.isAbsolute(entry);
}

export interface ExecutableLookupOptions {
  /** The base directory for relative PATH entries, defaulting to the process directory.*/
  cwd?: string;
  platform?: NodeJS.Platform;
  isExecutableFile?: (path: string) => Promise<boolean>;
}

/**
 * Finds an executable on PATH, returning the absolute path; undefined when not found.
 * Fix reason: with a bare name, execFile has Windows look in the cwd first (libuv search_path), so a
 * git.exe placed in the workspace would be run by automatic git. Here only PATH entries are searched, never the working directory.
 */
export async function findExecutableOnPath(
  name: string,
  env: NodeJS.ProcessEnv,
  options: ExecutableLookupOptions = {},
): Promise<string | undefined> {
  const platform = options.platform ?? process.platform;
  const pathApi = platform === "win32" ? win32 : posix;
  const isExecutableFile = options.isExecutableFile ?? defaultIsExecutableFile(platform);
  const directories =
    platform === "win32"
      ? splitWindowsPath(getWindowsEnvValue(env, "PATH") ?? "")
      : (env.PATH ?? "").split(posix.delimiter).filter((entry) => entry.length > 0);
  const fileNames =
    platform === "win32"
      ? WINDOWS_SPAWNABLE_EXTENSIONS.map((extension) => name + extension)
      : [name];
  for (const directory of directories) {
    // Fix reason: it used to read the process directory before searching; when the directory was deleted process.cwd() threw, and even an absolute-path git on PATH
    // could not be found. Now only relative entries read the process directory, and an unreadable one is skipped.
    const base = isFullPathEntry(directory, platform)
      ? directory
      : resolveRelativeEntry(directory, options.cwd, pathApi);
    if (base === undefined) continue;
    for (const fileName of fileNames) {
      const candidate = pathApi.join(base, fileName);
      if (await isExecutableFile(candidate)) return candidate;
    }
  }
  return undefined;
}

function resolveRelativeEntry(
  entry: string,
  cwd: string | undefined,
  pathApi: typeof posix,
): string | undefined {
  try {
    return pathApi.resolve(cwd ?? process.cwd(), entry);
  } catch {
    return undefined;
  }
}

function defaultIsExecutableFile(platform: NodeJS.Platform): (path: string) => Promise<boolean> {
  return async (path) => {
    try {
      if (!(await stat(path)).isFile()) return false;
      if (platform !== "win32") await access(path, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  };
}

function outputToString(output: Buffer | string | undefined): string {
  if (typeof output === "string") {
    return output;
  }
  return output?.toString("utf8") ?? "";
}

function splitGitStatusForContext(status: string): string[] {
  if (status.length === 0) {
    return [];
  }

  const boundedStatus =
    status.length > MAX_GIT_STATUS_CONTEXT_CHARS
      ? `${status.substring(0, MAX_GIT_STATUS_CONTEXT_CHARS)}
... (truncated because it exceeds 2k characters. If you need more information, run "git status" using ${gitStatusToolName()})`
      : status;

  // Consistent with the upstream CLI: git status truncates only at 2k characters, never by file-entry count, keeping the provider-visible prompt shape from drifting.
  return boundedStatus.split(/\r?\n/u).filter((line) => line.length > 0);
}

function gitStatusToolName(): "Bash" | "PowerShell" {
  return process.platform === "win32" ? "PowerShell" : "Bash";
}

function splitNonEmptyLines(value: string | undefined): string[] {
  if (!value) {
    return [];
  }

  return value
    .split(/\r?\n/u)
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0);
}
