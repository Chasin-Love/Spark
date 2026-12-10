// ============================================================
// The execution side of world reads (Boundary B executeWorldRead)
// ============================================================
// The half split out of workflow-driver.ts. Over there: actor sessions, turn orchestration and submit bridging;
// over here: "turning an (op, args) into one real read-only observation" - the only contact surface between the two is
// {@link executeWorldRead}, and this half never touches sessions, models or the journal.
//
// Three things live here, and only here:
//   1. **Per-op arity and argument validation**. Boundary A `worldRead(siteId, op, args)` only promises
//      "arguments delivered verbatim by position" (lowering does not look at the op), so "what a pattern / a base ref looks like"
//      belongs to this side.
//   2. **Enforcing the caps**. The constants live in the pure package (WORLD_READ_CAPS of `@spark/dynamic-workflow`), the enforcement here,
//      because only this side can "not produce" - stopping ripgrep at 2000 beats materializing a million and measuring afterwards.
//   3. **The fixed git argv**. Constructed in workflow-git-world-read.ts (pure), spawned here.

import {
  isAbsolute as isAbsolutePath,
  relative as relativePath,
  resolve as resolvePath,
  sep,
} from "node:path";
import type { ExecutionOutputLimit, ExecutionPort, FileSystemPort } from "@spark/contracts";
import { WORLD_READ_CAPS, WorkflowError, type WorldReadOp } from "@spark/dynamic-workflow";
import {
  GIT_SHOW_PREFIX_ARGV,
  GIT_STATUS_ARGV,
  gitChangedFilesPlan,
  gitDiffArgv,
  gitLogArgv,
  parseGitLog,
  parseGitPathList,
  parseGitShowPrefix,
  parseGitStatusPorcelainV2,
  type GitCommitResult,
  type GitStatusResult,
} from "./workflow-git-world-read.js";

/** The ports and base directory a world read needs (a subset of the driver deps). */
export interface WorldReadDeps {
  /** The filesystem port where files.glob / files.read / files.grep land. */
  readonly fileSystemPort: FileSystemPort;
  /** The subprocess execution port where git.* lands (cwd = the workspace root). */
  readonly executionPort: ExecutionPort;
  /** The base directory of path resolution and relativization (the workspace root). */
  readonly cwd: string;
}

/**
 * Take arguments by op from the **positional argument array** and execute one world read. Boundary A only promises "arguments delivered verbatim by position"
 * (lowering does not look at the op), so per-op arity and type validation live here - this is the side that knows
 * "what a pattern / a base ref looks like".
 * A bad shape always refuses the node with a structured `DriverError`, never silently coerces: a path quietly turned into
 * `"undefined"` by `String(undefined)` would read out an unexplainable failure, not a fixable error.
 *
 * Declared `async` on purpose: a validation throw must become **a rejection of this nodes promise**. A synchronous throw would escape
 * out of `engine.worldRead` (the engine `.then(...)`s only after admission lands in the journal), leaving a forever
 * running node.
 */
export async function executeWorldRead(
  deps: WorldReadDeps,
  op: WorldReadOp,
  args: unknown[],
): Promise<unknown> {
  switch (op) {
    case "glob":
      return await worldGlob(deps, worldReadStringArgs(op, args, ["pattern"])[0]!);
    case "read":
      return await worldRead(deps, worldReadStringArgs(op, args, ["path"])[0]!);
    case "grep": {
      const [pattern, glob] = worldReadOptionalStringArgs(op, args, ["pattern"], ["glob"]);
      return await worldGrep(deps, pattern!, glob);
    }
    case "git-changed-files": {
      const [base] = worldReadOptionalStringArgs(op, args, [], ["base"]);
      return await gitChangedFiles(deps, base);
    }
    case "git-diff": {
      const [base, path] = worldReadOptionalStringArgs(op, args, [], ["base", "path"]);
      return await gitDiff(deps, base, path);
    }
    case "git-status": {
      // A no-arg op: empty `names` means "exactly 0 arguments", and one extra still fails loudly.
      worldReadStringArgs(op, args, []);
      return await gitStatus(deps);
    }
    case "git-log":
      return await gitLog(deps, worldReadOptionalCount(op, args, "count"));
    case "run":
      return await worldRun(deps, args);
    default: {
      // The op vocabulary is derived from the world-read registry: a new row not wired up here lands here and fails loudly.
      const unknownOp: never = op;
      throw new WorkflowError("DriverError", `Unsupported world-read op "${String(unknownOp)}".`);
    }
  }
}

/**
 * `files.glob(pattern)`: via the FileSystemPort searchFiles, normalized into the shape the facade promises.
 *
 * All three normalization steps come from the gap between port semantics and the facade promise - the port result cannot be handed out verbatim.
 * The port is designed for the UI Glob tool: absolute paths, mtime descending, truncated at 100 by default.
 *
 * - **cap+1 refusal** (same idiom as worldGrep): the port default truncation once took effect silently, one 5000-file
 *   glob handing out 2%, and the error view would enter the journal and be replayed on resume. The cap is owned by WORLD_READ_CAPS,
 *   and exactly-cap results cannot be told from truncated ones, so one extra is asked for.
 * - **Workspace relativization**: absolute paths would void every route a script wrote by workspace-relative prefix (`startsWith("apps/...")`),
 *   silently collapsing a 6-way fan-out into 1; grep/git were relativized long ago, glob was the one that slipped through.
 * - **Lexicographic re-sort**: mtime drifts with any file write, and a journaled value must be deterministic - the same script submitted twice
 *   must not fan out in different orders. The refusal semantics guarantees a full match set in hand by here, so the re-sort is complete.
 */
async function worldGlob(deps: WorldReadDeps, pattern: string): Promise<string[]> {
  const cap = WORLD_READ_CAPS.globMaxFiles;
  const result = await deps.fileSystemPort.searchFiles({
    path: deps.cwd,
    pattern,
    maxResults: cap + 1,
  });
  if (result.files.length > cap || result.truncated) {
    throw capExceeded(`files.glob: over ${cap} files match (the cap). Narrow the pattern.`);
  }
  return result.files.map((path) => toWorkspaceRelative(deps.cwd, path)).sort();
}

/**
 * `files.read(path)`: after resolving to absolute, **confirm it is still inside the workspace** before handing it to the port.
 *
 * Why this check is only added now: before `git.*` landed, every path reaching here was a literal the script wrote itself,
 * so an out-of-bounds was an explicit out-of-bounds. `git.*` is the first primitive that can **produce** a path - `changedFiles() -> files.read(p)`
 * is the most obvious two-line combination, and gits native output carries a `../` prefix when the workspace is a repo subdirectory. The git side
 * already bounds the scope inside the workspace with pathspec; this check is the same invariant landing at the other end: an obvious combination
 * of primitives must not be a trap.
 */
async function worldRead(deps: WorldReadDeps, arg: string): Promise<string> {
  const path = assertWithinWorkspace("read", deps.cwd, arg);
  const result = await deps.fileSystemPort.readTextFile({ path });
  return result.content;
}

/**
 * `files.grep(pattern, glob?)`: via the FileSystemPort searchText (ripgrep semantics).
 *
 * **headLimit takes cap + 1**, the only non-obvious line of this method. The cap means "refuse when hits exceed cap",
 * while the port only truncates by headLimit - so taking exactly cap yields an ambiguous result: cap hits could be
 * exactly cap (should pass) or a million more truncated away (should refuse). One extra dissolves the
 * ambiguity: cap+1 hits means certain overflow, at the cost of still one record, no whole result set materialized.
 * `truncated` is the second line of the same judgment (if the port truncated for any other reason, what we hold is not the full result).
 */
async function worldGrep(
  deps: WorldReadDeps,
  pattern: string,
  glob: string | undefined,
): Promise<GrepMatch[]> {
  const cap = WORLD_READ_CAPS.grepMaxMatches;
  const result = await deps.fileSystemPort.searchText({
    path: deps.cwd,
    pattern,
    ...(glob === undefined ? {} : { glob }),
    outputMode: "content",
    showLineNumbers: true,
    headLimit: cap + 1,
  });
  if (result.entries.length > cap || result.truncated) {
    throw capExceeded(
      `files.grep: over ${cap} matches (the cap). Narrow the pattern or add a glob.`,
    );
  }
  const matches: GrepMatch[] = [];
  for (const entry of result.entries) {
    // In content mode every hit carries a line number and line text; an entry missing either is not a content hit (for example a count item the port
    // produced under another outputMode) - skipped, instead of forging a fake hit with 0 / "".
    if (entry.lineNumber === undefined || entry.text === undefined) continue;
    matches.push({
      path: toWorkspaceRelative(deps.cwd, entry.path),
      line: entry.lineNumber,
      text: entry.text,
    });
  }
  const serializedBytes = Buffer.byteLength(JSON.stringify(matches), "utf8");
  if (serializedBytes > WORLD_READ_CAPS.grepMaxSerializedBytes) {
    throw capExceeded(
      `files.grep: result is ${serializedBytes} bytes, over the ` +
        `${WORLD_READ_CAPS.grepMaxSerializedBytes}-byte cap. Narrow the pattern or add a glob.`,
    );
  }
  return matches;
}

// ---- internals: git.* world-read ----

/**
 * Run one git command and return stdout. The argv is **constructed** by workflow-git-world-read.ts (a fixed array,
 * never a shell string); this method only hands it to the port and normalizes failures into a node-level `DriverError`.
 *
 * `maxInlineBytes` is given by the caller: git.diff uses it for ceiling probing (same cap+1 maneuver as grep),
 * the other ops use a generous default.
 */
async function runGit(
  deps: WorldReadDeps,
  op: WorldReadOp,
  argv: readonly string[],
  maxInlineBytes: number,
): Promise<{ text: string; bytes: number; truncated: boolean }> {
  const result = await deps.executionPort.run({
    command: { mode: "argv", file: "git", args: [...argv] },
    cwd: deps.cwd,
    outputLimit: { maxInlineBytes },
  });
  if (result.status !== "completed" || (result.exitCode ?? 0) !== 0) {
    // git missing, not a repository, a bad ref - all land here. Normalized into a **catchable** DriverError instead of a run-level
    // failure, so a script can switch to files.glob through try/catch.
    const detail = firstLine(result.stderr.text) || firstLine(result.stdout.text) || result.status;
    throw new WorkflowError(
      "DriverError",
      `git ${argv.join(" ")} failed (${result.status}, exit=${result.exitCode ?? "n/a"}): ${detail}`,
    );
  }
  return {
    text: result.stdout.text,
    bytes: result.stdout.bytes,
    truncated: result.stdout.truncated,
  };
}

/**
 * The workspace-relative-to-repo-root prefix (empty at the repo root). Wire paths are always repo-root-relative; stripping this prefix
 * yields the workspace-relative paths the facade promises (output contract 2 at the top of workflow-git-world-read.ts).
 *
 * Asked on every read, never cached: one `rev-parse` is millisecond-scale, and a world read happens once per site x ordinal
 * and lands in the journal, on no hot path. The gain is this side staying completely stateless.
 */
async function gitWorkspacePrefix(deps: WorldReadDeps, op: WorldReadOp): Promise<string> {
  const out = await runGit(deps, op, GIT_SHOW_PREFIX_ARGV, GIT_TEXT_OUTPUT_BYTES);
  return parseGitShowPrefix(out.text);
}

async function gitChangedFiles(deps: WorldReadDeps, base: string | undefined): Promise<string[]> {
  // Construct the argv first: an illegal base must be refused **before any git runs**.
  const plans = gitChangedFilesPlan(base);
  const prefix = await gitWorkspacePrefix(deps, "git-changed-files");
  const paths: string[] = [];
  for (const plan of plans) {
    const out = await runGit(deps, "git-changed-files", plan.argv, GIT_TEXT_OUTPUT_BYTES);
    paths.push(...parseGitPathList(out.text, prefix));
  }
  // Union, dedupe and sort: the two commands can report the same path, and the journal stores this value, so it must depend only
  // on content, not on which command returned first.
  return [...new Set(paths)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

async function gitDiff(
  deps: WorldReadDeps,
  base: string | undefined,
  path: string | undefined,
): Promise<string> {
  const cap = WORLD_READ_CAPS.gitDiffMaxBytes;
  // cap + 1: the grep reason - "exactly cap bytes" and "truncated" must be distinguishable.
  const out = await runGit(deps, "git-diff", gitDiffArgv(base, path), cap + 1);
  if (out.bytes > cap || out.truncated) {
    throw capExceeded(
      `git.diff: output is ${out.bytes} bytes, over the ${cap}-byte cap. Pass a path to narrow.`,
    );
  }
  return out.text;
}

async function gitStatus(deps: WorldReadDeps): Promise<GitStatusResult> {
  const prefix = await gitWorkspacePrefix(deps, "git-status");
  const out = await runGit(deps, "git-status", GIT_STATUS_ARGV, GIT_TEXT_OUTPUT_BYTES);
  return parseGitStatusPorcelainV2(out.text, prefix);
}

async function gitLog(deps: WorldReadDeps, count: number): Promise<GitCommitResult[]> {
  const out = await runGit(deps, "git-log", gitLogArgv(count), GIT_TEXT_OUTPUT_BYTES);
  return parseGitLog(out.text);
}

// ---- internals: world.run ----

/** The return value of `world.run`. The authoritative declaration is `declare interface WorldRunResult` in FACADE_DTS. */
interface WorldRunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/**
 * `world.run(cmd, args?, opts?)`: journaled command execution.
 *
 * Three deliberate differences from `git.*`, each a contract, not an oversight:
 *   1. **A non-zero exit is a value**. The execution adapter maps a non-zero exit to `status:"failed"` with `error` absent
 *      (statusFromExit/statusFailure in node-execution-adapter-results.ts), reliably telling it apart from
 *      spawn failure / timeout. The routine path of a gating loop should not walk exceptional control flow.
 *   2. **No runtime command whitelist**. Authorization is compile-time only: cmd must be a literal (9003), so every command
 *      a script can run is readable before submission, shown entry by entry in the confirmation graph. There used to be a second check against
 *      `declaredRunCommands` collected from the seed script at launch ("guards only wiring errors") - but completion (FillWorkflowHole) compiles the
 *      effective script, while the driver still held the seed collection, so a command first appearing inside a function body was refused as a "wiring error".
 *      lowering runs the scripts own text, and the completion code is also the effective scripts own lowering;
 *      that re-check guarded against nothing real, adding only a second data source to keep in sync by hand, so it was deleted.
 *   3. **No timeout ceiling**. Default 300s, freely raised by the script (designed for genuinely long tests);
 *      cancel remains the last control.
 *
 * Output is collected in one of the three `opts.output` modes ({@link WorldRunOutput}). **Boundedness must be declared at the call site**:
 * the result goes verbatim into `dwf_node.result_json` and is replayed verbatim on resume, so the value the script gets and the value in the journal must be byte-
 * identical. A driver truncating on its own would leave script and journal with the same incomplete view and nobody knowing it is incomplete; with the script declaring
 * `"discard"` / `{ tail }`, the bounded copy is the complete result of this call, and the two copies naturally agree.
 *
 * - `full` (default): stdout/stderr 16 MiB each, cap+1 probing (`maxInlineBytes` at the larger of the two caps + 1,
 *   then judged per stream); over the limit refuses instead of truncating - the message gives an actionable next step, same house policy as grep/diff.
 * - `discard` / `tail`: `maxInlineBytes: 0`, the port counts as usual and reads to exit as usual (persistOutput defaults to
 *   `"none"`; only a disk-write ceiling fails the execution). `truncated` is then always true, but it is **not** a ceiling violation:
 *   the script declared it does not want the full text, so nothing is hidden. The `tail` tail is kept chunkwise by the port `outputLimit.tailBytes`,
 *   not buffered as a whole stream here - that would still hit the inline ceiling, making the mode meaningless.
 */
async function worldRun(deps: WorldReadDeps, args: unknown[]): Promise<WorldRunResult> {
  const { argv, cmd, timeoutMs, output } = worldRunArgs(args);

  const stdoutCap = WORLD_READ_CAPS.runStdoutMaxBytes;
  const stderrCap = WORLD_READ_CAPS.runStderrMaxBytes;
  const outputLimit: ExecutionOutputLimit =
    output.mode === "full"
      ? { maxInlineBytes: Math.max(stdoutCap, stderrCap) + 1 }
      : output.mode === "discard"
        ? { maxInlineBytes: 0 }
        : { maxInlineBytes: 0, tailBytes: output.bytes };
  const result = await deps.executionPort.run({
    command: { mode: "argv", file: cmd, args: argv },
    cwd: deps.cwd,
    timeoutMs,
    outputLimit,
  });

  if (result.status === "timed_out") {
    throw new WorkflowError(
      "DriverError",
      `world.run '${cmd}' timed out after ${timeoutMs}ms. Raise opts.timeoutMs or narrow the work.`,
    );
  }
  // completed (exit 0) and failed-without-error (non-zero exit) are both **completed observations**, handing out values;
  // the rest (spawn_error / cancelled / failed with error, such as output_limit) mean the observation itself did not happen.
  const ranToExit =
    result.status === "completed" ||
    (result.status === "failed" &&
      result.error === undefined &&
      typeof result.exitCode === "number");
  if (!ranToExit) {
    const detail =
      result.error?.message ??
      (firstLine(result.stderr.text || (result.stderr.tail ?? "")) || result.status);
    throw new WorkflowError(
      "DriverError",
      `world.run '${cmd}' did not run to completion (${result.status}): ${detail}`,
    );
  }

  const exitCode = result.exitCode ?? 0;
  if (output.mode === "discard") return { exitCode, stdout: "", stderr: "" };
  if (output.mode === "tail") {
    const { tail: stdoutTail } = result.stdout;
    const { tail: stderrTail } = result.stderr;
    // The port contract: requested tailBytes means a tail must come back. Absent is a wiring error (such as an unsupported port swapped in),
    // and handing out an empty string would let a gating script misread "did not get it" as "no output".
    if (stdoutTail === undefined || stderrTail === undefined) {
      throw new WorkflowError(
        "DriverError",
        `world.run '${cmd}': the execution port returned no output tail for output: { tail: ${output.bytes} }.`,
      );
    }
    return { exitCode, stdout: stdoutTail, stderr: stderrTail };
  }

  if (result.stdout.bytes > stdoutCap || result.stdout.truncated) {
    throw capExceeded(
      `world.run '${cmd}': stdout is ${result.stdout.bytes} bytes, over the ${stdoutCap}-byte cap. ` +
        `${RUN_OVER_CAP_HINT} Or quiet the output (e.g. --quiet), or write a file and files.read a summary.`,
    );
  }
  if (result.stderr.bytes > stderrCap || result.stderr.truncated) {
    throw capExceeded(
      `world.run '${cmd}': stderr is ${result.stderr.bytes} bytes, over the ${stderrCap}-byte cap. ` +
        `${RUN_OVER_CAP_HINT} Or reduce the diagnostics, or write a file and files.read a summary.`,
    );
  }

  return { exitCode, stdout: result.stdout.text, stderr: result.stderr.text };
}

/** The preferred next step on a full-mode overflow: declare bounded output at the call site. */
const RUN_OVER_CAP_HINT = `Pass opts.output: { tail: n } to keep the last n bytes, or "discard" if only the exit code matters.`;

/**
 * The output modes of `world.run` (the validated shape of `opts.output`). One mode applies to both streams (settled: no per-stream variants).
 * The ceiling of `tail.bytes` takes the full-mode cap: the tail likewise goes verbatim into the journal, the budget is the same one.
 */
type WorldRunOutput =
  | { readonly mode: "full" }
  | { readonly mode: "discard" }
  | { readonly mode: "tail"; readonly bytes: number };

const WORLD_RUN_TAIL_MAX_BYTES = Math.min(
  WORLD_READ_CAPS.runStdoutMaxBytes,
  WORLD_READ_CAPS.runStderrMaxBytes,
);

/** The only legal spelling of `opts.output`, woven into every shape error so the script author sees the fix at a glance. */
const WORLD_RUN_OUTPUT_SHAPES = `"full", "discard", or { tail: n } with n an integer from 1 to ${WORLD_RUN_TAIL_MAX_BYTES}`;

/** The `opts.output` preview in error messages: the value itself is more actionable than the type name (`{"tail":0}` beats `object`). */
const OUTPUT_ARG_PREVIEW_MAX_CHARS = 80;

function describeOutputArg(raw: unknown): string {
  let text: string | undefined;
  try {
    text = JSON.stringify(raw);
  } catch {
    text = undefined;
  }
  if (text === undefined) return describeArg(raw);
  return text.length > OUTPUT_ARG_PREVIEW_MAX_CHARS
    ? `${text.slice(0, OUTPUT_ARG_PREVIEW_MAX_CHARS)}…`
    : text;
}

function worldRunOutputArg(raw: unknown): WorldRunOutput {
  if (raw === undefined || raw === "full") return { mode: "full" };
  if (raw === "discard") return { mode: "discard" };
  const invalid = () =>
    new WorkflowError(
      "DriverError",
      `world.run: opts.output must be ${WORLD_RUN_OUTPUT_SHAPES}; got ${describeOutputArg(raw)}.`,
    );
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw invalid();
  const keys = Object.keys(raw);
  if (keys.length !== 1 || keys[0] !== "tail") throw invalid();
  const bytes = (raw as { tail: unknown }).tail;
  if (
    typeof bytes !== "number" ||
    !Number.isInteger(bytes) ||
    bytes < 1 ||
    bytes > WORLD_RUN_TAIL_MAX_BYTES
  ) {
    throw invalid();
  }
  return { mode: "tail", bytes };
}

/**
 * The argument shape of `world.run`: `[cmd: string, args?: string[], opts?: { timeoutMs?: number; output?: ... }]`.
 * Same discipline as {@link worldReadStringArgs} (fail loudly, never coerce), but the shape (array + options bag)
 * exceeds what the string-sequence helper can express, so it stands alone.
 */
function worldRunArgs(args: unknown[]): {
  cmd: string;
  argv: string[];
  timeoutMs: number;
  output: WorldRunOutput;
} {
  if (args.length < 1 || args.length > 3) {
    throw new WorkflowError(
      "DriverError",
      `world.run takes 1 to 3 arguments (cmd, args?, opts?), got ${args.length}.`,
    );
  }
  const cmd = requireStringArg("run", args[0], "cmd", 0);

  const rawArgv = args[1];
  let argv: string[] = [];
  if (rawArgv !== undefined) {
    if (!Array.isArray(rawArgv)) {
      throw new WorkflowError(
        "DriverError",
        `world.run: argument 2 (args) must be an array of strings, got ${describeArg(rawArgv)}.`,
      );
    }
    argv = rawArgv.map((item, index) => {
      if (typeof item !== "string") {
        throw new WorkflowError(
          "DriverError",
          `world.run: args[${index}] must be a string, got ${describeArg(item)}. Stringify values.`,
        );
      }
      return item;
    });
  }

  const rawOpts = args[2];
  let timeoutMs: number = WORLD_READ_CAPS.runDefaultTimeoutMs;
  let output: WorldRunOutput = { mode: "full" };
  if (rawOpts !== undefined) {
    if (typeof rawOpts !== "object" || rawOpts === null || Array.isArray(rawOpts)) {
      throw new WorkflowError(
        "DriverError",
        `world.run: arg 3 (opts) must be an options object or omitted, got ${describeArg(rawOpts)}.`,
      );
    }
    const rawTimeout = (rawOpts as { timeoutMs?: unknown }).timeoutMs;
    if (rawTimeout !== undefined) {
      if (typeof rawTimeout !== "number" || !Number.isInteger(rawTimeout) || rawTimeout < 1) {
        throw new WorkflowError(
          "DriverError",
          `world.run: opts.timeoutMs must be an integer >= 1, got ${describeArg(rawTimeout)}.`,
        );
      }
      // Deliberately no ceiling clamp: designed for genuinely long tests; cancel is the last control.
      timeoutMs = rawTimeout;
    }
    output = worldRunOutputArg((rawOpts as { output?: unknown }).output);
  }

  return { argv, cmd, timeoutMs, output };
}

// ---- pure helpers ----

/**
 * Take the **required string arguments** described by `names` out of a world-read positional argument array; a bad shape throws a structured
 * `DriverError` (node-level failure, script-`catch`able). Arity is validated exactly by `names.length`: extra arguments can only
 * come from a wiring error - the facade type signature blocks surplus arguments at compile time, so one appearing at runtime means lowering /
 * the wire protocol went wrong, and silently ignoring it hides a locatable bug as a semantically unclear read.
 *
 * Why validate instead of coerce: Boundary A `args: unknown[]` is the script arguments **passed through verbatim**, and this side is the first
 * and only place that knows each ops arity.
 * `String(args[0])` would turn `undefined` into the path `"undefined"`, and the ENOENT reported would not point back at the real fault.
 *
 * Multi-arg ops with optional arguments (`files.grep(pattern, glob?)`, `git.diff(base?, path?)`) walk the trailing-optional
 * variant {@link worldReadOptionalStringArgs}; the seam lives in those two functions, not at call sites.
 */
function worldReadStringArgs(op: WorldReadOp, args: unknown[], names: readonly string[]): string[] {
  if (args.length !== names.length) {
    throw new WorkflowError(
      "DriverError",
      `world-read ${op} takes ${names.length} arguments (${names.join(", ")}), got ${args.length}.`,
    );
  }
  return names.map((name, index) => requireStringArg(op, args[index], name, index));
}

/**
 * The **trailing-optional** variant of {@link worldReadStringArgs}: `required` is the required prefix, `optional` the optional tail.
 * Returns a fixed-length `required.length + optional.length` array; absent optional slots are `undefined`.
 *
 * Three rules, all faces of "fail loudly":
 *   1. Fewer arguments than required, or more than the total -> structured `DriverError`. Extras are still refused, for the same reason as the exact
 *      variant: the facade signature blocks surplus arguments at compile time, so one appearing at runtime can only be a lowering / wire-protocol
 *      wiring error, and silently ignoring it hides a locatable bug as a semantically unclear read.
 *   2. Required slots must be strings.
 *   3. **An optional slot allows an explicit `undefined`**, because it is writable in a script: `git.diff(undefined, "a.ts")`
 *      is legal under `base?: string`, and lowering packs verbatim by position, so the driver really does receive an
 *      `undefined` in front. Reading it as "absent" is the only sensible reading.
 *
 * Note that lowering packs a **trailing** default as a **shorter array** (not undefined holes), and
 * `inputHash({op, args})` is the journal key - so `["TODO"]` and `["TODO", "*.ts"]` are naturally two keys.
 * This function only normalizes both arrival shapes into the same call shape; it does not rewrite args.
 */
function worldReadOptionalStringArgs(
  op: WorldReadOp,
  args: unknown[],
  required: readonly string[],
  optional: readonly string[],
): (string | undefined)[] {
  const max = required.length + optional.length;
  if (args.length < required.length || args.length > max) {
    const range = required.length === max ? `${max}` : `${required.length}~${max}`;
    throw new WorkflowError(
      "DriverError",
      `world-read ${op} takes ${range} arguments ` +
        `(${[...required, ...optional.map((n) => `${n}?`)].join(", ")}), got ${args.length}.`,
    );
  }
  const out: (string | undefined)[] = [];
  required.forEach((name, index) => out.push(requireStringArg(op, args[index], name, index)));
  optional.forEach((name, offset) => {
    const index = required.length + offset;
    if (index >= args.length) {
      out.push(undefined);
      return;
    }
    const value = args[index];
    if (value === undefined) {
      out.push(undefined);
      return;
    }
    out.push(requireStringArg(op, value, name, index));
  });
  return out;
}

/**
 * The arguments of `git.log(count?)`: 0 or 1, must be a positive integer within the ceiling. Absent takes
 * {@link WORLD_READ_CAPS.gitLogDefaultCount}。
 *
 * Over the ceiling **refuses** instead of silently clamping: a script asking for 500 entries but getting 100 would read in its own logic as
 * an unexplainable "why is history so short". An error naming the ceiling lets the script fix it directly.
 */
function worldReadOptionalCount(op: WorldReadOp, args: unknown[], name: string): number {
  const max = WORLD_READ_CAPS.gitLogMaxCount;
  if (args.length > 1) {
    throw new WorkflowError(
      "DriverError",
      `world-read ${op} takes at most 1 argument (${name}?), got ${args.length}.`,
    );
  }
  const raw = args[0];
  if (raw === undefined) return WORLD_READ_CAPS.gitLogDefaultCount;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1) {
    throw new WorkflowError(
      "DriverError",
      `world-read ${op}: argument '${name}' must be an integer >= 1, got ${describeArg(raw)}.`,
    );
  }
  if (raw > max) {
    throw new WorkflowError(
      "DriverError",
      `world-read ${op}: argument '${name}'=${raw} is over the cap of ${max}; pass at most ${max}.`,
    );
  }
  return raw;
}

/** Take one positional argument that must be a string, else refuse structurally (never `String(...)` coercion). */
function requireStringArg(op: WorldReadOp, value: unknown, name: string, index: number): string {
  if (typeof value !== "string") {
    throw new WorkflowError(
      "DriverError",
      `world-read ${op}: arg ${index + 1} (${name}) must be a string, got ${describeArg(value)}.`,
    );
  }
  return value;
}

/**
 * The structured refusal of a ceiling overflow. The message always carries an **actionable next step** ("narrow the pattern or add a glob"):
 * the ceiling is a contract by which a script can rewrite itself, and an error that only says "over" wastes that.
 */
function capExceeded(message: string): WorkflowError {
  return new WorkflowError("WorldReadCapExceeded", message);
}

/**
 * Resolve a script-given relative path into an absolute one, and judge **lexically** whether it is still inside the workspace; out of bounds returns
 * `undefined` (the error wording and structured code belong to the caller - a world read reports `DriverError`, artifact publish reports
 * `ArtifactPathOutsideWorkspace`）。
 *
 * The test uses `relative(cwd, resolved)`: its output is normalized, `..` can only appear at the start, so
 * "does not start with a `..` segment and is not absolute" equals "still inside the workspace". The second condition is required on windows,
 * where `relative` across drive letters returns an absolute path instead of a string of `..`.
 *
 * **Lexical check only, no symlink chasing**: a symlink inside the workspace pointing outside still passes at this layer. World reads
 * accept this known boundary (the bytes read are exactly the values the script itself sees); artifact publish does not, because it copies bytes
 * **into a persistent store handed to the user**, so that side re-checks with realpath on top of this function
 * (see workflow-artifact-publish.ts).
 *
 * **Exported on purpose**: the definition of out-of-bounds must have exactly one implementation. Written in two places, the two would someday
 * answer differently for the same path, and one of them is a security boundary.
 */
export function resolveWithinWorkspace(cwd: string, arg: string): string | undefined {
  const resolved = resolvePath(cwd, arg);
  const rel = relativePath(cwd, resolved);
  const escapes = rel === ".." || rel.startsWith(`..${sep}`) || rel.startsWith("../");
  return escapes || isAbsolutePath(rel) ? undefined : resolved;
}

/** The world-read wrapper of {@link resolveWithinWorkspace}: out of bounds means a structured `DriverError` (script-`catch`able). */
function assertWithinWorkspace(op: string, cwd: string, arg: string): string {
  const resolved = resolveWithinWorkspace(cwd, arg);
  if (resolved === undefined) {
    throw new WorkflowError(
      "DriverError",
      `world-read ${op}: path '${arg}' is outside the workspace; pass a path inside it.`,
    );
  }
  return resolved;
}

/**
 * Normalize a port-returned path into a **workspace-relative** one (the shape the facade promises). The port may return absolute or
 * already relative; both are accepted. Separators unified to `/`: this value goes into the journal and gets interpolated into model prompts,
 * so it must not morph with the host platform (the same script should read the same path on windows and mac).
 *
 * **Exported on purpose** (same as {@link resolveWithinWorkspace}): the `sourcePath` in an artifact record is the same kind of
 * value - workspace-relative, forward-slashed - and "the same kind of value" must have exactly one definition, or the two will fork on windows someday.
 */
export function toWorkspaceRelative(cwd: string, path: string): string {
  const rel = resolvePath(cwd, path) === path ? relativePath(cwd, path) : path;
  return rel.replace(/\\/g, "/");
}

/** The first line of stderr / stdout (for error messages; the whole output is not echoed). */
function firstLine(text: string): string {
  return text.split("\n", 1)[0]?.trim() ?? "";
}

/**
 * The inline ceiling of git text output (path lists / status / log). These ops have no spec-level ceiling, but a
 * An unbounded buffer is not an option - 100 commits and a worktree path list are orders of magnitude below 4MB.
 * git.diff does **not** use this value: it has its own 512KB ceiling and relies on cap+1 for overflow probing.
 */
const GIT_TEXT_OUTPUT_BYTES = 4 * 1024 * 1024;

/** One hit of `files.grep`. The authoritative declaration is `declare interface GrepMatch` in FACADE_DTS. */
interface GrepMatch {
  path: string;
  line: number;
  text: string;
}

/** A short description of the argument shape (error messages only; the full content is not echoed). */
function describeArg(value: unknown): string {
  if (value === undefined) return "undefined";
  if (value === null) return "null";
  return Array.isArray(value) ? "array" : typeof value;
}
