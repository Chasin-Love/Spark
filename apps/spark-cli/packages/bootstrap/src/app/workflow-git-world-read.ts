// ============================================================
// git.* world reads: read-only **by construction**
// ============================================================
// This module is the **pure** half of git world-read: argument validation, fixed-argv construction, and parsing of porcelain-v2 /
// log / path-list output. The side effect (actually spawning a git) stays in workflow-world-read.ts.
//
// Why a pure module: every property here can be pinned individually - "this ops argv is exactly these
// elements", "branch absent on detached HEAD", "`-foo` refused as a base", "a newline-carrying filename passes through verbatim".
// On the execution side they could only be asserted indirectly through a fake port; here they are asserted directly.
//
// ————————————————————————————————————————————————————————————————
// Read-only is **constructed**, not checked
// ————————————————————————————————————————————————————————————————
// This module can only construct the argv of the five allowed subcommands. No path can assemble a shell string, and nowhere
// is a script-given string taken directly as a subcommand or option: the base ref passes a strict charset (leading `-` forbidden, `..` ranges forbidden),
// paths must be workspace-relative and in bounds, and **always** come after `--`. So "cannot write" is a property of what this code can express,
// not a permission check that might someday be forgotten.
//
// ————————————————————————————————————————————————————————————————
// Two output contracts running through the whole module (both settled by measurement, not derived from docs)
// ————————————————————————————————————————————————————————————————
// **1. `-z`: NUL-separated, paths byte-for-byte verbatim.** Without `-z`, `core.quotePath` defaults to true, and git C-quotes
// non-ASCII paths with octal escapes - `doc.md` in Chinese becomes a string of `"\346\226\207..."`. For this repos users
// that is the norm, not the edge. `-z` solves two things at once: paths are no longer quote-escaped, and **filenames containing newlines** no longer
// break line-based splitting (splitting by line would cleave it into two nonexistent paths with no error at all - "rare and silently wrong" is exactly
// the failure shape this code does not accept). Our own `git log` already separates fields with `%x00`, so the family is consistent.
//
// **2. Paths are always handed out "workspace-relative"; the conversion happens once on our side.** Measured: `-z` makes
// `status --porcelain=v2` output **repo-root-relative** paths, and no flag or config changes it back to cwd-relative
// (`status.relativePaths` has no effect on porcelain -z); `diff --name-only` is repo-root-relative by default too; while
// `ls-files --others` is **cwd-relative** by default. Three commands, three bases.
//
// So one unified rule here: **on the wire, always repo-root-relative** (`ls-files` gets `--full-name` to align),
// then one `rev-parse --show-prefix` fetches the workspace-relative-to-repo-root prefix, stripped at parse time. This way
// the "base" exists in exactly one place and one kind, instead of three commands each depending on a different git default - that mix is exactly
// the bug that would make `changedFiles()` emit paths of two bases at once (when the workspace is the repo root the three happen to coincide,
// so it would stay undiscovered until some workspace is a subdirectory).
//
// The only exception is the **patch text** of `git.diff`: not a path list we parse, but a whole output with `a/... b/...`
// headers, where no prefix can be stripped after the fact. That one uses gits own `--relative` to align the base.

import { WorkflowError } from "@spark/dynamic-workflow";

/**
 * One command of a git world read. `argv` does not include `"git"` itself - the executable name is provided by the execution side,
 * so this module never touches a process.
 */
interface GitCommandPlan {
  readonly argv: readonly string[];
}

/** The return shape of `git.status()`. The authoritative declaration is `declare interface GitStatus` in FACADE_DTS. */
export interface GitStatusResult {
  branch?: string;
  clean: boolean;
  staged: string[];
  unstaged: string[];
  untracked: string[];
}

/** One record of `git.log()`. The authoritative declaration is `declare interface GitCommit` in FACADE_DTS. */
export interface GitCommitResult {
  hash: string;
  subject: string;
  author: string;
  date: string;
}

/**
 * The strict charset of a base ref: the first char must be a letter/digit, the rest allows `[A-Za-z0-9._/@^~-]`.
 *
 * No leading `-` is the only **safety-relevant** part of this rule: `-foo` would be read by git as an option, not a ref,
 * and "which options exist" is not ours to decide. No leading `.` either, incidentally blocking `.` / `..` inputs that are neither legal refs
 * nor look unlike ranges.
 *
 * Deliberately excluded: whitespace (no legal reason for whitespace in a ref), `{`/`}` (reflog syntax like `@{u}`, unsupported in v1),
 * `:` (the `ref:path` syntax), and any `..` (ranges - v1 accepts a **single** ref only). None of these is "dangerous"; they are just beyond the semantics v1 promised, and accepting them
 * would let scripts depend on a contract nobody wrote down.
 */
const GIT_REF_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/@^~-]*$/;

/** The field format of `git log`: NUL-separated hash / subject / author name / author date (ISO-8601). */
export const GIT_LOG_PRETTY = "--pretty=format:%H%x00%s%x00%an%x00%aI";

/**
 * The workspace-relative-to-repo-root prefix (`"sub/nested/"`, empty at the repo root). The sole basis for converting
 * wire repo-root-relative paths into workspace-relative ones, see output contract 2 at the top of this module.
 */
export const GIT_SHOW_PREFIX_ARGV: readonly string[] = ["rev-parse", "--show-prefix"];

/**
 * The fixed argv of `git status`. `--branch` is the source of GitStatus.branch; `-- .` bounds the observation to
 * inside the workspace (see {@link WORKSPACE_PATHSPEC}).
 */
export const GIT_STATUS_ARGV: readonly string[] = [
  "status",
  "--porcelain=v2",
  "-z",
  "--branch",
  "--",
  ".",
];

/**
 * The fixed argv of untracked files. `--exclude-standard` makes it respect .gitignore; `--full-name` pulls it from
 * cwd-relative to repo-root-relative, aligning with status / diff (output contract 2 at the top of this module).
 */
export const GIT_UNTRACKED_ARGV: readonly string[] = [
  "ls-files",
  "--others",
  "--exclude-standard",
  "-z",
  "--full-name",
  "--",
  ".",
];

/**
 * The workspace pathspec. git.* is a **world read**, and the "world" of this workflow is everywhere the workspace:
 * files.glob/read/grep are workspace-scoped, actor child sessions take the workspace as cwd, and permission tiers are workspace-scoped too.
 * So git observation is bounded to the same world - or `changedFiles()` would hand out paths outside the workspace, and
 * `changedFiles() -> files.read(p)`, the most obvious two-line combination, would become a trap.
 *
 * The cost (accepted on purpose in v1): when the workspace is a repo subdirectory, changes outside it are invisible.
 */
const WORKSPACE_PATHSPEC = ".";

/**
 * Validate a base ref, returning the original string. A bad shape gets a structured `DriverError` (node-level, script-`catch`able).
 * The error message says **why** it was refused, because the script-writing side rewrites by it instead of guessing.
 */
function validateGitRef(op: string, value: string): string {
  if (value.length === 0) {
    throw new WorkflowError(
      "DriverError",
      `world-read ${op}: base must not be empty. Pass a ref such as "main" or omit it.`,
    );
  }
  if (value.startsWith("-")) {
    throw new WorkflowError(
      "DriverError",
      `world-read ${op}: base '${value}' starts with '-', which git would read as an option, ` +
        `not a ref. Pass a plain ref.`,
    );
  }
  if (value.includes("..")) {
    throw new WorkflowError(
      "DriverError",
      `world-read ${op}: base '${value}' is a '..' range; only a single ref is accepted. Pass ` +
        `one ref.`,
    );
  }
  if (!GIT_REF_PATTERN.test(value)) {
    throw new WorkflowError(
      "DriverError",
      `world-read ${op}: base '${value}' is not a valid ref. A ref starts with a letter or ` +
        `digit, followed by letters, digits and . _ / @ ^ ~ - (no whitespace or syntax ` +
        `characters such as {} :).`,
    );
  }
  return value;
}

/**
 * Validate a workspace-relative path, returning the normalized string (separators unified to `/`).
 *
 * Three rules, all **lexical-level boundings** (no symlink chasing, see the v1 note): no absolute paths, no leading `-`,
 * no `..` segments. The third is the out-of-bounds check on this side: in the normalized result of `relative`, `..` can only appear
 * at the start, so "no `..` segment and not absolute" equals "still inside the workspace after resolution".
 *
 * A leading `-` is already safe once placed after `--`, and is refused anyway: this is defense in depth - the day `--` goes missing,
 * a `-foo` path is an option.
 */
function validateGitPath(op: string, value: string): string {
  if (value.length === 0) {
    throw new WorkflowError(
      "DriverError",
      `world-read ${op}: path must not be empty. Pass a workspace-relative path or omit it.`,
    );
  }
  if (value.startsWith("-")) {
    throw new WorkflowError(
      "DriverError",
      `world-read ${op}: path '${value}' starts with '-', which git could read as an option. ` +
        `Pass a path that does not start with '-'.`,
    );
  }
  if (looksAbsolute(value)) {
    throw new WorkflowError(
      "DriverError",
      `world-read ${op}: path '${value}' is absolute; only workspace-relative paths are ` +
        `accepted. Pass the path relative to the workspace root.`,
    );
  }
  // Separators unified to `/`: git pathspecs accept `/` on all three platforms, and models writing Windows-style
  // relative paths is routine. Normalization must come **before** the `..` check, or `..\x` slips through the segment split.
  const normalized = value.replace(/\\/g, "/");
  if (normalized.split("/").includes("..")) {
    throw new WorkflowError(
      "DriverError",
      `world-read ${op}: path '${value}' contains a '..' segment and would leave the ` +
        `workspace. Pass a path inside the workspace.`,
    );
  }
  return normalized;
}

/**
 * The absolute-path test, **independent of the current platform**: the posix flavor of `node:path` does not recognize `C:\x`, and this check must give
 * the same answer on all three platforms (the cross-platform principle: never implement by the dev machine system behavior).
 */
function looksAbsolute(value: string): boolean {
  return value.startsWith("/") || value.startsWith("\\") || /^[A-Za-z]:[\\/]?/.test(value);
}

/**
 * The command `git.changedFiles(base?)` runs.
 *
 * Without a base it is the union of **two** commands: `diff --name-only HEAD` plus `ls-files --others
 * --exclude-standard`. Untracked files are changes to a reader; missing them would make this primitive useless on a freshly opened
 * feature branch (when almost every new file is still untracked).
 *
 * With a base, only one: `diff --name-only <base>`. "What changed relative to a ref" is a question about
 * **tracked history** - a file that never entered git cannot be compared with any ref.
 */
export function gitChangedFilesPlan(base: string | undefined): GitCommandPlan[] {
  const ref = base === undefined ? "HEAD" : validateGitRef("git-changed-files", base);
  const tracked: GitCommandPlan = {
    argv: [
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--name-only",
      "-z",
      ref,
      "--",
      WORKSPACE_PATHSPEC,
    ],
  };
  if (base !== undefined) return [tracked];
  return [tracked, { argv: [...GIT_UNTRACKED_ARGV] }];
}

/**
 * The argv of `git.diff(base?, path?)`. base defaults to `HEAD`; path defaults to the workspace pathspec `.`,
 * and **always** comes after `--`, so a path that happens to share a branch name is not read by git as a ref (nor the reverse).
 *
 * `--relative` is required on this one, for a reason unlike elsewhere: the `a/... b/...` headers in patch text are written by git itself,
 * we neither parse them nor can strip a prefix after the fact, so git must be made to output relative to cwd (= the workspace). Without it,
 * `changedFiles()` says "only a.md changed" while `diff()` hands out a repo-level patch carrying `../x` - the two primitives
 * would give different answers to "what counts as a change".
 *
 * `--relative` itself also excludes changes outside cwd, so `-- .` is redundant when no path is given. **The redundancy is on purpose**:
 * scope bounding must not quietly depend on another flags side effect; written out, it can be pinned by the argv test.
 */
// A read-only diff must not execute external commands from config; --no-ext-diff does not cover textconv, so both are forbidden separately.
export function gitDiffArgv(base: string | undefined, path: string | undefined): string[] {
  const ref = base === undefined ? "HEAD" : validateGitRef("git-diff", base);
  const pathspec = path === undefined ? WORKSPACE_PATHSPEC : validateGitPath("git-diff", path);
  return ["diff", "--no-ext-diff", "--no-textconv", "--relative", ref, "--", pathspec];
}

/**
 * The argv of `git.log(count)`. count is validated by the caller and clamped into [1, cap].
 *
 * **Deliberately without a pathspec, asymmetric with the rest of the family.** A commit is a repo-level object; giving log a
 * pathspec would change its semantics into "the commits that touched the workspace" - a different question nobody asked for. log reads
 * history metadata (hash / subject / author / date), not paths in the workspace, so workspace bounding has
 * nothing to apply to here.
 */
export function gitLogArgv(count: number): string[] {
  return ["log", `-n${count}`, GIT_LOG_PRETTY];
}

/** `rev-parse --show-prefix` output -> the prefix string (empty at the repo root). */
export function parseGitShowPrefix(stdout: string): string {
  return stdout.replace(/\r?\n$/, "");
}

/**
 * Split `-z` output into segments: split on NUL, dropping empty ones (the trailing NUL terminator leaves an empty segment).
 *
 * Dropping empty segments is safe and does not affect the two-segment consumption of rename entries: a path is never an empty string, so an empty segment can only come from
 * the terminator itself.
 */
function nulSegments(stdout: string): string[] {
  return stdout.split("\u0000").filter((segment) => segment.length > 0);
}

/**
 * Strip the workspace prefix, converting repo-root-relative paths into **workspace-relative** ones (output contract 2 at the top of this module).
 *
 * A path outside the prefix **fails loudly** instead of passing through verbatim. `-- .` already guarantees every path is inside the workspace, so
 * reaching here means some assumption collapsed; handing the script a path with `../` at that point is exactly what this bounding exists to prevent,
 * and the script would take it to `files.read`. Rather let the node fail.
 */
function stripWorkspacePrefix(prefix: string, path: string): string {
  if (prefix.length === 0) return path;
  if (path.startsWith(prefix)) return path.slice(prefix.length);
  throw new WorkflowError(
    "DriverError",
    `git reported path '${path}' outside the workspace prefix '${prefix}'. The pathspec should ` +
      `have scoped the read to the workspace, so the scoping is broken; report this as a bug.`,
  );
}

/**
 * Parse `git status --porcelain=v2 -z --branch -- .`.
 *
 * The segment leading char is the record kind: `#` header, `1` ordinary change, `2` rename/copy, `u` unmerged, `?` untracked,
 * `!` ignored (appears only under `--ignored`, never here). The `XY` pair of `1`/`2` is the **staging-area** and
 * **workspace** states respectively, `.` meaning unchanged - so one file can be in staged and unstaged at once (changed, staged,
 * then changed again).
 *
 * Two `-z`-specific shapes (both measured):
 *   - Header lines are NUL-terminated too, not newline-terminated.
 *   - **A rename/copy entry occupies two segments**: `2 ... R100 <new path>\0<orig path>` (without `-z` the two are TAB-separated).
 *     So parsing must explicitly consume one extra segment, or the orig path is read as the next record - and, not starting with a type char,
 *     silently dropped. The orig path itself is not handed out: the facade reports "which paths changed now".
 *
 * The path is the records **trailing segment**, not a fixed-width field: a path can contain spaces (even newlines, preserved verbatim under `-z`), so cut by
 * "skip the first N space-separated fields, take the rest" - never split the whole segment.
 */
export function parseGitStatusPorcelainV2(stdout: string, prefix = ""): GitStatusResult {
  const staged: string[] = [];
  const unstaged: string[] = [];
  const untracked: string[] = [];
  let branch: string | undefined;

  const segments = nulSegments(stdout);
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index]!;
    if (segment.startsWith("# branch.head ")) {
      const head = segment.slice("# branch.head ".length);
      // On a detached HEAD git writes the literal "(detached)". branch is **absent** then, rather than carrying this
      // placeholder - handed out as a branch name, a script would take it to diff.
      if (head !== "(detached)") branch = head;
      continue;
    }
    if (segment.startsWith("#")) continue;

    const kind = segment[0];
    if (kind === "1" || kind === "2") {
      const xy = segment.split(" ")[1] ?? "..";
      // The path of a `1` record starts at the 8th field; `2` has one more `<X><score>` field, so it starts at the 9th, and its **orig path**
      // occupies the whole next segment (NUL-separated under `-z`), which must be skipped explicitly.
      const path = fieldTail(segment, kind === "1" ? 8 : 9);
      if (kind === "2") index += 1;
      if (path.length === 0) continue;
      const relative = stripWorkspacePrefix(prefix, path);
      if (xy[0] !== undefined && xy[0] !== ".") staged.push(relative);
      if (xy[1] !== undefined && xy[1] !== ".") unstaged.push(relative);
      continue;
    }
    if (kind === "u") {
      // Unmerged (conflicted): counts as workspace pending, lands in unstaged. It truly "has work to do", while staged would mislead -
      // a conflicted file is not "ready to commit".
      const path = fieldTail(segment, 10);
      if (path.length > 0) unstaged.push(stripWorkspacePrefix(prefix, path));
      continue;
    }
    if (kind === "?") {
      const path = fieldTail(segment, 1);
      if (path.length > 0) untracked.push(stripWorkspacePrefix(prefix, path));
    }
    // `!` and unrecognized segments: skipped.
  }

  const clean = staged.length === 0 && unstaged.length === 0 && untracked.length === 0;
  return {
    ...(branch === undefined ? {} : { branch }),
    clean,
    staged: sortedUnique(staged),
    unstaged: sortedUnique(unstaged),
    untracked: sortedUnique(untracked),
  };
}

/**
 * Parse the output of {@link GIT_LOG_PRETTY}: one record per line, fields NUL-separated.
 *
 * Splitting records by **newline** is reliable here, unlike the path-list case: `%s` is the first line of a commit message,
 * newline-free by definition, and the other three fields (hash / author name / ISO date) are newline-free too. So no
 * `-z` is needed here.
 *
 * A field count other than 4 throws: the format string and the parser both live in this module, so a disagreement can only mean a local change went wrong,
 * and a half-filled commit would flow all the way into the journal and the model context.
 */
export function parseGitLog(stdout: string): GitCommitResult[] {
  const commits: GitCommitResult[] = [];
  for (const raw of stdout.split("\n")) {
    const record = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (record.length === 0) continue;
    const fields = record.split("\u0000");
    if (fields.length !== 4) {
      throw new WorkflowError(
        "DriverError",
        `world-read git-log: cannot parse the output; a record should have 4 NUL-separated ` +
          `fields, got ${fields.length}. Retry, and report this as a bug if it persists.`,
      );
    }
    commits.push({
      hash: fields[0]!,
      subject: fields[1]!,
      author: fields[2]!,
      date: fields[3]!,
    });
  }
  return commits;
}

/**
 * Split the output of `--name-only -z` / `ls-files -z` into a **workspace-relative** path list.
 * Both were already pulled repo-root-relative by argv (`--full-name`), so the prefix is stripped once, uniformly, here.
 */
export function parseGitPathList(stdout: string, prefix = ""): string[] {
  return nulSegments(stdout).map((path) => stripWorkspacePrefix(prefix, path));
}

/**
 * The **whole remainder** starting at the `index`-th space-separated field. porcelain v2 fields are single-space-separated and fixed-width,
 * only the path comes last and may contain spaces, so "skip N spaces then take the rest" is the only correct cut here.
 */
function fieldTail(line: string, index: number): string {
  let at = 0;
  for (let i = 0; i < index; i += 1) {
    const next = line.indexOf(" ", at);
    if (next === -1) return "";
    at = next + 1;
  }
  return line.slice(at);
}

/** Dedupe and sort. The journal stores this value, so it must depend only on content, not on gits output order. */
function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}
