# Bash Read File State Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the Bash runtime maintain `readFileState`, fixing the gap where `Edit` still reports `File has not been read yet` after `Bash cat file`, and add the stale hint after Bash modifies an already-read file.

**Architecture:** This round only adds a conservative read-state producer at the agent/core Bash tool runtime layer, not changing prompt, provider-visible tool list, protocol, desktop, UI, or remote control. `bashHandler`, before returning from foreground Bash, first generates the stale hint from the old read state, then backfills the Bash read state per conservative read-command semantics.

**Tech Stack:** TypeScript, Vitest, `unbash`, `@spark/contracts`' `FileSystemPort` / `ExecutionResult` / `BashOutput`, and the existing `ReadFileStateMap`.

## Global Constraints

- This plan only adds a read-state producer at the Bash runtime layer, not relying on the prompt to require the model to Read first.
- This plan does not modify the prompt (including the `# Using your tools` section).
- Seed-related capabilities skipped for now; `seed_read_state` not implemented.
- NotebookEdit skipped for now; no Notebook-type tool state added.
- `packages/ui` is not modified, so `DESIGN.md` need not be read.
- No new protocol fields; `staleReadFileStateHint` already exists in the `BashOutput` contract.
- Bash read-state metadata is not persisted to the session store; the first version only maintains `context.readFileState` within this turn/runtime.
- No automatic commit; if the executor is explicitly asked by the user to commit, use Conventional Commits.
- After code changes, must run `pnpm --filter @spark/core exec vitest run tests/bash-handler.test.ts`, `pnpm --filter @spark/core typecheck`, `pnpm --filter @spark/core lint`, and finally per repo conventions `pnpm typecheck` and `pnpm lint`.

---

## Phase 0: Scope And Spec

**Purpose:** Keep the behavior contract in docs before writing code, per the repo NL -> Code constraint.

**Files:**
- Create: `docs/runtime-tools/bash-read-file-state.md`

**Checklist:**

- [ ] Create `docs/runtime-tools/bash-read-file-state.md`.
- [ ] State the conclusion in the doc: this change point is the Bash runtime read-state producer, not prompt copy.
- [ ] Write out in scope:
  - Conservative backfill of `readFileState` after `Bash cat/head/tail/sed -n/grep` succeeds and Bash stdout is not truncated.
  - Generate `staleReadFileStateHint` after a Bash write-class command modifies an already-read file.
- [ ] Write out out of scope:
  - `seed_read_state`。
  - NotebookEdit。
  - prompt `# Using your tools`。
  - read-state metadata persistence.
- [ ] Write out the execution order:
  - Bash foreground command completes.
  - Construct `BashOutput`.
  - Compute the stale hint first, because it must be based on the read-state that existed before the command ran.
  - Then do the Bash read-state backfill.
  - Return the final `BashOutput`.

**Suggested doc body:**

```markdown
# Bash Read File State Runtime Contract

## Background

Spark does not rely on prompt copy like `# Using your tools` to require the model to Read first; instead it maintains a read-state producer inside the Bash runtime: conservatively recognized simple read-class Bash commands write file contents into readFileState, so the later Edit/Write read-before-write guard considers the file read.

## This Round's Scope

- Support conservative read-state backfill for Bash `cat`, `head`, `tail`, `sed -n`, `grep`/`egrep`/`fgrep`; no backfill when Bash stdout or the FileSystemPort read result is truncated.
- Support `staleReadFileStateHint` after a Bash write-class command modifies an already-read file.

## Out of Scope

- Seed read state not implemented.
- NotebookEdit not implemented.
- Prompt and provider-visible tool list not modified.
- Bash-produced read-state metadata not persisted.

## Runtime Order

1. The Bash foreground command finishes running.
2. The runtime first constructs the normal `BashOutput`.
3. If the command is a write-class command, scan the readFileState existing before execution, and append a stale hint when an mtime advanced after Bash started; the hint copy shows the first 5 paths relative to cwd, appending `and N more` beyond that, using `file/files` singular/plural.
4. If the command is a conservatively recognized read-class Bash command and Bash stdout is not truncated, the runtime re-reads the real file from FileSystemPort and writes it into readFileState; if the FileSystemPort read result is truncated, skip the backfill too, avoiding masquerading a full file the model never saw as read.
5. background, image output, interrupted produce no stale hint and no read-state backfill.
6. Non-semantic-failure provider-error produces no stale hint and no read-state backfill; `grep`/`egrep`/`fgrep` backfill only on exit code 0.
```

**Validation:**

```bash
git diff -- docs/runtime-tools/bash-read-file-state.md
```

Expected: only the spec doc above is added, no runtime code change.

---

## Phase 1: Failing Tests

**Purpose:** Lock the real gap and boundaries with unit tests first, avoiding patching only the `cat` spot.

**Files:**
- Modify: `apps/spark-cli/packages/core/tests/bash-handler.test.ts`

**Test helper changes:**

- [ ] Import `FileSystemPort`, `FileSystemReadTextResult`, `FileSystemStatResult` from `@spark/contracts`.
- [ ] Import `createReadFileStateKey` from `../src/tool/read-file-state.js`.
- [ ] Import the `ReadFileStateMap` type from `../src/tool/types.js`.
- [ ] Extend the `contextWith` options:

```ts
fileSystemPort?: FileSystemPort;
readFileState?: ReadFileStateMap;
```

- [ ] Pass through in the returned `ToolExecutionContext`:

```ts
fileSystemPort: options.fileSystemPort,
readFileState: options.readFileState,
```

- [ ] Extend the `executionResult` options, letting tests set the start time:

```ts
startedAt?: Date;
completedAt?: Date;
```

- [ ] Change the time inside `executionResult` to:

```ts
const now = new Date();
const startedAt = options.startedAt ?? now;
const completedAt = options.completedAt ?? startedAt;
```

And return:

```ts
startedAt,
completedAt,
```

**Add helper in test file:**

```ts
function memoryFileSystemPort(
  files: Record<
    string,
    {
      content: string;
      mtimeMs?: number;
      revisionId?: string;
    }
  >,
): FileSystemPort {
  return {
    async stat(request) {
      const file = files[request.path];
      if (!file) {
        throw new Error(`missing fixture file: ${request.path}`);
      }
      return {
        path: request.path,
        kind: "file",
        sizeBytes: Buffer.byteLength(file.content),
        mtimeMs: file.mtimeMs,
        revision: {
          id: file.revisionId ?? `${request.path}:${file.mtimeMs ?? 0}`,
          mtimeMs: file.mtimeMs,
          sizeBytes: Buffer.byteLength(file.content),
        },
      } satisfies FileSystemStatResult;
    },
    async readTextFile(request) {
      const file = files[request.path];
      if (!file) {
        throw new Error(`missing fixture file: ${request.path}`);
      }
      return {
        path: request.path,
        content: file.content,
        encoding: "utf8",
        bytesRead: Buffer.byteLength(file.content),
        sizeBytes: Buffer.byteLength(file.content),
        truncated: false,
        revision: {
          id: file.revisionId ?? `${request.path}:${file.mtimeMs ?? 0}`,
          mtimeMs: file.mtimeMs,
          sizeBytes: Buffer.byteLength(file.content),
        },
      } satisfies FileSystemReadTextResult;
    },
  } as FileSystemPort;
}
```

**Test cases to add under `describe("bashHandler", ...)`:**

- [ ] `it("backfills readFileState from successful cat before Edit", async () => { ... })`
  - Setup:
    - `filePath = resolve(defaultCommandRoot, ".env.example")`
    - `readFileState = new Map()`
    - `fileSystemPort = memoryFileSystemPort({ [filePath]: { content: "FOO=bar\n", mtimeMs: 1000 } })`
    - `executionPort.run` returns `status: "completed"`, `exitCode: 0`, `stdout: "FOO=bar\n"`
  - Run `bashHandler({ command: "cat .env.example" }, contextWith(...))`
  - Assert:
    - `readFileState.get(createReadFileStateKey(filePath, 1, undefined))?.content === "FOO=bar\n"`
    - `offset === undefined`
    - `limit === undefined`
    - `isPartialView === false`
    - `mtimeMs === 1000`

- [ ] `it("backfills ranged readFileState for head tail and sed print commands", async () => { ... })`
  - Use content `"a\nb\nc\nd\ne\n"`.
  - Run separate cases:
    - `head -n 2 fixture.txt` -> content `"a\nb"`、offset `1`、limit `2`
    - `tail -n 2 fixture.txt` -> content `"d\ne"`、offset `4`、limit `2`
    - `sed -n '2,3p' fixture.txt` -> content `"b\nc"`、offset `2`、limit `2`
  - Each case uses a fresh `readFileState`.

- [ ] `it("backfills full readFileState for grep only when grep exits zero", async () => { ... })`
  - Exit code `0` for `grep needle fixture.txt` writes full file content, offset/limit undefined.
  - Exit code `1` for `grep missing fixture.txt` does not write read-state.

- [ ] `it("does not backfill readFileState for complex or unsafe Bash read commands", async () => { ... })`
  - Assert no read-state for:
    - `cat fixture.txt | head`
    - `cat fixture.txt > out.txt`
    - `cat "$TARGET"`
    - `cat fixture.txt other.txt`
    - `sed -i 's/a/b/' fixture.txt`
    - `head -n 0 fixture.txt`

- [ ] `it("emits stale read hint when a write-like Bash command modifies a previously read file", async () => { ... })`
  - Prepopulate read state:

```ts
readFileState.set(createReadFileStateKey(filePath, 1, undefined), {
  path: filePath,
  content: "old\n",
  isPartialView: false,
  readAt: new Date(500),
  sourceTool: "Read",
  mtimeMs: 1000,
  sizeBytes: 4,
});
```

  - `executionResult.startedAt = new Date(1500)`
  - `fileSystemPort.stat` returns `mtimeMs = 2000`
  - command: `pnpm format`
  - Assert output contains:

```text
[This command modified 1 file you've previously read: fixture.ts. Call Read before editing.]
```

  - Assert `bashToolEntry.formatModelContent?.(output)` also contains the hint text.

- [ ] `it("does not emit stale hint when write-like Bash exits with provider error", async () => { ... })`
  - Cover provider-error path with `status: "failed"`, `exitCode: 2`, `command: "pnpm format"` and a newer mtime.
  - Assert stale hint is not appended.

- [ ] stale hint path-format test when multiple read files changed
  - Cover 6 changed read files.
  - Assert output uses relative cwd paths, `files`, first 5 paths, and `and 1 more`.

**Run failing tests:**

```bash
pnpm --filter @spark/core exec vitest run tests/bash-handler.test.ts
```

Expected before implementation: the new read-state/stale producer tests fail because Bash handler currently never writes `readFileState` and never fills `staleReadFileStateHint`.

---

## Phase 2: Bash Read-State Helper

**Purpose:** Add a small, focused runtime helper carrying conservative command recognition, file reading, read-state writing, stale hint generation.

**Files:**
- Create: `apps/spark-cli/packages/core/src/tool/handlers/bash-read-file-state.ts`

**Imports:**

```ts
import type { BashOutput, ExecutionResult, FileSystemPort, FileSystemStatResult, TraceContext } from "@spark/contracts";
import { resolveWorkspacePath } from "../path-policy.js";
import {
  createReadFileStateKey,
  findLatestReadFileState,
  normalizeReadFileStateMtimeMs,
} from "../read-file-state.js";
import type { ReadFileStateEntry, ToolExecutionContext } from "../types.js";
import { analyzeBashCommand, isBashCommandPermissionSafe, type BashCommandInvocation } from "./bash-command-parser.js";
import { isBashProviderErrorStatus } from "./bash-semantics.js";
```

**Public interfaces:**

```ts
interface BashReadFileSource {
  filePath: string;
  startLine?: number;
  endLine?: number;
  tailLines?: number;
  requiresExitZero?: boolean;
}

export async function applyBashReadFileStateEffects(input: {
  command: string;
  context: ToolExecutionContext;
  output: BashOutput;
  result: ExecutionResult;
}): Promise<void>;
```

**Core execution contract:**

```ts
export async function applyBashReadFileStateEffects(input: {
  command: string;
  context: ToolExecutionContext;
  output: BashOutput;
  result: ExecutionResult;
}): Promise<void> {
  const hint = await createStaleReadFileStateHint(input);
  if (hint) input.output.staleReadFileStateHint = hint;
  await backfillReadFileStateFromBash(input);
}
```

**Shared guard:**

- [ ] Implement `shouldSkipBashReadFileStateEffects(output: BashOutput): boolean`:
  - skip when `output.backgroundTaskId` exists
  - skip when `output.isImage === true`
  - skip when `output.interrupted === true`
  - skip provider-error output; non-semantic shell failures produce neither stale hint nor read-state backfill

**Read command parser:**

- [ ] Implement `collectBashReadFileSources(command: string): BashReadFileSource[]`.
- [ ] First reject command if raw text contains any of `|`, `<`, `>`.
- [ ] Use `analyzeBashCommand(command)`.
- [ ] Reject if `!isBashCommandPermissionSafe(analysis)`.
- [ ] Reject if `analysis.hasRedirects`.
- [ ] For every command invocation:
  - Try `parseSedPrintSource`.
  - Else `parseCatSource`.
  - Else `parseHeadSource`.
  - Else `parseTailSource`.
  - Else, only when `analysis.commands.length === 1`, try `parseGrepSource`.
  - Else, if multi-command and command text matches `/^\s*(echo|printf|true|:)\b/`, ignore that segment.
  - Else return `[]`.

**Command-specific rules:**

- [ ] `cat`
  - command name must be `cat`
  - accepted flags: `-n`, `--number`
  - exactly one non-flag file path
  - reject file path `-`
  - returns full source: no offset/limit

- [ ] `head`
  - command name must be `head`
  - default count `10`
  - accepted count forms:
    - `-n N`
    - `--lines N`
    - `--lines=N`
    - `-nN`
    - `-N`
  - count must be positive integer
  - exactly one file path, not `-`
  - returns `{ startLine: 1, endLine: count }`

- [ ] `tail`
  - command name must be `tail`
  - same count parser as `head`
  - returns `{ tailLines: count }`

- [ ] `sed`
  - command name must be `sed`
  - must include quiet mode: `-n`, any short flag containing `n`, `--quiet`, or `--silent`
  - reject `-i`, any short flag containing `i`, `--in-place`, `--in-place=*`, `-e`, `--expression`
  - accepted print expressions:
    - `/^(\d+)p$/`
    - `/^(\d+),(\d+)p$/`
  - exactly one expression and one file path
  - returns matching start/end lines

- [ ] `grep` / `egrep` / `fgrep`
  - command name must be one of `grep`, `egrep`, `fgrep`
  - only accepted when the whole Bash command has exactly one command invocation
  - exactly one pattern argument and one file path
  - reject file path `-`
  - reject file path containing glob characters matched by `/[*?[{]/`
  - accepted flags:
    - short combined flags matching `/^-[niwxEFGPHh]+$/`
    - context short flags matching `/^-[ABC]\d+$/`
    - context long flags matching `/^--(?:after-context|before-context|context)=\d+$/`
    - `-A N`, `-B N`, `-C N` where `N` is digits
    - `--line-number`
    - `--ignore-case`
    - `--word-regexp`
    - `--line-regexp`
    - `--extended-regexp`
    - `--fixed-strings`
    - `--basic-regexp`
    - `--perl-regexp`
    - `--with-filename`
    - `--no-filename`
    - `--color=never`
    - `--color=auto`
  - returns full source with `requiresExitZero: true`

**Backfill algorithm:**

- [ ] Implement `backfillReadFileStateFromBash`.
- [ ] Return early if `shouldSkipBashReadFileStateEffects(output)`.
- [ ] Return early if `!context.fileSystemPort || !context.readFileState`.
- [ ] Collect sources and filter `source.requiresExitZero ? result.exitCode === 0 : true`.
- [ ] Resolve every source file with:

```ts
const resolvedPath = resolveWorkspacePath({
  inputPath: source.filePath,
  operation: "read",
  workingDirectory: context.workingDirectory,
  workspaceRoot: context.workspaceRoot,
});
```

- [ ] Skip if `findLatestReadFileState(context.readFileState, resolvedPath)` returns an entry.
- [ ] `stat` via `context.fileSystemPort.stat({ path: resolvedPath, trace }, { signal })`.
- [ ] Skip if `stat.kind !== "file"`.
- [ ] Skip if `stat.sizeBytes > 10 * 1024 * 1024`.
- [ ] Re-check `context.abortSignal.aborted`; skip if aborted.
- [ ] `readTextFile` via `context.fileSystemPort.readTextFile({ path: resolvedPath, maxBytes: 10 * 1024 * 1024, trace }, { signal })`.
- [ ] Compute selected content:
  - full source: whole content
  - head/sed range: split on `\n`, `start = max(1, startLine)`, `end = max(start, endLine ?? start)`, skip when `start > lineCount`
  - tail: split on `\n`, pop trailing empty line, skip when no lines, `count = min(tailLines, lineCount)`, `offset = lineCount - count + 1`, `limit = count`
- [ ] Set `readFileState`:

```ts
const entry: ReadFileStateEntry = {
  path: resolvedPath,
  content: selectedContent,
  offset,
  limit,
  isPartialView: false,
  readAt: new Date(),
  revisionId: read.revision?.id ?? stat.revision?.id,
  mtimeMs: normalizeReadFileStateMtimeMs(read.revision?.mtimeMs ?? stat.revision?.mtimeMs ?? stat.mtimeMs),
  sizeBytes: read.revision?.sizeBytes ?? stat.revision?.sizeBytes ?? stat.sizeBytes,
};
context.readFileState.set(createReadFileStateKey(resolvedPath, offset ?? 1, limit), entry);
```

- [ ] Do not set `sourceTool: "Bash"` in this phase. Existing type only allows `"Read" | "Write" | "Edit"` and compact projection treats undefined like read-compatible state; widening persistence is intentionally out of scope.
- [ ] Catch and ignore per-file stat/read errors (best-effort).

**Stale hint algorithm:**

- [ ] Implement `createStaleReadFileStateHint`.
- [ ] Return early if `shouldSkipBashReadFileStateEffects(output)`.
- [ ] Return early if `!context.fileSystemPort || !context.readFileState`.
- [ ] Return early unless command matches:

```ts
const WRITE_COMMAND_MARKERS = new RegExp(
  [
    "--write",
    "--fix",
    "--in-place",
    "--auto-correct",
    "\\brun\\s+format\\b",
    "\\brun\\s+fix\\b",
    "\\b(yarn|pnpm)\\s+format\\b",
    "\\blint:file\\b",
    "\\blint:fix\\b",
    "\\bblack\\b",
    "\\bisort\\b",
    "\\bruff\\s+format\\b",
    "\\bcargo\\s+(fmt|fix)\\b",
    "\\brustfmt\\b",
    "\\bgo\\s+fmt\\b",
    "\\bterraform\\s+fmt\\b",
    "\\bdprint\\s+fmt\\b",
    "\\bswiftformat\\b",
    "\\bphpcbf\\b",
  ].join("|"),
);
```

- [ ] For each read-state entry:
  - stat `entry.path`
  - compute `currentMtime = normalizeReadFileStateMtimeMs(stat.revision?.mtimeMs ?? stat.mtimeMs)`
  - compute `entryMtime = normalizeReadFileStateMtimeMs(entry.mtimeMs)`
  - include path only when `currentMtime > result.startedAt.getTime()` and `currentMtime > entryMtime`
- [ ] Return undefined if no paths changed.
- [ ] Return exact provider-facing string shape:

```ts
`[This command modified ${paths.length} ${paths.length === 1 ? "file" : "files"} you've previously read: ${displayPaths}${hiddenSuffix}. Call Read before editing.]`
```

**Trace helper:**

- [ ] Add a local `createBashReadFileStateTrace(context: ToolExecutionContext): TraceContext` mirroring existing Bash/Read/Edit trace shape:

```ts
function createBashReadFileStateTrace(context: ToolExecutionContext): TraceContext {
  return {
    traceId: context.traceId,
    spanId: context.spanId,
    parentSpanId: context.parentSpanId,
    sessionId: context.sessionId,
    turnId: context.turnId,
  } as unknown as TraceContext;
}
```

**Run focused tests:**

```bash
pnpm --filter @spark/core exec vitest run tests/bash-handler.test.ts
```

Expected after Phase 2 only: tests still fail until handler integration imports and calls the helper.

---

## Phase 3: Handler Integration

**Purpose:** Wire the helper into the foreground Bash completion path, keeping the output formatter and image/background branches unpolluted.

**Files:**
- Modify: `apps/spark-cli/packages/core/src/tool/handlers/bash.ts`
- Do not modify unless tests reveal necessity: `apps/spark-cli/packages/core/src/tool/handlers/bash-output.ts`
- Do not modify: `apps/spark-cli/packages/contracts/src/tools/bash.ts`
- Do not modify: `apps/spark-cli/packages/core/src/tool/handlers/bash-model-content.ts`

**Steps:**

- [ ] Import helper:

```ts
import { applyBashReadFileStateEffects } from "./bash-read-file-state.js";
```

- [ ] Replace current direct return at the end of `bashHandler`:

```ts
return toBashOutput(result, parsed, context, {
  progressTiming,
  stderrSuffix: cwdDecision.stderrSuffix,
});
```

with:

```ts
const output = await toBashOutput(result, parsed, context, {
  progressTiming,
  stderrSuffix: cwdDecision.stderrSuffix,
});
await applyBashReadFileStateEffects({
  command: parsed.command,
  context,
  output,
  result,
});
return output;
```

- [ ] Do not call helper in `parsed.run_in_background` branch.
- [ ] Do not call helper for `emptyBashOutput`; backfill is tied to actual Bash execution, not empty command.
- [ ] Keep stale hint generation before backfill inside the helper.

**Run focused tests:**

```bash
pnpm --filter @spark/core exec vitest run tests/bash-handler.test.ts
```

Expected: new Bash read-state and stale hint tests pass.

---

## Phase 4: Boundary Hardening

**Purpose:** Prevent the implementation covering only the happy path; lock the conservative boundaries.

**Files:**
- Modify: `apps/spark-cli/packages/core/tests/bash-handler.test.ts`
- Modify if gaps are found: `apps/spark-cli/packages/core/src/tool/handlers/bash-read-file-state.ts`

**Checklist:**

- [ ] Add or verify a test that `cat -n fixture.txt` backfills full content.
- [ ] Add or verify a test that `cat --number fixture.txt` backfills full content.
- [ ] Add or verify a test that `head --lines=2 fixture.txt` works.
- [ ] Add or verify a test that `head -2 fixture.txt` works.
- [ ] Add or verify a test that `tail --lines 2 fixture.txt` works.
- [ ] Add or verify a test that `sed --quiet '3p' fixture.txt` works.
- [ ] Add or verify a test that `sed --expression '3p' fixture.txt` does not backfill.
- [ ] Add or verify a test that `grep -n --color=never needle fixture.txt` backfills only on exit `0`.
- [ ] Add or verify a test that `grep needle "*.txt"` does not backfill.
- [ ] Add or verify a test that a file over 10MB does not backfill.
- [ ] Add or verify a test that existing same-path read state is not overwritten.
- [ ] Add or verify a test that stale hint ignores files whose current mtime is newer than read-state but not newer than Bash `startedAt`.
- [ ] Add or verify a test that stale hint ignores files whose mtime cannot be stat'ed.
- [ ] Add or verify a test that Bash stdout truncation skips read-state backfill.

**Run focused tests:**

```bash
pnpm --filter @spark/core exec vitest run tests/bash-handler.test.ts
```

Expected: all Bash handler tests pass.

---

## Phase 5: Typecheck, Lint, And Final Review

**Purpose:** Confirm the change did not overreach, and introduced no type or lint problems.

**Commands:**

```bash
pnpm --filter @spark/core typecheck
pnpm --filter @spark/core lint
pnpm typecheck
pnpm lint
```

**Checklist:**

- [ ] `pnpm --filter @spark/core exec vitest run tests/bash-handler.test.ts` passes.
- [ ] `pnpm --filter @spark/core typecheck` passes.
- [ ] `pnpm --filter @spark/core lint` passes.
- [ ] `pnpm typecheck` passes.
- [ ] `pnpm lint` passes.
- [ ] `git diff --stat` only includes:
  - `docs/runtime-tools/bash-read-file-state.md`
  - `apps/spark-cli/packages/core/src/tool/handlers/bash-read-file-state.ts`
  - `apps/spark-cli/packages/core/src/tool/handlers/bash.ts`
  - `apps/spark-cli/packages/core/tests/bash-handler.test.ts`
  - this plan file if it is part of the same branch.
- [ ] Confirm no changes in:
  - `apps/spark-cli/packages/contracts/src/tools/bash.ts`
  - `packages/ui`
  - desktop/app/service/protocol files
- [ ] Manually inspect provider-visible output for stale hint:

```text
[This command modified 1 file you've previously read: fixture.ts. Call Read before editing.]
```

- [ ] Manually inspect read-state effect for ticket path:
  - `Bash cat .env.example`
  - next `Edit .env.example`
  - expected: no `File has not been read yet` solely because the previous read was via Bash `cat`.

---

## Risk Notes

- **Command parsing risk:** the Bash read-state parser must be a conservative whitelist. Complex Bash not backfilling is acceptable; wrong backfill is not.
- **stale order risk:** the stale hint must be computed before the backfill, otherwise the same write-class command may pollute its own read state into the stale check.
- **range read semantics risk:** `head/tail/sed` produce a range view, but not an `isPartialView`. This matches the existing Read range semantics; do not mark it partial, otherwise Edit/Write keep refusing.
- **metadata risk:** do not extend `sourceTool` or persist metadata this round. Otherwise it would touch compact/resume projection, outside this feedback's root cause.
- **provider-error / truncated stdout risk:** non-semantic failures must skip the stale hint and read-state backfill; do not let failed Bash stdout pollute read-state. Truncated Bash stdout must also skip backfill, avoiding masquerading a full file the model never saw as read. `grep`/`egrep`/`fgrep` still backfill only on exit code 0 via `requiresExitZero`.

## Implementation Acceptance

After this plan completes, Spark should satisfy:

- `Bash cat .env.example` lets a later `Edit .env.example` pass the read-before-write guard.
- Simple safe forms of `Bash head/tail/sed -n/grep` produce read-state per the conservative semantics above.
- When formatter/fixer-class Bash commands modify an already-read file, a `Call Read before editing` stale hint is appended to the model.
- background Bash, image Bash output and interrupted Bash output are unaffected.
- No reliance on prompt teaching the model "cat does not count as Read"; the runtime itself provides the read-state producer.
