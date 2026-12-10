import { createHash } from "node:crypto";
import { constants, existsSync, statSync } from "node:fs";
import { access, open, readFile, stat } from "node:fs/promises";
import { basename, dirname, extname, join, posix, resolve } from "node:path";
import { z } from "zod";

export const WORKSPACE_HOOK_DIGEST_SCHEMA_VERSION = 1 as const;
export const DEFAULT_WORKSPACE_HOOK_TIMEOUT_MS = 60_000;
export const DEFAULT_WORKSPACE_HOOK_MAX_OUTPUT_BYTES = 32_768;
export const WORKSPACE_HOOK_EVENT_NAMES = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PermissionRequest",
  "PostToolUse",
  "PostToolUseFailure",
  "Stop",
] as const;

export type WorkspaceHookEventName = (typeof WORKSPACE_HOOK_EVENT_NAMES)[number];
export type WorkspaceHookConfigFileKind = "forge.json" | ".spark/config.json" | "explicit";

const positiveNumberSchema = z.number().finite().positive();

export const workspaceHookProcessConfigSchema = z
  .object({
    type: z.literal("process"),
    command: z.string().min(1),
    enabled: z.boolean().optional(),
    args: z.array(z.string()).optional(),
    timeoutMs: positiveNumberSchema.optional(),
    statusMessage: z.string().min(1).optional(),
    // Whether to let through or block when the hook itself errors (HookOnError of contracts); effective only for PreToolUse.
    onError: z.enum(["allow", "deny"]).optional(),
  })
  .passthrough();

export const workspaceHookCommandConfigSchema = z
  .object({
    type: z.literal("command"),
    command: z.string().min(1),
    enabled: z.boolean().optional(),
    async: z.boolean().optional(),
    shell: z.union([z.literal(true), z.string().min(1)]).optional(),
    timeout: positiveNumberSchema.optional(),
    timeoutMs: positiveNumberSchema.optional(),
    statusMessage: z.string().min(1).optional(),
    // Whether to let through or block when the hook itself errors (HookOnError of contracts); effective only for PreToolUse.
    onError: z.enum(["allow", "deny"]).optional(),
  })
  .passthrough();

export const workspaceHookMatcherConfigSchema = z
  .object({
    // An empty string means the same as an omitted field, and the workspace trust summary should use the same matching condition.
    matcher: z
      .string()
      .transform((matcher) => matcher || undefined)
      .optional(),
    hooks: z
      .array(
        z.discriminatedUnion("type", [
          workspaceHookProcessConfigSchema,
          workspaceHookCommandConfigSchema,
        ]),
      )
      .min(1),
  })
  .strict();

export const workspaceHooksConfigSchema = z
  .object({
    enabled: z.boolean().optional(),
    timeoutMs: positiveNumberSchema.optional(),
    maxOutputBytes: positiveNumberSchema.optional(),
    events: z
      .object({
        SessionStart: z.array(workspaceHookMatcherConfigSchema).optional(),
        UserPromptSubmit: z.array(workspaceHookMatcherConfigSchema).optional(),
        PreToolUse: z.array(workspaceHookMatcherConfigSchema).optional(),
        PermissionRequest: z.array(workspaceHookMatcherConfigSchema).optional(),
        PostToolUse: z.array(workspaceHookMatcherConfigSchema).optional(),
        PostToolUseFailure: z.array(workspaceHookMatcherConfigSchema).optional(),
        Stop: z.array(workspaceHookMatcherConfigSchema).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export type WorkspaceHookDefinition =
  | z.infer<typeof workspaceHookCommandConfigSchema>
  | z.infer<typeof workspaceHookProcessConfigSchema>;
export type WorkspaceHooksConfig = z.infer<typeof workspaceHooksConfigSchema>;

export interface WorkspaceHookSourceInput {
  canonicalPath: string;
  baseDir: string;
  discoveryOrder: number;
  configFileKind: WorkspaceHookConfigFileKind;
  explicitProjectConfig: boolean;
  editable: boolean;
  hooks: WorkspaceHooksConfig;
}

export interface WorkspaceHookRuntimeRoot {
  enabled: boolean;
  timeoutMs: number;
  maxOutputBytes: number;
}

export interface WorkspaceHookConfigPathRef {
  path: string;
  explicitProjectConfig: boolean;
}

export interface WorkspaceHookSourceReadError {
  path: string;
  error: unknown;
}

export function resolveWorkspaceHookTimeoutMs(
  hook: Pick<WorkspaceHookDefinition, "type" | "timeoutMs"> & { timeout?: number },
  defaultTimeoutMs: number,
): number {
  const timeoutMs =
    hook.timeoutMs ??
    (hook.type === "command" && hook.timeout !== undefined
      ? hook.timeout * 1000
      : defaultTimeoutMs);
  return Math.max(1, Math.round(timeoutMs));
}

export function resolveWorkspaceHookMaxOutputBytes(maxOutputBytes: number): number {
  return Math.max(1, Math.round(maxOutputBytes));
}

/** Mirrors config-merger's hooks root semantics without materializing any callback. */
export function resolveWorkspaceHookRuntimeRoot(
  roots: readonly (
    | Partial<Pick<WorkspaceHooksConfig, "enabled" | "timeoutMs" | "maxOutputBytes">>
    | undefined
  )[],
): WorkspaceHookRuntimeRoot {
  let enabled = false;
  let timeoutMs = DEFAULT_WORKSPACE_HOOK_TIMEOUT_MS;
  let maxOutputBytes = DEFAULT_WORKSPACE_HOOK_MAX_OUTPUT_BYTES;

  for (const root of roots) {
    if (!root) continue;
    if (root.enabled === true) enabled = true;
    if (root.timeoutMs !== undefined) timeoutMs = root.timeoutMs;
    if (root.maxOutputBytes !== undefined) maxOutputBytes = root.maxOutputBytes;
  }

  return {
    enabled,
    timeoutMs: Math.max(1, Math.round(timeoutMs)),
    maxOutputBytes: resolveWorkspaceHookMaxOutputBytes(maxOutputBytes),
  };
}

export function resolveWorkspaceHookConfiguredGates(input: {
  sourceEnabled?: boolean;
  declarationEnabled?: boolean;
  runtimeHooksEnabled: boolean;
}) {
  const sourceRootEnabled = input.sourceEnabled !== false;
  const declarationEnabled = input.declarationEnabled !== false;
  return {
    sourceRootEnabled,
    declarationEnabled,
    runtimeHooksEnabled: input.runtimeHooksEnabled,
    configuredEnabled: sourceRootEnabled && declarationEnabled && input.runtimeHooksEnabled,
  };
}

/**
 * Generate workspace hook candidate file paths from the list of discovered config directories.
 * A pure function shared by sync/async discovery, ensuring the candidate file name and ordering rules are maintained in only one place
 * (sync/async share the same flatMap, so the generation rules of candidate paths do not diverge).
 */
function buildWorkspaceHookCandidatePaths(directories: readonly string[]): string[] {
  return directories.flatMap((directory) => [
    join(directory, "forge.json"),
    join(directory, ".spark", "config.json"),
  ]);
}

/**
 * De-duplicate the discovered config refs by normalized path, keeping the first occurrence.
 *
 * When the explicit projectConfigPath happens to point to a file already discovered by auto-discovery,
 * the same file appears twice with different explicitProjectConfig marks, and after entering the snapshot it produces a duplicate
 * sourceFile and a duplicate declaration, making bundleDigest diverge.
 *
 * De-duplication policy: keep the first occurrence (auto-discovered entries first, explicit after), and drop later duplicates.
 * The relative order of the remaining entries must not change: discoveryOrder and explicitProjectConfig are both digest inputs,
 * and any reordering would invalidate existing trust records (the user would be prompted for all Hooks again). For a workspace without an explicit path,
 * auto-discovery itself produces no duplicates, this function is a no-op, and bundleDigest does not change.
 */
function deduplicateWorkspaceHookConfigRefs(
  refs: readonly WorkspaceHookConfigPathRef[],
): WorkspaceHookConfigPathRef[] {
  const seen = new Set<string>();
  const result: WorkspaceHookConfigPathRef[] = [];
  for (const ref of refs) {
    const resolved = resolve(ref.path);
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    result.push(ref);
  }
  return result;
}

export function discoverWorkspaceHookConfigPaths(input: {
  workingDirectory: string;
  explicitProjectConfigPath?: string;
}): WorkspaceHookConfigPathRef[] {
  const start = resolve(input.workingDirectory);
  const refs = buildWorkspaceHookCandidatePaths(getProjectConfigDirectories(start))
    .filter((path) => existsSync(path))
    .map((path) => ({ path, explicitProjectConfig: false }));

  if (input.explicitProjectConfigPath) {
    const explicitPath = resolve(input.explicitProjectConfigPath);
    if (existsSync(explicitPath)) refs.push({ path: explicitPath, explicitProjectConfig: true });
  }
  return deduplicateWorkspaceHookConfigRefs(refs);
}

export function createWorkspaceHookSourceInput(input: {
  path: string;
  workingDirectory: string;
  hooks: WorkspaceHooksConfig;
  discoveryOrder: number;
  explicitProjectConfig?: boolean;
}): WorkspaceHookSourceInput {
  const canonicalPath = resolve(input.path);
  const explicitProjectConfig = input.explicitProjectConfig === true;
  const configDirectory = dirname(canonicalPath);
  return {
    canonicalPath,
    baseDir: basename(configDirectory) === ".spark" ? dirname(configDirectory) : configDirectory,
    discoveryOrder: input.discoveryOrder,
    configFileKind: explicitProjectConfig
      ? "explicit"
      : basename(canonicalPath) === "forge.json"
        ? "forge.json"
        : ".spark/config.json",
    explicitProjectConfig,
    editable:
      !explicitProjectConfig &&
      canonicalPath === resolve(input.workingDirectory, ".spark", "config.json"),
    hooks: input.hooks,
  };
}

export async function readWorkspaceHookProjectSources(input: {
  workingDirectory: string;
  explicitProjectConfigPath?: string;
}): Promise<{ sources: WorkspaceHookSourceInput[]; errors: WorkspaceHookSourceReadError[] }> {
  const refs = await discoverWorkspaceHookConfigPathsAsync(input);
  const sources: WorkspaceHookSourceInput[] = [];
  const errors: WorkspaceHookSourceReadError[] = [];

  for (const [discoveryOrder, ref] of refs.entries()) {
    try {
      const value = JSON.parse(await readFile(ref.path, "utf8")) as unknown;
      if (!isRecord(value) || value.hooks === undefined) continue;
      sources.push(
        createWorkspaceHookSourceInput({
          path: ref.path,
          workingDirectory: input.workingDirectory,
          hooks: workspaceHooksConfigSchema.parse(value.hooks),
          discoveryOrder,
          explicitProjectConfig: ref.explicitProjectConfig,
        }),
      );
    } catch (error) {
      errors.push({ path: ref.path, error });
    }
  }
  return { sources, errors };
}

export async function discoverWorkspaceHookConfigPathsAsync(input: {
  includeMissing?: boolean;
  workingDirectory: string;
  explicitProjectConfigPath?: string;
}): Promise<WorkspaceHookConfigPathRef[]> {
  const start = resolve(input.workingDirectory);
  const candidates = buildWorkspaceHookCandidatePaths(
    await getProjectConfigDirectoriesAsync(start),
  );
  const refs: WorkspaceHookConfigPathRef[] = [];
  for (const path of candidates) {
    if (input.includeMissing || (await pathExists(path)))
      refs.push({ path, explicitProjectConfig: false });
  }
  if (input.explicitProjectConfigPath) {
    const explicitPath = resolve(input.explicitProjectConfigPath);
    if (input.includeMissing || (await pathExists(explicitPath))) {
      refs.push({ path: explicitPath, explicitProjectConfig: true });
    }
  }
  return deduplicateWorkspaceHookConfigRefs(refs);
}

async function getProjectConfigDirectoriesAsync(start: string): Promise<string[]> {
  const directories: string[] = [];
  let current = start;
  while (true) {
    directories.push(current);
    if (await hasWorktreeMarkerAsync(current)) return directories.reverse();
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return [start];
}

async function hasWorktreeMarkerAsync(directory: string): Promise<boolean> {
  try {
    const stats = await stat(join(directory, ".git"));
    return stats.isDirectory() || stats.isFile();
  } catch (error) {
    if (isNodeError(error, "ENOENT")) return false;
    return false;
  }
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function isNodeError(error: unknown, code: string): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error && error.code === code;
}

function getProjectConfigDirectories(start: string): string[] {
  const directories: string[] = [];
  let current = start;
  while (true) {
    directories.push(current);
    if (hasWorktreeMarker(current)) return directories.reverse();
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return [start];
}

function hasWorktreeMarker(directory: string): boolean {
  const marker = join(directory, ".git");
  try {
    if (!existsSync(marker)) return false;
    const stats = statSync(marker);
    return stats.isDirectory() || stats.isFile();
  } catch {
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The content binding of the direct entry script of a Hook (docs/specs/workspace-hook-trust.md §12.9, D24).
 *
 * Fixes ZP-20261110-06: the declaration digest originally did not include the script content, so when the declaration was unchanged and only the script was replaced, the old Trust kept allowing it.
 * Only direct entries that the declaration itself can determine are recognized here; general Shell syntax is not parsed, and files pointed to by other arguments are not read;
 * the recognition result enters only the digest and the pre-dispatch recheck, and does not rewrite the command actually executed.
 */

export type WorkspaceHookScriptState =
  | { kind: "file"; sha256: string }
  | { kind: "missing" }
  | { kind: "unverifiable" };

export interface WorkspaceHookScriptEntry {
  /** A POSIX path relative to the execution cwd. */
  path: string;
  state: WorkspaceHookScriptState;
}

const SCRIPT_INTERPRETERS = new Set([
  "sh",
  "bash",
  "zsh",
  "node",
  "python",
  "python3",
  "ruby",
  "perl",
]);
const PROJECT_DIR_VARIABLES = ["SPARK_PROJECT_DIR", "CLAUDE_PROJECT_DIR"] as const;
// The process does not go through a shell, and `${VAR}` is expanded by the Runtime as text into cwd, passed as a single argv.
const PROCESS_PROJECT_DIR_PREFIXES = PROJECT_DIR_VARIABLES.map((name) => `\${${name}}/`);
// Reason for the fix (round 5 SG-01): the command is executed through a shell, and an unquoted $VAR is split by the shell on spaces in cwd;
// ${VAR} is first textually substituted into the command, and a " $ backtick in cwd is still interpreted by the shell. Only "$VAR"/ expanded by the shell inside quotes is kept.
const COMMAND_PROJECT_DIR_PREFIXES = PROJECT_DIR_VARIABLES.map((name) => `"$${name}"/`);
// As soon as a character outside this character set appears (quotes, $, %, ;, |, &, redirection, wildcards, \, newline, non-ASCII whitespace etc.),
// the whole command is not recognized. On Windows the command does not enter recognition (see below), and here it is narrowed only by POSIX shell.
const SAFE_COMMAND_TOKEN = /^[A-Za-z0-9_./@+=:,-]*$/u;
const SCRIPT_PATH_TOKEN = /^[A-Za-z0-9_./-]+$/u;
const MAX_SCRIPT_BYTES = 16 * 1024 * 1024;
const DISCOVERY_READ_BUDGET_MS = 5_000;
// The upper limit of entry scripts read at the same time: with many Hooks, avoid opening too many files at once and triggering EMFILE, affecting other I/O in the process;
// a hung read that cannot be cancelled (such as a stuck fstat) also occupies at most this many handles.
const MAX_CONCURRENT_SCRIPT_READS = 8;

export function workspaceHookReviewItemId(
  sourceFileIndex: number,
  event: string,
  matcherIndex: number,
  hookIndex: number,
): string {
  return `workspace-hook-${sourceFileIndex}-${event}-${matcherIndex}-${hookIndex}`;
}

/** Recognize the declared direct entry script; returns a path relative to the execution cwd, and undefined when it cannot be recognized. */
export function identifyWorkspaceHookScriptPath(
  hook: WorkspaceHookDefinition,
  /** The platform the Hook actually runs on; the Settings of a remote workspace are also computed remotely, and the two sides agree. */
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  if (hook.type === "process") {
    if (SCRIPT_INTERPRETERS.has(hook.command)) {
      const script = hook.args?.[0];
      if (script === undefined || script.startsWith("-")) return undefined;
      return normalizeScriptPath(script, PROCESS_PROJECT_DIR_PREFIXES, true);
    }
    // On Windows, PATHEXT appends .cmd/.exe etc. to a path without an extension, and what is executed is not the bound file.
    if (platform === "win32" && !extname(hook.command)) return undefined;
    return normalizeScriptPath(hook.command, PROCESS_PROJECT_DIR_PREFIXES, false);
  }
  // Reason for the fix (round 4 CR-01): on Windows the command is parsed by cmd.exe, which treats / as a switch, first looks up a same-named
  // .cmd/.bat in cwd, expands %VAR%, and treats , = as separators. Earlier rounds approximated cmd.exe rule by rule with character rules, and every round found a new divergence.
  // Now on Windows the command never recognizes an entry, and goes back to declaration-level trust; when content binding is needed, use the process form instead (spec §12.9).
  if (platform === "win32" || typeof hook.shell === "string") return undefined;
  // Reason for the fix (CR SG-01, round 2 CR-01): split only on the ASCII space and tab that the shell's default word splitting uses.
  // It used to split on \s, and newline, NBSP, the full-width space, \v etc. were swallowed as separators and bypassed the character check; the shell does not split on them,
  // so the bound file and the file actually executed would differ. Now they stay inside the token and are rejected by SAFE_COMMAND_TOKEN.
  const tokens = hook.command.replace(/^[ \t]+|[ \t]+$/gu, "").split(/[ \t]+/u);
  if (
    tokens.some(
      (token) => !SAFE_COMMAND_TOKEN.test(stripPrefix(token, COMMAND_PROJECT_DIR_PREFIXES).rest),
    )
  ) {
    return undefined;
  }
  const [first, second] = tokens;
  if (first === undefined) return undefined;
  if (SCRIPT_INTERPRETERS.has(first)) {
    if (second === undefined || second.startsWith("-")) return undefined;
    return normalizeScriptPath(second, COMMAND_PROJECT_DIR_PREFIXES, true);
  }
  return normalizeScriptPath(first, COMMAND_PROJECT_DIR_PREFIXES, false);
}

/**
 * Read the entry script state. The path is joined directly under cwd, with no symlink resolution, consistent with the semantics of the child process opening the file.
 * Only a regular file read completely is `file`; cancellation, timeout, over-limit and other errors are all treated as `unverifiable`.
 */
export async function readWorkspaceHookScriptState(
  cwd: string,
  path: string,
  signal?: AbortSignal,
): Promise<WorkspaceHookScriptState> {
  if (signal?.aborted) return { kind: "unverifiable" };
  const absolutePath = join(cwd, path);
  try {
    // stat first and then open: opening a FIFO directly would block the reading thread.
    const info = await stat(absolutePath);
    if (!info.isFile() || info.size > MAX_SCRIPT_BYTES) return { kind: "unverifiable" };
    const handle = await open(absolutePath, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
    try {
      // When the caller has already given up waiting at the deadline, a late handle is closed directly.
      if (signal?.aborted) return { kind: "unverifiable" };
      const opened = await handle.stat();
      if (!opened.isFile()) return { kind: "unverifiable" };
      const hash = createHash("sha256");
      let total = 0;
      for await (const chunk of handle.createReadStream({ autoClose: false, signal })) {
        total += (chunk as Buffer).length;
        if (total > MAX_SCRIPT_BYTES) return { kind: "unverifiable" };
        hash.update(chunk as Buffer);
      }
      if (signal?.aborted) return { kind: "unverifiable" };
      return { kind: "file", sha256: hash.digest("hex") };
    } finally {
      await handle.close();
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (!signal?.aborted && (code === "ENOENT" || code === "ENOTDIR")) return { kind: "missing" };
    return { kind: "unverifiable" };
  }
}

/**
 * Read the state of all recognizable entries under the workspace root directory, indexed by reviewItemId.
 * Settings, CLI Runtime, toggle rebuild and CLI trust must all go through this function, to guarantee digest parity (D20).
 */
export async function readWorkspaceHookScriptStates(input: {
  workspacePath: string;
  sources: readonly WorkspaceHookSourceInput[];
}): Promise<Map<string, WorkspaceHookScriptState>> {
  const pathsById = new Map<string, string>();
  for (const [sourceFileIndex, source] of input.sources.entries()) {
    for (const event of WORKSPACE_HOOK_EVENT_NAMES) {
      for (const [matcherIndex, matcher] of (source.hooks.events?.[event] ?? []).entries()) {
        for (const [hookIndex, hook] of matcher.hooks.entries()) {
          const path = identifyWorkspaceHookScriptPath(hook);
          if (path === undefined) continue;
          pathsById.set(
            workspaceHookReviewItemId(sourceFileIndex, event, matcherIndex, hookIndex),
            path,
          );
        }
      }
    }
  }
  // Reason for the fix (CR-01): stat/open do not respond to a cancel signal, and when the file system is unresponsive, merely sending the signal still waits forever,
  // blocking session initialization and Settings loading. Here each read races against the deadline, and on expiry it is recorded as unverifiable;
  // a late result is ignored, and a late-opened handle is closed by the finally of readWorkspaceHookScriptState.
  const deadline = new AbortController();
  const unverifiable: WorkspaceHookScriptState = { kind: "unverifiable" };
  const expired = new Promise<WorkspaceHookScriptState>((resolve) => {
    deadline.signal.addEventListener("abort", () => resolve(unverifiable), { once: true });
  });
  const timer = setTimeout(() => deadline.abort(), DISCOVERY_READ_BUDGET_MS);
  try {
    const pending = [...new Set(pathsById.values())];
    const stateByPath = new Map<string, WorkspaceHookScriptState>();
    const worker = async () => {
      for (let path = pending.shift(); path !== undefined; path = pending.shift()) {
        // After the deadline, a read that has not started yet immediately gets unverifiable (the signal has already aborted).
        stateByPath.set(
          path,
          await Promise.race([
            readWorkspaceHookScriptState(input.workspacePath, path, deadline.signal),
            expired,
          ]),
        );
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(MAX_CONCURRENT_SCRIPT_READS, pending.length) }, worker),
    );
    const states = new Map<string, WorkspaceHookScriptState>();
    for (const [id, path] of pathsById) states.set(id, stateByPath.get(path) ?? unverifiable);
    return states;
  } finally {
    clearTimeout(timer);
    // Reads still in progress after the end are cancelled together.
    deadline.abort();
  }
}

function normalizeScriptPath(
  value: string,
  prefixes: readonly string[],
  allowBareName: boolean,
): string | undefined {
  const { rest, matched } = stripPrefix(value, prefixes);
  if (!matched && !rest.includes("/")) {
    // A bare name in the direct execution position goes through PATH lookup, and is not a workspace file.
    if (!allowBareName) return undefined;
    // A path-less name after an interpreter may be a subcommand (node inspect x.js loads x.js), and must carry an extension (round 5 CR).
    if (!extname(rest)) return undefined;
  }
  // The script path accepts only the narrowest character set, and does not exclude shell metacharacters one by one ($, \, :, =, ,, @ etc. are all outside the set):
  // so forms such as the `KEY=val cmd` assignment prefix, the Windows drive-relative path C:x and NTFS alternate data streams are never treated as a script.
  if (!SCRIPT_PATH_TOKEN.test(rest) || rest.startsWith("/")) return undefined;
  // The resolution order of parent directory segments and symlinks may change the actual target, so no lexical folding is done, and it is simply not recognized.
  if (rest.split("/").includes("..")) return undefined;
  const normalized = posix.normalize(rest);
  return normalized === "." ? undefined : normalized;
}

function stripPrefix(
  value: string,
  prefixes: readonly string[],
): { rest: string; matched: boolean } {
  const prefix = prefixes.find((candidate) => value.startsWith(candidate));
  return prefix
    ? { rest: value.slice(prefix.length), matched: true }
    : { rest: value, matched: false };
}
