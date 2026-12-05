# Bash Cwd Persistence Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Implement Bash cwd persistence semantics: the Bash tool still starts a new shell process each time, but after a successful command ends it captures the final `pwd -P` and writes it back to the current runtime's `workingDirectory`, so the next Bash/tool call runs from the updated cwd.

**Architecture:** No long-lived shell subprocess is introduced, and env / alias / function are not persisted. Only an internal cwd capture channel is added for Bash foreground execution: the execution adapter writes a cwd file after the command succeeds, `ExecutionResult` carries back `resolvedCwd`, and the Bash handler updates the runtime cwd through a narrow setter on the tool context. If after a successful main-thread foreground Bash the cwd leaves the session project boundary, it is reset back to the session root, and `Shell cwd was reset to <root>` is appended through Bash stderr.

**Persistence boundary:** This plan only updates the `workingDirectory` of the current `AgentRuntime` instance. The cwd after a Bash `cd` is not yet written back to `SessionInfo.directory/path`: `directory` currently also serves session listing and `--continue` discovery filtering, and `path` serves workspace/display/fork ownership semantics; letting them drift with `cd` inside tools would change session discovery and workspace ownership behavior, with an impact beyond this plan's Bash provider-visible goal. `workspaceRoot` / `projectID` / persisted message `path.root` all keep the stable workspace identity from context initialization; only `workingDirectory` / message `path.cwd` in the execution semantics may follow Bash `cd` changes.

**Tech Stack:** TypeScript, Vitest, `@spark/contracts`, `@spark/adapters` NodeExecutionAdapter, `@spark/core` Bash handler / ToolExecutor / AgentRuntime。

---

## Background and Baseline

The current spark Bash prompt declares "Working directory persists between calls", but the production path does not write the cwd after Bash execution back to the runtime:

- `apps/spark-cli/packages/core/src/tool/handlers/bash.ts` only puts `context.workingDirectory` into `ExecutionRequest.cwd`.
- `apps/spark-cli/packages/adapters/src/exec/index.ts` after execution completes only returns stdout/stderr/exit/status, with no final cwd returned.
- `apps/spark-cli/packages/core/src/tool/executor/call-runner.ts` only reads `deps.getWorkingDirectory()`, and has no `setWorkingDirectory()` channel.
- `apps/spark-cli/packages/core/src/runtime/agent-runtime.ts` holds `this.workingDirectory`, but the Bash tool cannot update it.

The target behavior is not to reuse the same shell process: every Bash call spawns a new shell, but the command wrapper appends:

```bash
eval <user command> && pwd -P > <cwdFile>
```

After the command ends the main process reads `cwdFile`, and if the cwd changed it updates the internal shell cwd. The next Bash call still starts a new shell, only the `cwd` argument uses the cwd recorded last time.

### Provider-visible cwd reset

The old plan only implemented Bash cwd persistence, and did not implement the out-of-bounds cwd reset hint. The boundary is now updated: after a successful main-thread foreground Bash execution, if the final cwd leaves the session project boundary, the runtime must reset back to the session root, and append `Shell cwd was reset to <root>` through Bash stderr.

This is not a standalone `<system-reminder>`, nor a message assembled by the serializer layer; it belongs to the provider-visible content of the Bash tool result. `resolvedCwd` is still an internal field and must not go directly into provider-visible output.

## Non-Goals

- Do not implement shell provider selection logic; this plan does not handle `/bin/sh` vs bash/zsh.
- Do not implement timeout auto-background.
- Do not change the provider-visible `tool_result` content in non-cwd-reset scenarios.
- Do not let hooks/plugin configured commands capture cwd automatically.
- Do not let background Bash update the cwd.
- Do not persist shell env, alias, function or shell option.
- Do not write Bash `cd` back to the session store; resume/continue semantics need a separate design, and workspace ownership fields must not drift with the cwd inside tools.

## Side-Effect Isolation Constraints

This implementation must contain the behavior within Bash foreground execution, and it is forbidden to spread cwd persistence into generic shell / generic tool behavior.

- For foreground calls of the Bash tool, cwd capture must be on by default; this is the Bash semantics to be implemented this time.
- For the generic execution adapter / generic `mode: "shell"` requests, `captureCwdAfterSuccess` must be off by default; at this stage only `apps/spark-cli/packages/core/src/tool/handlers/bash.ts` may set it explicitly for foreground Bash.
- The configured hooks in `apps/spark-cli/packages/core/src/hooks/configured-runner.ts` keep using the original `mode: "shell"`, must not set `captureCwdAfterSuccess`, and must not update the runtime cwd.
- `NodeExecutionAdapter` must not wrap every `mode: "shell"` in the cwd wrapper by default; it wraps only when the request explicitly carries `captureCwdAfterSuccess: true`.
- The cwd capture file uses the system temp directory and must not reuse the persisted output directory, to avoid changing the Bash execution success rate when the output directory is not writable.
- `setWorkingDirectory` serves only as the internal channel by which the Bash handler consumes `result.resolvedCwd`; the executor does not do generic inference such as "update automatically when it sees a cwd in the output".
- Bash `cd` only updates the current runtime's `workingDirectory`; `workspaceRoot` keeps the workspace boundary from context initialization, so later tools such as Read/Edit/Glob/Agent do not let workspace ownership drift with the cwd.
- `resolvedCwd` must not be written into `BashOutput`, and must not enter `formatBashModelContent`, the tool result serializer, or the provider-visible content of history persistence; only on a real reset may the `Shell cwd was reset to <root>` text be exposed.
- Bash failed / timed_out / cancelled / spawn_error / backgrounded must not update the cwd.
- The Bash tool metadata currently has `concurrentSafe: false`, and this implementation does not change the concurrency scheduling semantics; if parallel Bash is allowed in the future, design cwd update ordering separately.
- Windows must also support cwd capture, but the implementation must use `cmd.exe`-compatible syntax, and must not wrap a POSIX wrapper onto a Windows shell. The first version covers only the default `cmd.exe` / `ComSpec` path; if the Bash tool supports an explicit PowerShell shell in the future, add a PowerShell wrapper separately.

## File Responsibilities

- `apps/spark-cli/packages/contracts/src/interfaces/execution.port.ts`
  - Extend the internal cwd capture contract of the execution request/result.
- `apps/spark-cli/packages/adapters/src/exec/index.ts`
  - In NodeExecutionAdapter call the cwd capture plan, and fill `resolvedCwd` back into the result.
- `apps/spark-cli/packages/adapters/src/exec/cwd-capture.ts`
  - Encapsulate Bash cwd wrapper generation, cwd file reading, realpath validation and temp file cleanup.
- `apps/spark-cli/packages/core/src/tool/types.ts`
  - Add an optional cwd setter to `ToolExecutionContext`.
- `apps/spark-cli/packages/core/src/tool/executor/types.ts`
  - Add an optional `setWorkingDirectory` to executor options/deps.
- `apps/spark-cli/packages/core/src/tool/executor/call-runner.ts`
  - Inject the cwd setter into the tool context.
- `apps/spark-cli/packages/core/src/runtime/agent-runtime.ts`
  - Provide the setter, writing a valid cwd into the current runtime instance; while keeping a stable `workspaceRoot` for project identity and the message root.
- `apps/spark-cli/packages/core/src/tool/handlers/bash.ts`
  - The Bash foreground request turns on cwd capture, and after success consumes `result.resolvedCwd`.
- `apps/spark-cli/packages/adapters/tests/exec.test.ts`
  - Cover cwd capture at the adapter layer.
- `apps/spark-cli/packages/core/tests/bash-handler.test.ts`
  - Cover whether the Bash handler calls the cwd setter.
- `apps/spark-cli/packages/core/tests/runtime-tool-loop.test.ts`
  - Cover runtime-level cwd persistence across Bash calls.

## Task 1: Extend the Execution Contract

**Files:**
- Modify: `apps/spark-cli/packages/contracts/src/interfaces/execution.port.ts`

- [ ] **Step 1: Write the contract fields**

Add to `ExecutionRequest`:

```ts
  /**
   * Internal state capture. Defaults to false and must only be enabled by the
   * Bash tool for foreground executions. This must not be used for hooks or
   * generic shell commands.
   */
  captureCwdAfterSuccess?: boolean;
```

Add to `ExecutionResult`:

```ts
  /**
   * Final real cwd captured after a successful command. This is internal runtime
   * state and must not be serialized into provider-visible tool output.
   */
  resolvedCwd?: string;
```

- [ ] **Step 2: Run the contract typecheck**

Run:

```bash
pnpm --filter @spark/contracts typecheck
```

Expected: PASS。

## Task 2: The Adapter Captures the Final cwd of a Successful Command

**Files:**
- Modify: `apps/spark-cli/packages/adapters/src/exec/index.ts`
- Add: `apps/spark-cli/packages/adapters/src/exec/cwd-capture.ts`
- Test: `apps/spark-cli/packages/adapters/tests/exec.test.ts`

- [ ] **Step 1: Write the failing test first: a successful shell command returns resolvedCwd**

Add a test in `exec.test.ts`, using a temp directory and the real `NodeExecutionAdapter`:

```ts
it("captures final cwd for successful foreground shell commands when requested", async () => {
  const root = await mkdtemp(join(tmpdir(), "zcode-exec-cwd-"));
  const child = join(root, "child");
  await mkdir(child);

  try {
    const adapter = new NodeExecutionAdapter();
    const result = await adapter.run({
      command: {
        mode: "shell",
        command: `cd ${JSON.stringify(child)}`,
      },
      cwd: root,
      captureCwdAfterSuccess: true,
    });

    expect(result.status).toBe("completed");
    expect(result.exitCode).toBe(0);
    expect(result.resolvedCwd).toBe(await realpath(child));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
```

- [ ] **Step 2: Write a test that a default shell request does not capture cwd**

This test guarantees the generic `mode: "shell"` behavior is unchanged, to avoid affecting hooks or other future shell callers:

```ts
it("does not capture cwd for generic shell commands by default", async () => {
  const root = await mkdtemp(join(tmpdir(), "zcode-exec-cwd-default-"));
  const child = join(root, "child");
  await mkdir(child);

  try {
    const adapter = new NodeExecutionAdapter();
    const result = await adapter.run({
      command: {
        mode: "shell",
        command: `cd ${JSON.stringify(child)}`,
      },
      cwd: root,
    });

    expect(result.status).toBe("completed");
    expect(result.exitCode).toBe(0);
    expect(result.resolvedCwd).toBeUndefined();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
```

Imports need to be added:

```ts
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
```

- [ ] **Step 3: Write a test that a failed command does not update cwd**

```ts
it("does not capture cwd when the shell command exits non-zero", async () => {
  const root = await mkdtemp(join(tmpdir(), "zcode-exec-cwd-fail-"));
  const child = join(root, "child");
  await mkdir(child);

  try {
    const adapter = new NodeExecutionAdapter();
    const result = await adapter.run({
      command: {
        mode: "shell",
        command: `cd ${JSON.stringify(child)}; false`,
      },
      cwd: root,
      captureCwdAfterSuccess: true,
    });

    expect(result.status).toBe("failed");
    expect(result.exitCode).toBe(1);
    expect(result.resolvedCwd).toBeUndefined();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
```

- [ ] **Step 4: Write a test that Windows does not enable POSIX cwd capture**

This test keeps the first version from changing Windows shell behavior:

```ts
it("does not wrap Windows shell commands for POSIX cwd capture", () => {
  const resolved = resolveExecutionCommand(
    {
      mode: "shell",
      command: "cd C:\\repo",
    },
    {
      env: {
        COMSPEC: "C:\\Windows\\System32\\cmd.exe",
      },
      platform: "win32",
    },
  );

  expect(resolved).toEqual({
    args: [],
    file: "cd C:\\repo",
    shell: "C:\\Windows\\System32\\cmd.exe",
  });
});
```

If the wrapper helper is finally exported separately as a testable function, change this to assert directly that on Windows `createSpawnPlan(...).cwdFilePath === undefined`.

- [ ] **Step 5: Run the tests to confirm failure**

Run:

```bash
pnpm --filter @spark/adapters test -- tests/exec.test.ts
```

Expected: FAIL, because `resolvedCwd` is not implemented yet.

- [ ] **Step 6: Implement the cwd wrapper**

Construct the cwd capture plan before `NodeExecutionAdapter.spawnChild()`, without rewriting the request directly. The cwd capture details go in `src/exec/cwd-capture.ts`, to avoid further bloating `index.ts`.

```ts
interface CwdCapturePlan {
  command: ExecutionCommand;
  cwdFilePath?: string;
}
```

New helper behavior:

```ts
function createCwdCapturePlan(
  request: ExecutionRequest,
  platform: NodeJS.Platform,
): CwdCapturePlan {
  if (
    request.captureCwdAfterSuccess !== true ||
    request.command.mode !== "shell" ||
    platform === "win32"
  ) {
    return { command: request.command };
  }

  const cwdCaptureDir = tmpdir();
  mkdirSync(cwdCaptureDir, { recursive: true });
  const cwdFilePath = join(cwdCaptureDir, `zcode-${crypto.randomUUID()}-cwd`);
  const wrappedCommand = `${request.command.command}\n__zcode_status=$?\nif [ "$__zcode_status" -eq 0 ]; then pwd -P > ${shellQuote(cwdFilePath)}; fi\nexit "$__zcode_status"`;

  return {
    command: {
      ...request.command,
      command: wrappedCommand,
    },
    cwdFilePath,
  };
}
```

Add `shellQuote(value: string)`, used only for the POSIX cwd file path:

```ts
function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}
```

Comments go next to the wrapper:

```ts
// Fix reason: the Bash prompt declares that cwd is kept across calls, but after execution it was never written back to the runtime cwd.
// Each Bash call still starts a new shell; after success only the final pwd -P is written back to the main process, and env/alias/function cannot be persisted.
// The default shell, hooks and background commands do not take this branch, to avoid changing other execution surfaces.
```

- [ ] **Step 7: Fill cwdFilePath back into the result**

Save `cwdFilePath` in `run()`, and read it after the child completes:

```ts
const resolvedCwd = readCapturedCwd(cwdFilePath);
```

`readCapturedCwd` must satisfy:

```ts
function readCapturedCwd(cwdFilePath?: string): string | undefined {
  if (!cwdFilePath) return undefined;
  try {
    const value = readFileSync(cwdFilePath, "utf8").replace(/\r?\n$/u, "");
    if (!value) return undefined;
    const stats = statSync(value);
    if (!stats.isDirectory()) return undefined;
    return realpathSync(value);
  } catch {
    return undefined;
  } finally {
    try {
      unlinkSync(cwdFilePath);
    } catch {
      // ignore cleanup failure
    }
  }
}
```

The sync fs imports need `readFileSync`, `realpathSync`, `statSync`, `unlinkSync` added.

- [ ] **Step 8: Run the adapter tests**

Run:

```bash
pnpm --filter @spark/adapters test -- tests/exec.test.ts
```

Expected: PASS。

## Task 3: Add a cwd Setter to the Tool Context

**Files:**
- Modify: `apps/spark-cli/packages/core/src/tool/types.ts`
- Modify: `apps/spark-cli/packages/core/src/tool/executor/types.ts`
- Modify: `apps/spark-cli/packages/core/src/tool/executor/call-runner.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/agent-runtime.ts`

- [ ] **Step 1: Extend the types**

Add to `ToolExecutionContext`:

```ts
  setWorkingDirectory?: (cwd: string) => void | Promise<void>;
```

Add to `ToolExecutorOptions` and `ToolExecutorDeps`:

```ts
  setWorkingDirectory?: (cwd: string) => void | Promise<void>;
```

Note: do not call this setter automatically in the executor based on arbitrary tool output. The call site may appear only in the Bash handler.

- [ ] **Step 2: call-runner injects the context**

When constructing `context`, add:

```ts
      setWorkingDirectory: deps.setWorkingDirectory,
```

- [ ] **Step 3: runtime provides the setter**

At the place where `AgentRuntime` creates the tool executor deps, add:

```ts
        setWorkingDirectory: (cwd) => {
          this.workingDirectory = cwd;
        },
```

Put the comment next to the setter:

```ts
        // After a successful Bash execution the cwd is written back; only the current runtime instance is updated, to avoid polluting the parent agent or other sessions.
```

- [ ] **Step 4: Run the core typecheck**

Run:

```bash
pnpm --filter @spark/core typecheck
```

Expected: PASS。

## Task 4: The Bash Handler Consumes resolvedCwd

**Files:**
- Modify: `apps/spark-cli/packages/core/src/tool/handlers/bash.ts`
- Test: `apps/spark-cli/packages/core/tests/bash-handler.test.ts`

- [ ] **Step 1: Write the handler test first: a successful foreground run updates cwd**

Add in `bash-handler.test.ts`:

```ts
it("updates session cwd from successful foreground Bash execution", async () => {
  const nextCwd = resolve("/tmp/zcode-next-cwd");
  let observedCwd: string | undefined;
  let capturedRequest: ExecutionRequest | undefined;
  const executionPort: ExecutionPort = {
    async run(request) {
      capturedRequest = request;
      return executionResult({
        status: "completed",
        exitCode: 0,
        resolvedCwd: nextCwd,
      });
    },
  };

  await bashHandler(
    { command: "cd /tmp/zcode-next-cwd" } satisfies BashInput,
    contextWith(executionPort, {
      setWorkingDirectory: (cwd) => {
        observedCwd = cwd;
      },
    }),
  );

  expect(capturedRequest?.captureCwdAfterSuccess).toBe(true);
  expect(observedCwd).toBe(nextCwd);
});
```

The `contextWith` helper needs to support a `setWorkingDirectory` override.

- [ ] **Step 2: Write a test that background does not update cwd**

```ts
it("does not capture or update cwd for background Bash execution", async () => {
  let observedCwd: string | undefined;
  let capturedRequest: ExecutionRequest | undefined;
  const executionPort: ExecutionPort = {
    async run() {
      throw new Error("run should not be used for background execution");
    },
    async start(request) {
      capturedRequest = request;
      return {
        taskId: "exec_bg",
        status: "running",
        startedAt: new Date(),
      };
    },
  };

  await bashHandler(
    { command: "cd /tmp", run_in_background: true } satisfies BashInput,
    contextWith(executionPort, {
      setWorkingDirectory: (cwd) => {
        observedCwd = cwd;
      },
    }),
  );

  expect(capturedRequest?.captureCwdAfterSuccess).toBeUndefined();
  expect(observedCwd).toBeUndefined();
});
```

- [ ] **Step 3: Write tests that failed / timed_out do not update cwd**

```ts
it.each([
  ["failed", executionResult({ status: "failed", exitCode: 1, resolvedCwd: "/tmp/ignored" })],
  ["timed_out", executionResult({ status: "timed_out", timedOut: true, resolvedCwd: "/tmp/ignored" })],
])("does not update cwd for %s Bash results", async (_name, result) => {
  let observedCwd: string | undefined;
  const executionPort: ExecutionPort = {
    async run() {
      return result;
    },
  };

  await bashHandler(
    { command: "cd /tmp && false" } satisfies BashInput,
    contextWith(executionPort, {
      setWorkingDirectory: (cwd) => {
        observedCwd = cwd;
      },
    }),
  );

  expect(observedCwd).toBeUndefined();
});
```

- [ ] **Step 4: Run the tests to confirm failure**

Run:

```bash
pnpm --filter @spark/core test -- tests/bash-handler.test.ts
```

Expected: FAIL, because the Bash request does not set capture or does not consume `resolvedCwd`.

- [ ] **Step 5: Implement the Bash handler update**

In `createExecutionRequest`:

```ts
    captureCwdAfterSuccess: input.run_in_background ? undefined : true,
```

After the `bashHandler` foreground run, consume before `toBashOutput`:

```ts
  if (result.status === "completed" && result.exitCode === 0 && result.resolvedCwd) {
    await context.setWorkingDirectory?.(result.resolvedCwd);
  }
```

Comment:

```ts
  // Fix reason: Bash does not reuse the shell process, so the final cwd of a successful Bash must be written back to the session, for later calls to run from the new cwd.
  // This only updates the internal runtime cwd, and does not change the provider-visible Bash output.
```

- [ ] **Step 6: Run the handler tests**

Run:

```bash
pnpm --filter @spark/core test -- tests/bash-handler.test.ts
```

Expected: PASS。

## Task 5: Runtime-Level Regression Test

**Files:**
- Test: `apps/spark-cli/packages/core/tests/runtime-tool-loop.test.ts`

- [ ] **Step 1: Write the cross-Bash-call cwd persistence test**

Add a runtime integration test, using a fake execution port to observe the second cwd:

```ts
it("persists Bash cwd updates across tool calls in the same runtime", async () => {
  const root = resolve("/tmp/zcode-runtime-cwd-root");
  const child = resolve(root, "child");
  const observedCwds: string[] = [];
  const executionPort: ExecutionPort = {
    async run(request) {
      observedCwds.push(request.cwd ?? "");
      if (observedCwds.length === 1) {
        return executionResult({
          status: "completed",
          exitCode: 0,
          resolvedCwd: child,
        });
      }
      return executionResult({
        status: "completed",
        exitCode: 0,
        stdout: request.cwd ?? "",
      });
    },
  };

  const runtime = createRuntimeForTest({
    executionPort,
    workingDirectory: root,
  });

  await runSingleToolCall(runtime, {
    id: "toolu_cd",
    name: "Bash",
    input: { command: "cd child" },
  });
  await runSingleToolCall(runtime, {
    id: "toolu_pwd",
    name: "Bash",
    input: { command: "pwd" },
  });

  expect(observedCwds).toEqual([root, child]);
});
```

If the existing `runtime-tool-loop.test.ts` does not have exactly the same helper, reuse that file's existing runtime factory and tool-call driving approach, and do not add a second runtime harness.

- [ ] **Step 2: Run the runtime tests**

Run:

```bash
pnpm --filter @spark/core test -- tests/runtime-tool-loop.test.ts
```

Expected: PASS。

## Task 6: Side-Effect Regression Tests

**Files:**
- Test: `apps/spark-cli/packages/core/tests/tool-executor-trace.test.ts`
- Test: `apps/spark-cli/packages/core/tests/bash-handler.test.ts`
- Test: `apps/spark-cli/packages/core/tests/tool-contracts.test.ts`

- [ ] **Step 1: configured hooks do not set cwd capture**

Near the existing configured hook test, assert that the hook request does not turn on cwd capture:

```ts
expect(capturedRequest?.captureCwdAfterSuccess).toBeUndefined();
```

If the current test does not expose `capturedRequest`, only modify that test's fake `ExecutionPort.run` to collect the request, and do not add a second hook harness.

- [ ] **Step 2: Bash provider-visible output does not contain resolvedCwd**

Add in `bash-handler.test.ts`:

```ts
it("does not expose resolved cwd in provider-visible Bash content", async () => {
  const executionPort: ExecutionPort = {
    async run() {
      return executionResult({
        status: "completed",
        exitCode: 0,
        resolvedCwd: "/tmp/secret-cwd",
        stdout: "ok\n",
      });
    },
  };

  const output = (await bashHandler(
    { command: "cd /tmp/secret-cwd && echo ok" } satisfies BashInput,
    contextWith(executionPort),
  )) as BashOutput;

  const content = bashToolEntry.formatModelContent?.(output);
  expect(content).toBe("ok");
  expect(JSON.stringify(output)).not.toContain("resolvedCwd");
  expect(JSON.stringify(content)).not.toContain("secret-cwd");
});
```

- [ ] **Step 3: Bash contract metadata does not change the concurrency semantics**

Confirm in `tool-contracts.test.ts`:

```ts
expect(bashToolEntry.metadata.concurrentSafe).toBe(false);
```

This assertion prevents cwd persistence from opening up Bash concurrency semantics in passing when it ships, which would create cwd update ordering risk.

- [ ] **Step 4: Run the side-effect regression tests**

Run:

```bash
pnpm --filter @spark/core test -- tests/tool-executor-trace.test.ts tests/bash-handler.test.ts tests/tool-contracts.test.ts
```

Expected: PASS。

## Task 7: Verification and Regression Scope

- [ ] **Step 1: Run focused tests**

Run:

```bash
pnpm --filter @spark/contracts typecheck
pnpm --filter @spark/adapters test -- tests/exec.test.ts
pnpm --filter @spark/core test -- tests/bash-handler.test.ts
pnpm --filter @spark/core test -- tests/runtime-tool-loop.test.ts
pnpm --filter @spark/core test -- tests/tool-executor-trace.test.ts tests/tool-contracts.test.ts
```

Expected: all PASS。

- [ ] **Step 2: Run touched package typecheck/lint**

Run:

```bash
pnpm --filter @spark/adapters typecheck
pnpm --filter @spark/core typecheck
pnpm --filter @spark/adapters lint
pnpm --filter @spark/core lint
```

Expected: all PASS。

- [ ] **Step 3: Optional real smoke**

In an environment where the spark CLI can run, execute a minimal real trace:

```bash
spark --prompt "Use Bash to run: mkdir -p /tmp/zcode-cwd-smoke/child && cd /tmp/zcode-cwd-smoke/child. Then use Bash to run: pwd."
```

Expected: the stdout of the second Bash result is `/tmp/zcode-cwd-smoke/child`.

## Shell / cwd Dependency Impact Review

| Dependent | Current dependency | Impact assessment for this change |
| --- | --- | --- |
| Bash foreground | The Bash handler sets `shellProfile: "posix-bash"` and `captureCwdAfterSuccess: true`, and after success consumes `ExecutionResult.resolvedCwd`. | Affected and as expected: cwd persistence inside the project in main scope; a cwd outside the project is reset to `workspaceRoot` and the reset stderr is appended. |
| Bash background | The Bash handler goes through `executionPort.start`, and the request does not set cwd capture; the adapter `start()` also removes the capture field. | Does not update cwd, does not append a reset; the background stdout/stderr path behavior stays as it was. |
| subagent Bash | `AgentRuntime` maps `taskType: "subagent_child"` to `runtimeScope: "subagent"`. | Does not consume `resolvedCwd`, does not reset, does not append provider-visible cwd text, and a subagent does not change the cwd. |
| failed / timeout / cancelled / spawn_error Bash | The adapter returns `resolvedCwd` only when `status === "completed" && exitCode === 0`; the policy also accepts only that status. | Does not update cwd, does not append a reset, so a failed command does not pollute the session cwd. |
| configured hooks / plugin command hooks | Hooks call `ExecutionPort.run({ command: { mode: "shell" } })` directly, and do not set `shellProfile` or `captureCwdAfterSuccess`. | Does not capture cwd and does not update the runtime cwd; only continues to use the current runtime cwd as the hook execution directory. |
| generic `ExecutionPort` shell request | The contract default `captureCwdAfterSuccess` is false, and `cwd-capture` takes effect only with an explicit true and `mode: "shell"`. | Default behavior unchanged; non-Bash callers do not persist cwd automatically just because of shell mode. |
| Tools such as Read/Edit/Write/Glob/Grep/Agent/Workflow | Do path resolution or permission boundaries through `context.workingDirectory` and the stable `context.workspaceRoot`. | Only see the execution cwd after a successful Bash update; workspace root / project identity does not drift with the cwd. |
| MCP / memory / hooks context / history persistence | Read the runtime's current `workingDirectory`; message `path.root` uses the stable `workspaceRoot`. | message `path.cwd` can reflect the Bash cwd; `path.root`, project id and session discovery do not change. |
| symlink workspace | The context root may be a symlink passed in by the user, and cwd capture uses `pwd -P` / realpath to get the physical path. | The policy uniformly compares the logical path and the realpath-equivalent boundary, to avoid misjudging a physical child inside the project as outside the project. |
| Windows shell | Foreground cwd capture uses a cmd-compatible wrapper; the cwd policy uses the current Node platform on the production path and does not pass platform through to `ToolExecutionContext` / executor; Windows path normalization is covered by the shared tool path normalizer for drive-letter, extended drive prefix and the Git Bash `/c/...` alias. | The default cmd/ComSpec path stays usable; the POSIX wrapper is not applied to a Windows shell; Windows path normalization is no longer maintained separately by Bash and does not infer the platform from the path string; helper unit tests can pass `win32` explicitly to cover the Windows branch. |

## Risk List

| Risk | Control |
| --- | --- |
| A failed command also changes cwd | The wrapper writes the cwd file only on exit code 0. |
| provider-visible output changes | `resolvedCwd` is consumed only by the internal context setter and does not enter `BashOutput`; the reset stderr is appended only when main foreground success leaves the project boundary. |
| A background command changes the session cwd | The background request does not set `captureCwdAfterSuccess`, and the handler does not consume cwd. |
| hooks/plugins affected | Capture is turned on only by the Bash handler; the default behavior of generic `mode: "shell"` is unchanged. |
| Other tools misuse the setter | The executor does not call the setter automatically; only the Bash handler consumes `resolvedCwd`. |
| provider-visible content leaks cwd | `resolvedCwd` does not enter `BashOutput`; add formatter/serializer regression tests. |
| Concurrent Bash update order is uncertain | Keep Bash `concurrentSafe: false`; this plan does not change scheduling semantics. |
| cwd file leak | The adapter deletes it in `finally` after reading; it is also deleted when reading fails. |
| A subagent pollutes the main runtime cwd | The setter only updates the current runtime instance. |
| Windows behavior drift | The default `cmd.exe` / `ComSpec` shell already captures cwd with a cmd-compatible wrapper; PowerShell / Git Bash shell providers remain a separate later scope. |

## Completion Criteria

- After a Bash foreground `cd` succeeds, later tool calls in the same runtime use the new cwd.
- Bash failed / timeout / cancelled / background do not update cwd.
- When a main foreground Bash succeeds in leaving the workspace boundary, the provider-visible Bash result appends `Shell cwd was reset to <root>`; other cwd scenarios add no text.
- hooks/configured shell commands are unaffected.
- The default behavior of non-Bash tools and generic `mode: "shell"` requests is unchanged.
- Bash `concurrentSafe` stays `false`.
- Focused tests and touched package typecheck/lint all pass.
