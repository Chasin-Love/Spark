import { lstatSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, win32 } from "node:path";
import type { ExecutionShellSelection } from "@spark/contracts";
import type { ToolRuntimePermissionCapabilityContext } from "../types.js";
import { isGitRuntimeContextUnsafe } from "./bash-git-runtime-safety.js";
import {
  hasDangerousGitGlobalOption,
  isGitReadOnlyCommand,
} from "./bash-readonly-policy-argv-git.js";

// ============================================================
// The read-only judgment for Bash commands executed through cmd.exe
// ============================================================
//
// A Bash AST cannot prove a CMD command read-only (`type # & python x.py` leaves only `type` in Bash), so this judges by
// CMD syntax separately, accepting only 'one simple command + a whitelisted program':
// - Applies only when the actual executor is the cmd.exe in the system directory: a dialect=cmd path on Windows, or
//   the ComSpec a dialect=legacy-shell falls back to, realpath-equaling %SystemRoot%\System32\cmd.exe (or SysWOW64).
//   POSIX's legacy-shell is /bin/sh and does not apply.
// - The whole string may consist only of whitelisted characters. CMD's command chaining, pipes, redirection, escaping, variable expansion, grouping, @ echo,
//   quoting, separators (, ; =) and newlines are all outside the whitelist, so tokenizing by spaces/tabs yields exactly the argv CMD and the program actually see.
// - External programs (findstr/where/git) must be defended against same-name programs in Agent-writable directories: CMD searches the current directory before PATH,
//   so neither the current directory nor any PATH entry inside the workspace may hold a same-name program.
// - UNC, \??\ prefixes and device names (CON, NUL, COM1...) are all refused: the former triggers network authentication, the latter hang or read the console.
// The judgment would rather miss a pass than grant a wrong one; anything undecidable returns false, handed back to the original approval / Plan refusal.

export interface CmdReadonlyHost {
  platform: NodeJS.Platform | string;
  env: NodeJS.ProcessEnv;
  /** Resolves a shell executable's real path (links, short names); undefined when it does not exist. Defaults to realpathSync.native.*/
  realpath?: (path: string) => string | undefined;
}

const DEFAULT_HOST: CmdReadonlyHost = {
  get platform() {
    return process.platform;
  },
  get env() {
    return process.env;
  },
};

let hostOverrideForTest: CmdReadonlyHost | undefined;

/** For tests: simulates the cmd.exe execution environment on a non-Windows machine. Pass undefined to restore the default.*/
export function setCmdReadonlyHostForTest(host: CmdReadonlyHost | undefined): void {
  hostOverrideForTest = host;
}

/** Node starts only shells matching this regex with `/d /s /c "<command>"` (lib/child_process.js normalizeSpawnArguments).*/
const NODE_CMD_SHELL_PATTERN = /^(?:.*\\)?cmd(?:\.exe)?$/i;

/**
 * External programs accept only a subset of printable ASCII: a non-ASCII character may become a metacharacter
 * like `"` after ANSI code-page best-fit conversion (e.g. full-width quotes), and programs parse command lines differently - uniformly refused.
 */
const EXTERNAL_COMMAND_CHARS = /^[A-Za-z0-9 \t._\-/\\:*?+~#[\]]*$/;
/** Built-in commands are processed as UTF-16 inside cmd.exe, additionally allowing letters and combining marks (e.g. Chinese filenames), excluding number-class symbols.*/
const BUILTIN_COMMAND_CHARS = /^[A-Za-z0-9 \t._\-/\\:*?+~#[\]\p{L}\p{M}]*$/u;

/** UNC (\\server, //server, mixed slashes), \\?\ / \\.\ device namespaces and the \??\ NT path prefix.*/
const NETWORK_OR_NT_PATH_PATTERN = /[\\/]{2}|[\\/]\?\?[\\/]/;

const WINDOWS_DEVICE_NAMES = new Set([
  "CON",
  "PRN",
  "AUX",
  "NUL",
  "CONIN$",
  "CONOUT$",
  "CLOCK$",
  ...Array.from({ length: 10 }, (_, index) => `COM${index}`),
  ...Array.from({ length: 10 }, (_, index) => `LPT${index}`),
]);

type CmdCommandKind = "builtin" | "external";

interface CmdReadonlyCommand {
  kind: CmdCommandKind;
  /** An external program's base name (no extension) when looked up in directories, used by the same-name check.*/
  lookupName?: string;
  isReadOnlyArgs(args: readonly string[], context: CmdReadonlyContext): boolean;
}

interface CmdReadonlyContext {
  workingDirectory?: string;
  workspaceRoot?: string;
}

const CMD_READONLY_COMMANDS = new Map<string, CmdReadonlyCommand>([
  // Every dir switch is read-only (with /p waiting for a keypress, stdin is NUL and returns immediately).
  ["dir", { kind: "builtin", isReadOnlyArgs: () => true }],
  ["type", { kind: "builtin", isReadOnlyArgs: () => true }],
  // findstr has no file-writing switch (/F, /G only read list files); without files it reads stdin, and the executor's stdin is NUL.
  ["findstr", { kind: "external", lookupName: "findstr", isReadOnlyArgs: () => true }],
  ["findstr.exe", { kind: "external", lookupName: "findstr", isReadOnlyArgs: () => true }],
  ["where", { kind: "external", lookupName: "where", isReadOnlyArgs: () => true }],
  ["where.exe", { kind: "external", lookupName: "where", isReadOnlyArgs: () => true }],
  ["git", { kind: "external", lookupName: "git", isReadOnlyArgs: isCmdGitReadOnly }],
  ["git.exe", { kind: "external", lookupName: "git", isReadOnlyArgs: isCmdGitReadOnly }],
]);

/**
 * Whether this Bash call goes to cmd.exe (or an unverifiable ComSpec) for execution: `cmd`, or `legacy-shell` falling back to ComSpec
 * on Windows. When true, the Bash AST cannot represent the actual syntax. `legacy-shell` on POSIX is /bin/sh and is not in this list.
 * Only for Memory policies with no approval backstop, letting them keep the pre-fix Bash AST judgment under /bin/sh. The foreground (bash.ts) grants read-only
 * to no `legacy-shell` at all, deliberately stricter; switching the foreground to this function would start exempting POSIX `legacy-shell` from approval and pass it under Plan.
 */
export function mayExecuteThroughCmd(
  selection: ExecutionShellSelection | undefined,
  host: CmdReadonlyHost = activeHost(),
): boolean {
  if (selection?.dialect === "cmd") return true;
  return selection?.dialect === "legacy-shell" && host.platform === "win32";
}

/** Whether the actual executor is cmd.exe (aligned with adapters/src/exec's shell resolution and Node's spawn rules).*/
export function isCmdExecutedShellSelection(
  selection: ExecutionShellSelection | undefined,
  host: CmdReadonlyHost = activeHost(),
): boolean {
  if (host.platform !== "win32" || !selection) return false;
  if (selection.dialect === "cmd") {
    // A path-less cmd selection is not a resolver-produced shape; the executor cannot be confirmed, so it is treated as non-CMD.
    return selection.path !== undefined && isTrustedSystemCmd(selection.path, host);
  }
  if (selection.dialect === "legacy-shell") {
    // On Windows, legacy-shell goes `shell: ComSpec ?? "cmd.exe"`; a bare name with ComSpec missing is equally untrusted.
    return isTrustedSystemCmd(readEnv(host.env, "ComSpec") ?? "cmd.exe", host);
  }
  return false;
}

/**
 * The shell must be exactly the cmd.exe in the system directory: the filename decides whether Node uses `/d /s /c`, but the file itself may not be CMD.
 * - It must be a full drive-letter path. A bare `cmd.exe` (the fallback when ComSpec is missing) is looked up by libuv first in the child process cwd - that is,
 *   inside the workspace - and the Agent writing a same-name file there, approval-free in Edit mode, would replace the entire executor.
 * - After realpath (resolving links and short names) it must equal `%SystemRoot%\System32\cmd.exe` or `SysWOW64\cmd.exe`;
 *   SystemRoot comes from the process environment (windir when missing), likewise realpath-ed. Undecidable returns false.
 */
function isTrustedSystemCmd(shellPath: string, host: CmdReadonlyHost): boolean {
  if (!NODE_CMD_SHELL_PATTERN.test(shellPath) || !WINDOWS_DRIVE_PATH.test(shellPath)) return false;
  const realpath = host.realpath ?? realpathNative;
  const shell = realpath(shellPath);
  const systemRootValue = readEnv(host.env, "SystemRoot") ?? readEnv(host.env, "windir");
  const systemRoot =
    systemRootValue && WINDOWS_DRIVE_PATH.test(systemRootValue)
      ? realpath(systemRootValue)
      : undefined;
  if (!shell || !systemRoot) return false;
  return ["System32", "SysWOW64"].some(
    (directory) =>
      win32.join(systemRoot, directory, "cmd.exe").toLowerCase() ===
      win32.normalize(shell).toLowerCase(),
  );
}

function realpathNative(path: string): string | undefined {
  try {
    return realpathSync.native(path);
  } catch {
    return undefined;
  }
}

/**
 * Whether a Bash call with dialect cmd / legacy-shell may be treated as read-only.
 * When the actual executor is not cmd.exe (e.g. POSIX's legacy-shell), always false, keeping !3566's tightening.
 */
export function isCmdShellReadOnlyCommand(
  command: string,
  context: ToolRuntimePermissionCapabilityContext | undefined,
  host: CmdReadonlyHost = activeHost(),
): boolean {
  if (!isCmdExecutedShellSelection(context?.bashShellSelection, host)) return false;

  const words = command.split(/[ \t]+/).filter((word) => word.length > 0);
  const name = words[0];
  if (!name) return false;
  const policy = CMD_READONLY_COMMANDS.get(name.toLowerCase());
  if (!policy) return false;

  const allowedChars = policy.kind === "builtin" ? BUILTIN_COMMAND_CHARS : EXTERNAL_COMMAND_CHARS;
  if (!allowedChars.test(command)) return false;
  if (NETWORK_OR_NT_PATH_PATTERN.test(command)) return false;

  const args = words.slice(1);
  if (args.some(referencesWindowsDevice)) return false;

  const runtime: CmdReadonlyContext = {
    workingDirectory: context?.workingDirectory,
    workspaceRoot: context?.workspaceRoot,
  };
  if (policy.kind === "external") {
    if (!policy.lookupName) return false;
    if (!isExternalLookupSafe(name, policy.lookupName, runtime, host)) return false;
  }
  return policy.isReadOnlyArgs(args, runtime);
}

function activeHost(): CmdReadonlyHost {
  return hostOverrideForTest ?? DEFAULT_HOST;
}

function isCmdGitReadOnly(args: readonly string[], context: CmdReadonlyContext): boolean {
  // Git for Windows splits command lines by MSVCRT rules: unquoted, backslashes are literal and whitespace tokenizes exactly as here.
  // Wildcards left for git itself to expand may instead be pre-expanded by the C runtime into other arguments; uniformly refused.
  if (args.some((arg) => /[*?[\]]/.test(arg))) return false;
  const argv = ["git", ...args];
  if (hasDangerousGitGlobalOption(argv)) return false;
  if (!isGitReadOnlyCommand(argv)) return false;
  return !isGitRuntimeContextUnsafe(context);
}

/** Refuses when any path component's (split by \ / :) base name is a device name, e.g. con, src\nul.txt, /g:con.*/
function referencesWindowsDevice(arg: string): boolean {
  return arg.split(/[\\/:]/).some((component) => {
    const stem = component.split(".")[0] ?? "";
    return WINDOWS_DEVICE_NAMES.has(stem.toUpperCase());
  });
}

/** cmd.exe's default when PATHEXT is missing.*/
const DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC";

/**
 * Guards against 'a same-name program placed in an Agent-writable directory'. When looking up an external program, CMD checks the current directory first (independent of
 * NoDefaultCurrentDirectoryInExePath), then PATH in order, trying the bare name and each PATHEXT extension in every directory.
 * - A PATH entry must be a full drive-letter path (`C:\...`). Relative entries, root-relative entries (`\bin`) and drive-relative entries (`C:bin`)
 *   are resolved by cmd.exe against the execution directory (and its drive), which may differ from this process's resolution base; entries starting with `\\` or `//`
 *   (UNC, the `\\?\`, `\\.\` device namespaces, the `\\localhost\C$` alias) cannot be proven not to point at the workspace without network access.
 *   All of these are refused outright, consistent with 'refuse on double slashes' in command arguments.
 * - Directories to check: the current directory, plus PATH entries inside the workspace or the current directory (e.g. the
 *   `node_modules\.bin` brought along when started from an npm script, `.venv\Scripts` after venv activation). In Edit mode, writing workspace files is approval-free, so a
 *   same-name program in these directories could be written first and then executed via a read-only command; any candidate file in any of them refuses, regardless of PATH order.
 * - Candidate files are probed one by one with lstat, never enumerating directories: case and 8.3 short names match by the same rules as CMD, by the filesystem,
 *   and the cost does not grow with directory size. The capability judgment interface is synchronous, so only synchronous IO can be used here.
 */
function isExternalLookupSafe(
  token: string,
  lookupName: string,
  context: CmdReadonlyContext,
  host: CmdReadonlyHost,
): boolean {
  const workingDirectory = context.workingDirectory;
  if (!workingDirectory) return false;
  const pathEntries = splitPathEntries(readEnv(host.env, "PATH"));
  if (!pathEntries.every(isDriveQualifiedPathEntry)) return false;

  const writableRoots = [workingDirectory, context.workspaceRoot]
    .filter((root): root is string => Boolean(root))
    .map((root) => canonicalDirectory(root) ?? resolve(root));
  const searchDirectories = [workingDirectory];
  for (const entry of pathEntries) {
    const directory = canonicalDirectory(entry);
    if (directory === undefined) continue;
    if (writableRoots.some((root) => isWithin(directory, root, host))) {
      searchDirectories.push(entry);
      continue;
    }
    // When a drive-letter entry realpaths into a UNC / device namespace (a mapped drive, a junction pointing at a share),
    // text comparison cannot prove it does not point back at the workspace (e.g. \\localhost\C$); undecidable refuses.
    if (/^[\\/]{2}/.test(directory)) return false;
  }
  const candidates = executableCandidates(token, lookupName, readEnv(host.env, "PATHEXT"));
  return !searchDirectories.some((directory) =>
    candidates.some((name) => isExistingNonDirectory(join(directory, name))),
  );
}

function executableCandidates(
  token: string,
  lookupName: string,
  pathext: string | undefined,
): string[] {
  const extensions = (pathext || DEFAULT_PATHEXT)
    .split(";")
    .map((extension) => extension.trim().toLowerCase())
    .filter((extension) => extension.startsWith("."));
  const lowerToken = token.toLowerCase();
  return [
    ...new Set([
      lookupName,
      lowerToken,
      ...extensions.map((extension) => `${lookupName}${extension}`),
      ...extensions.map((extension) => `${lowerToken}${extension}`),
    ]),
  ];
}

function isExistingNonDirectory(path: string): boolean {
  try {
    return !lstatSync(path).isDirectory();
  } catch {
    return false;
  }
}

const WINDOWS_DRIVE_PATH = /^[A-Za-z]:[\\/]/;

/** The Windows PATH entries this policy accepts: only full drive-letter paths (`C:\...`), no UNC, no `\\?\`, `\\.\` prefixes.*/
export function isDriveQualifiedWindowsPathEntry(entry: string): boolean {
  return WINDOWS_DRIVE_PATH.test(entry);
}

function isDriveQualifiedPathEntry(entry: string): boolean {
  if (isDriveQualifiedWindowsPathEntry(entry)) return true;
  // Only tests reach here in a non-Windows process (host simulated as win32, directories on a POSIX filesystem): treated as native absolute paths.
  return process.platform !== "win32" && entry.startsWith("/") && !entry.startsWith("//");
}

function splitPathEntries(pathValue: string | undefined): string[] {
  if (!pathValue) return [];
  return pathValue
    .split(";")
    .map((entry) => entry.trim().replaceAll('"', ""))
    .filter((entry) => entry.length > 0);
}

/** Resolves symlinks / junctions and short names; undefined when the directory does not exist (no executable file inside).*/
function canonicalDirectory(path: string): string | undefined {
  try {
    return realpathSync.native(resolve(path));
  } catch {
    return undefined;
  }
}

function isWithin(path: string, root: string, host: CmdReadonlyHost): boolean {
  const fold = (value: string) => (host.platform === "win32" ? value.toLowerCase() : value);
  const relation = relative(fold(root), fold(path));
  return relation === "" || (!relation.startsWith("..") && !isAbsolute(relation));
}

function readEnv(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const lowerKey = key.toLowerCase();
  const actualKey = Object.keys(env).find((candidate) => candidate.toLowerCase() === lowerKey);
  return actualKey ? env[actualKey] : undefined;
}
