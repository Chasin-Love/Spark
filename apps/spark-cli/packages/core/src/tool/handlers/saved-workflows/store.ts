// ============================================================
// Saved workflows - the storage layer (scope roots + resolve / enumerate / write).
// ============================================================
//
// All **synchronous** fs. The reason is not laziness: the confirmation window's `prepareApproval` contract is synchronous (core's
// ToolEntry comment: "it inspects the input the executor already holds"), and a run launched from a `saved` source
// must read the script out **before** the window pops - no script means no causality graph, and the user would approve execution on an empty window.
// These files are local, single, and KB-sized; the cost of a synchronous read is far below opening a second asynchronous approval path for it.
// Core's handler side already has a precedent of the same shape (readFileSync in bash-git-runtime-safety.ts).

import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  SAVED_WORKFLOW_FILE_EXTENSION,
  SAVED_WORKFLOW_GLOBAL_DIR,
  SAVED_WORKFLOW_MAX_NAME_CHARS,
  SAVED_WORKFLOW_PROJECT_DIR,
  isValidSavedWorkflowName,
  type SavedWorkflowEntry,
  type SavedWorkflowInvalidEntry,
  type SavedWorkflowMeta,
  type SavedWorkflowScope,
  type SavedWorkflowShadowing,
} from "@spark/contracts";
import { parseSavedWorkflow, serializeSavedWorkflow } from "./frontmatter.js";

/** One lookup root: a scope label + an absolute directory. */
export interface SavedWorkflowRoot {
  scope: SavedWorkflowScope;
  dir: string;
}

/**
 * Optional argument of `savedWorkflowRoots` / the derived functions. `homeDir` is injected only for tests: production always takes
 * `os.homedir()` (the home directory of the machine the agent process runs on), and follows **no** `storage.dir` config.
 */
export interface SavedWorkflowRootsOptions {
  homeDir?: string;
}

/**
 * This session's lookup roots, **in priority order**: `[project, global]`.
 *
 * Project files land in the session working directory's `.spark/workflows/`; global files in the home directory's `~/.spark/workflows/`.
 * All lookups are first-wins in order: the project's copy always beats the global one (same-name shadowing).
 */
export function savedWorkflowRoots(
  cwd: string,
  options?: SavedWorkflowRootsOptions,
): SavedWorkflowRoot[] {
  return [
    { scope: "project", dir: join(cwd, SAVED_WORKFLOW_PROJECT_DIR) },
    { scope: "global", dir: join(options?.homeDir ?? homedir(), SAVED_WORKFLOW_GLOBAL_DIR) },
  ];
}

/** A single scope's lookup root. Scope is a known enum and necessarily present in `savedWorkflowRoots`. */
export function savedWorkflowRoot(
  cwd: string,
  scope: SavedWorkflowScope,
  options?: SavedWorkflowRootsOptions,
): SavedWorkflowRoot {
  const root = savedWorkflowRoots(cwd, options).find((candidate) => candidate.scope === scope);
  // scope is a SavedWorkflowScope enum member, roots covers every member, and find cannot come up empty.
  return root!;
}

/** A successfully parsed saved definition. */
export interface ResolvedSavedWorkflow {
  name: string;
  path: string;
  scope: SavedWorkflowScope;
  meta: SavedWorkflowMeta;
  script: string;
  /**
   * The file's original text (metadata block + body), **byte for byte**. A draft copy takes exactly this: the copy must be identical
   * to the bytes just read; re-serializing would let the `args` defaults, comments and hand-laid YAML drift in the copy, and
   * that copy is precisely what the model will hand back via `path` next.
   */
  source: string;
  /** The line count before the body; added when diagnostics convert to file lines (see {@link parseSavedWorkflow}). */
  bodyLineOffset: number;
}

export type SavedWorkflowResolveFailure =
  | { ok: false; reason: "invalid_name"; detail: string }
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "parse_error"; path: string; detail: string }
  | { ok: false; reason: "read_error"; path: string; detail: string };

export type SavedWorkflowResolveResult =
  | ({ ok: true } & ResolvedSavedWorkflow)
  | SavedWorkflowResolveFailure;

export interface SavedWorkflowListResult {
  entries: SavedWorkflowEntry[];
  invalid: SavedWorkflowInvalidEntry[];
}

/** Name -> filename. The name already passed {@link isValidSavedWorkflowName}; no fallback here. */
export function savedWorkflowFileName(name: string): string {
  return `${name}${SAVED_WORKFLOW_FILE_EXTENSION}`;
}

/**
 * A name's destination under a given root. Write side and read side share it - each side joining its own path is the
 * classic cause of "saved fine but won't read back".
 */
export function savedWorkflowPath(root: SavedWorkflowRoot, name: string): string {
  return join(root.dir, savedWorkflowFileName(name));
}

/**
 * Resolves a saved workflow by name.
 *
 * The name passes the legality check before joining the path: this order is the path-traversal defense itself, not input-hygiene pedantry -
 * `../../.ssh/id_rsa` joined into join is a readable absolute path already.
 *
 * Given `scope`: only that root is searched (the hub's and `saved.scope`'s directed lookup); not given: both roots in order, first-wins.
 */
export function resolveSavedWorkflow(options: {
  cwd: string;
  name: string;
  scope?: SavedWorkflowScope;
  homeDir?: string;
}): SavedWorkflowResolveResult {
  const { cwd, name, scope, homeDir } = options;
  if (!isValidSavedWorkflowName(name)) {
    return {
      ok: false,
      reason: "invalid_name",
      detail: `workflow names may only contain letters, digits, '.', '-' and '_', and must be 1-${SAVED_WORKFLOW_MAX_NAME_CHARS} characters`,
    };
  }

  const roots =
    scope === undefined
      ? savedWorkflowRoots(cwd, { homeDir })
      : [savedWorkflowRoot(cwd, scope, { homeDir })];

  for (const root of roots) {
    const path = savedWorkflowPath(root, name);
    let source: string;
    try {
      source = readFileSync(path, "utf8");
    } catch (error) {
      // Not in this root, look at the next. Other read errors (permissions, is-a-directory) are **this** file's problem - say so rather than
      // pretend it was not found: "not found" would send the user checking a name that actually exists.
      if (isNotFound(error)) continue;
      return { ok: false, reason: "read_error", path, detail: describeError(error) };
    }

    const parsed = parseSavedWorkflow(source);
    if (!parsed.ok) {
      return { ok: false, reason: "parse_error", path, detail: parsed.detail };
    }
    return {
      ok: true,
      name,
      path,
      scope: root.scope,
      meta: parsed.meta,
      script: parsed.script,
      source,
      bodyLineOffset: parsed.bodyLineOffset,
    };
  }

  return { ok: false, reason: "not_found" };
}

/**
 * Enumerates saved definitions (a flat scan at depth 1, no recursion into subdirectories).
 *
 * Bad files go into `invalid` instead of throwing: these files are hand-edited by the user, and one typo should not vanish the whole list.
 *
 * Without `scope`: both roots in order, same-name definitions first-wins, and the shadowed copy does **not** appear in the list - what the list must say
 * is "what calling this name will run", not "how many copies sit on disk". With `scope`: only that root is scanned, with **no** shadowing
 * (the hub's global group must see the copy shadowed by the project file).
 */
export function listSavedWorkflows(options: {
  cwd: string;
  scope?: SavedWorkflowScope;
  homeDir?: string;
}): SavedWorkflowListResult {
  const entries: SavedWorkflowEntry[] = [];
  const invalid: SavedWorkflowInvalidEntry[] = [];
  const claimed = new Set<string>();

  const roots =
    options.scope === undefined
      ? savedWorkflowRoots(options.cwd, { homeDir: options.homeDir })
      : [savedWorkflowRoot(options.cwd, options.scope, { homeDir: options.homeDir })];

  for (const root of roots) {
    let fileNames: string[];
    try {
      fileNames = readdirSync(root.dir);
    } catch (error) {
      // A missing directory is the norm (most projects have never saved a workflow), not an error.
      if (isNotFound(error)) continue;
      invalid.push({ path: root.dir, reason: describeError(error) });
      continue;
    }

    // readdir's order is filesystem-dependent; sorting keeps the list identical on two machines.
    for (const fileName of [...fileNames].sort()) {
      if (!fileName.endsWith(SAVED_WORKFLOW_FILE_EXTENSION)) continue;
      const name = fileName.slice(0, -SAVED_WORKFLOW_FILE_EXTENSION.length);
      const path = join(root.dir, fileName);

      if (!isValidSavedWorkflowName(name)) {
        invalid.push({ path, reason: "file name is not a usable workflow name" });
        continue;
      }
      // Already claimed by a higher-priority scope: this copy cannot run, so it is not listed.
      if (claimed.has(name)) continue;

      let source: string;
      try {
        source = readFileSync(path, "utf8");
      } catch (error) {
        // A directory entry that exists but will not read (a subdirectory, permissions) - not "absent", "broken".
        invalid.push({ path, reason: describeError(error) });
        continue;
      }

      const parsed = parseSavedWorkflow(source);
      if (!parsed.ok) {
        invalid.push({ path, reason: `${parsed.reason}: ${parsed.detail}` });
        continue;
      }

      claimed.add(name);
      entries.push({
        name,
        description: parsed.meta.description,
        ...(parsed.meta.whenToUse === undefined ? {} : { whenToUse: parsed.meta.whenToUse }),
        ...(parsed.meta.args === undefined ? {} : { args: parsed.meta.args }),
        scope: root.scope,
        path,
      });
    }
  }

  return { entries, invalid };
}

/**
 * Writes a saved definition, returning the destination and "whether this was an overwrite".
 *
 * `scope` decides which root it lands in (default `project`, preserving existing semantics). Scope is now **the write side's choice** - the model
 * fills it as required in SaveWorkflow.
 */
export function saveSavedWorkflow(options: {
  cwd: string;
  name: string;
  meta: SavedWorkflowMeta;
  script: string;
  scope?: SavedWorkflowScope;
  homeDir?: string;
}): { path: string; scope: SavedWorkflowScope; overwritten: boolean } {
  const root = savedWorkflowRoot(options.cwd, options.scope ?? "project", {
    homeDir: options.homeDir,
  });
  const path = savedWorkflowPath(root, options.name);
  mkdirSync(root.dir, { recursive: true });
  const overwritten = fileExists(path);
  writeFileSync(path, serializeSavedWorkflow(options.meta, options.script), "utf8");
  return { path, scope: root.scope, overwritten };
}

/** Whether the target already exists (the confirmation window must say "overwrite" and "create" as two different things). Defaults to the project file. */
export function savedWorkflowExists(options: {
  cwd: string;
  name: string;
  scope?: SavedWorkflowScope;
  homeDir?: string;
}): boolean {
  if (!isValidSavedWorkflowName(options.name)) return false;
  const root = savedWorkflowRoot(options.cwd, options.scope ?? "project", {
    homeDir: options.homeDir,
  });
  return fileExists(savedWorkflowPath(root, options.name));
}

/**
 * When saving to `scope`, whether the other file already has a same-named definition (the shadowing fact, for the confirmation window to show).
 *
 * Saving a project file while a global same-name exists -> `hides_global` (the project file wins in this project); saving a global file while a project same-name exists
 * -> `hidden_by_project` (it cannot run in this project). Neither -> `undefined`.
 */
export function findSavedWorkflowShadowing(options: {
  cwd: string;
  name: string;
  scope: SavedWorkflowScope;
  homeDir?: string;
}): SavedWorkflowShadowing | undefined {
  if (!isValidSavedWorkflowName(options.name)) return undefined;
  const otherScope: SavedWorkflowScope = options.scope === "project" ? "global" : "project";
  const otherRoot = savedWorkflowRoot(options.cwd, otherScope, { homeDir: options.homeDir });
  if (!fileExists(savedWorkflowPath(otherRoot, options.name))) return undefined;
  return options.scope === "project" ? "hides_global" : "hidden_by_project";
}

/** The result of moving a global file back into the project file. */
export type SavedWorkflowMoveResult =
  | { ok: true; from: string; to: string }
  | { ok: false; reason: "invalid_name"; detail: string }
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "target_exists"; path: string }
  | { ok: false; reason: "read_error" | "write_error"; path: string; detail: string };

/**
 * Moves the global root's `name` into `cwd`'s project root (**this direction only**).
 *
 * The reverse (project -> global) is not a file move: project files mostly reference this repo's paths / commands / conventions, and moving one byte-for-byte yields
 * a global definition bound to break in any other project. That direction is the model's generalization ("promote to global": the GUI opens a
 * new session in that project with a generalization prompt, and the model re-saves a global file via SaveWorkflow). Global -> project is specialization: a global definition keeps running in any project, so it stays a file move.
 *
 * **Moved byte for byte** (no parse, no reserialize): frontmatter stores no scope, so moving is just moving the file.
 * `renameSync` first, falling back to read->write->delete across devices (EXDEV). An existing target is refused (no overwrite: overwriting is
 * an act only SaveWorkflow gets through the confirmation window). The name passes the legality check first - the path-traversal defense itself.
 */
export function moveSavedWorkflow(options: {
  cwd: string;
  name: string;
  homeDir?: string;
}): SavedWorkflowMoveResult {
  const { cwd, name, homeDir } = options;
  if (!isValidSavedWorkflowName(name)) {
    return {
      ok: false,
      reason: "invalid_name",
      detail: `workflow names may only contain letters, digits, '.', '-' and '_', and must be 1-${SAVED_WORKFLOW_MAX_NAME_CHARS} characters`,
    };
  }

  const fromRoot = savedWorkflowRoot(cwd, "global", { homeDir });
  const toRoot = savedWorkflowRoot(cwd, "project", { homeDir });
  const fromPath = savedWorkflowPath(fromRoot, name);
  const toPath = savedWorkflowPath(toRoot, name);

  if (!fileExists(fromPath)) return { ok: false, reason: "not_found" };
  if (fileExists(toPath)) return { ok: false, reason: "target_exists", path: toPath };

  try {
    mkdirSync(toRoot.dir, { recursive: true });
  } catch (error) {
    return { ok: false, reason: "write_error", path: toPath, detail: describeError(error) };
  }

  try {
    renameSync(fromPath, toPath);
    return { ok: true, from: fromPath, to: toPath };
  } catch (error) {
    // Across devices (e.g. home directory and project on different mounts) rename reports EXDEV: the read->write->delete fallback carries it over,
    // read and write failing separately, so the upper layer can say "source unreadable" and "destination unwritable" as two different things.
    if ((error as NodeJS.ErrnoException | undefined)?.code !== "EXDEV") {
      return { ok: false, reason: "write_error", path: toPath, detail: describeError(error) };
    }
  }

  let bytes: Buffer;
  try {
    bytes = readFileSync(fromPath);
  } catch (error) {
    return { ok: false, reason: "read_error", path: fromPath, detail: describeError(error) };
  }
  try {
    writeFileSync(toPath, bytes);
    unlinkSync(fromPath);
  } catch (error) {
    return { ok: false, reason: "write_error", path: toPath, detail: describeError(error) };
  }
  return { ok: true, from: fromPath, to: toPath };
}

function fileExists(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function isNotFound(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  // ENOTDIR: a path segment in the middle is a file (someone made `.spark/workflows` a file). For lookup purposes the same thing as
  // "directory does not exist".
  return code === "ENOENT" || code === "ENOTDIR";
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
