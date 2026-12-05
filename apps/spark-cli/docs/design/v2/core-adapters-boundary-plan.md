# Core / Adapters Boundary Refactor Plan

## Document Scope

This document is an implementation-level refactoring plan, aiming to pull the current implementation back to the layering boundaries defined in `architecture.md`:

- `core` depends only on `contracts` and only expresses business intent and state transitions.
- `adapters` depend only on `contracts` and are responsible for external I/O such as the file system, child processes, network, model SDK, storage, logging and config.
- `bootstrap` is the only composition layer, responsible for binding the ports core needs to concrete adapters.

This document is not a final interface RFC. The port names and phase tasks listed here guide the migration; the full schema, error types, cancellation semantics and cross-platform details of each port should still go into the corresponding RFC.

## Current Problems

The current implementation already has core / adapters boundary leaks:

1. `@spark/core` depends on `@spark/adapters`, violating the compile-time dependency direction of v2.
2. `packages/core/src/runtime.ts` directly references `AiSdkModelAdapter`, bringing the provider SDK adapter form into core.
3. `packages/core/src/tool/handlers/read.ts`, `write.ts` and `edit.ts` use `fs/promises` directly.
4. `packages/core/src/tool/handlers/bash.ts` uses `child_process.exec` directly, and does shell string execution.
5. The registration of built-in tools and concrete I/O handlers sit in core, so the ToolRuntime cannot be pure business orchestration.
6. `ToolRegistry.toContracts()` currently only exposes the tool schema to the model, and does not connect the model tool call back to Spark's permission / scheduler / executor lifecycle.
7. Capabilities such as config, logging and model adapter are taking shape in the adapter layer, but core does not yet consume them uniformly through contracts ports.

These problems bring three consequences:

- core cannot be tested independently, and tests are polluted by Node I/O, the provider SDK and platform differences.
- Permission, audit, cancellation, retry, artifact and trace cannot uniformly wrap all external side effects.
- Differences in files and child processes across Windows / macOS / Linux get scattered into business code.

## Goals

After this refactoring the following should hold:

- `packages/core/package.json` no longer depends on `@spark/adapters`.
- `packages/core/src/**` does not directly import `node:fs`, `fs/promises`, `node:child_process`, `child_process`, a provider SDK, an HTTP SDK or an adapter implementation.
- `core` calls models, tool I/O, logging, trace, storage and config through ports in contracts.
- Built-in tools can be split into two layers: the tool contract / lifecycle in core, and the Node I/O implementation in adapters.
- bootstrap creates adapter instances and injects them into AgentRuntime / ToolRuntime.
- Unit tests can use fake ports to cover core's agent loop, tool lifecycle, permission and error paths.

## Non-goals

This plan does not complete the following capabilities in one go:

- Does not fully implement the SQLite event store.
- Does not fully implement the sandbox.
- Does not fully implement MCP / Spark app-server.
- Does not fully implement compact / memory / subagent.
- Does not rewrite all tool behavior; it only cleanly splits the boundary first and keeps a minimal runnable Read / Write / Edit / Bash path.

## Target Dependency Direction

```text
packages/contracts
  ↑
packages/core          packages/adapters
  ↑                         ↑
  └──────── packages/bootstrap ────────┘
                  ↑
          packages/cli / tui / server
```

Allowed:

- `core -> contracts`
- `adapters -> contracts`
- `bootstrap -> contracts + core + adapters`
- `cli/tui/server -> bootstrap`

Forbidden:

- `core -> adapters`
- `core -> fs / child_process / fetch / process.env`
- `adapters -> core`
- `contracts -> core / adapters / bootstrap`

## Contracts to Fill In

### ModelPort

Replaces core's direct dependency on `AiSdkModelAdapter`.

Candidate responsibilities:

- `generateText`
- `streamText`
- provider-neutral request / result / stream event
- model error normalization
- trace / abortSignal propagation

Landing points:

- The port definition goes into `packages/contracts/src/model` or `packages/contracts/src/interfaces/model.port.ts`.
- `AiSdkModelAdapter` implements this port.
- `AgentRuntimeDeps.modelAdapter` changes to `ModelPort`.

### FileSystemPort

Replaces `fs/promises` in the core tool handlers.

Candidate responsibilities:

- read text / binary
- stat / exists
- mkdir
- atomic write
- compare-and-write / stale write check
- path normalization
- read baseline / revision / hash

Landing points:

- The port definition goes into `contracts`.
- The Node implementation goes into `adapters/src/fs`.
- In the first stage the core handlers of Read / Write / Edit only express tool semantics, and execute real I/O through `FileSystemPort`.
- Later, if replaceable tool implementations are to be supported, move the handler registration to bootstrap/adapters; Node `fs` must not be brought back into core.

### ContextSourcePort

Replaces the direct probing of the host process, workspace files and project structure in the context builder and runtime.

Candidate responsibilities:

- Provide a resolved `EnvInfo`, including cwd, platform, shell, Node/OS version.
- Find and read user instructions such as AGENTS.md / CLAUDE.md per configuration.
- Probe the project type, package manager, build files and package scripts.
- Return diagnostics, rather than swallowing I/O errors in core.

Landing points:

- The port definition goes into `contracts`.
- The Node implementation goes into `adapters/src/context`.
- The core `ContextBuilder` only renders `ContextSourceSnapshot` and does not read `process`, `node:fs` or project files directly.
- bootstrap is responsible for providing `workingDirectory`, and core does not fall back to `process.cwd()`.

### ExecutionPort

Replaces `child_process.exec` in core.

Candidate responsibilities:

- Execute commands with an argv array.
- Support cwd, env overlay, timeout, abortSignal.
- Support stdout/stderr streaming events and the final result.
- Normalize exit code, signal, timeout, cancel and spawn error.
- Reserve sandbox policy.

Landing points:

- The port definition goes into `contracts`.
- The Node implementation goes into `adapters/src/exec`.
- The Bash handler moves to adapters, and core only schedules the `ExecutionPort` intent.

### ToolRuntimePort / ToolImplementationPort

Split the tool contract and the tool implementation.

Candidate responsibilities:

- core holds tool metadata, schema, permission, scheduler and event lifecycle.
- The adapter registers the concrete tool implementation.
- An implementation may only cause side effects through adapter I/O ports.
- A tool result first goes through a unified serializer / artifact policy and then is fed back to the model.

Landing points:

- The handler type of `ToolEntry` moves to contracts or becomes a port-based implementation.
- `core` no longer exports Node built-in handlers.
- `bootstrap` assembles the built-in tool implementations.

### Logger / Trace / Config

A prototype exists, but the boundary needs to be tightened:

- core depends only on the `Logger`, `TraceContext` and `ConfigPort` contracts.
- The Node logger, env config and file config exist only in adapters.
- Env reading happens only in CLI/bootstrap/adapters and does not enter core.

## Phased Plan

### Phase 0: Fix Current Health

Goal: give the boundary refactoring a reliable verification base.

Tasks:

- Fix the `Partial<RuntimeConfig>` type errors in `packages/adapters/src/config/*.ts`.
- Make sure `pnpm test` can run all the tests of core / adapters / cli.
- Add a real `lint` script to each package, so `pnpm lint` does not run empty.
- Keep the user's existing changes in the current dirty worktree, and do no unrelated rollback.

Acceptance:

- `pnpm test` passes.
- `pnpm lint` at least runs an actual lint task and must not show 0 tasks.

### Phase 1: Cut Core's Compile-time Dependency on Adapters

Goal: make core a pure business package again.

Tasks:

- Define a minimal `ModelPort` in contracts.
- Change `AgentRuntimeDeps.modelAdapter?: AiSdkModelAdapter` to `modelPort?: ModelPort`.
- `AiSdkModelAdapter` implements `ModelPort`.
- Remove `@spark/adapters` from `packages/core/package.json`.
- Add a dependency guard test: core source is forbidden to import `@spark/adapters`.

Acceptance:

- `pnpm --filter @spark/core typecheck` does not need an adapters build.
- `rg "@spark/adapters" packages/core/src packages/core/package.json` has no results.

### Phase 2: Migrate Built-in Tool I/O to Adapters

Goal: core no longer touches the file system and child processes directly.

Tasks:

- Define a minimal `FileSystemPort` and `ExecutionPort` in contracts.
- Converge the Node I/O of Read / Write / Edit into `FileSystemPort`, with Bash continuing through `ExecutionPort`.
- core keeps tool schema, metadata, permission, scheduler and event lifecycle.
- bootstrap injects the Node `FileSystemPort` / `ExecutionPort` / `ContextSourcePort`.
- Add a dependency guard test: core's file tools, runtime context initialization and context sections are forbidden to import `fs`, `fs/promises`, and forbidden to read `process.cwd()` / `process.env` / `process.platform`.

Acceptance:

- `rg "fs/promises|node:fs|process\\.cwd|process\\.env|process\\.platform" packages/core/src/runtime.ts packages/core/src/context packages/core/src/tool/handlers/{read,write,edit}.ts` has no results.
- The Read / Write / Edit unit tests use a fake `FileSystemPort` to cover the core lifecycle.
- The Node fs/context adapter unit tests cover the happy path of real I/O.

### Phase 3: Bring Model Tool Calls Back to the Spark ToolRuntime

Goal: a model tool call must not bypass permission, scheduling, audit and trace.

Tasks:

- When `ToolRegistry.toContracts()` generates the model-visible tool schema, it does not expose I/O handlers directly.
- After the model adapter receives a tool call, it returns to core in event form, or enters the core `ToolRuntime` through a callback.
- AgentRuntime implements a minimal tool loop:
  1. model request
  2. model tool call event
  3. schedule tools
  4. permission check / pending approval
  5. execute tools through ToolRuntime
  6. serialize tool results
  7. continue model request
- All tool lifecycle events use the same turn trace.

Acceptance:

- A fake model returns a Read tool call, and core can execute a fake Read implementation and feed the tool result back to the next model round.
- A high-risk Bash produces a pending / denied event under the default policy, rather than executing directly.
- When a tool result is over budget a summary and an artifact reference are returned, rather than stuffing the full result back into the model context.

### Phase 4: Converge File Write Correctness

Goal: meet the basic safety requirements for cross-platform and concurrent writes.

Tasks:

- Read records the file baseline: path, mtime or revision, hash, whether the read was truncated.
- Write / Edit re-read and validate the baseline before writing.
- Support atomic write, handling Windows rename semantics.
- Give structured errors for symlinks, case sensitivity differences, permission errors, BOM and line endings.
- Add a per-path in-process lock, but do not treat it as the source of cross-process correctness.

Acceptance:

- An existing file that was never read is not allowed to be overwritten directly, unless the user explicitly allows it.
- When a file is modified externally after being read, Edit / Write return a stale write error.
- Tests on the current macOS platform pass; Windows / Linux risks are clearly recorded in the adapter docs.

### Phase 5: Cross-platform ExecutionPort

Goal: Bash / command execution enters a unified execution boundary.

Tasks:

- The ExecutionPort main path uses `spawn` / `execFile` argv arrays.
- Make shell mode and command mode explicit; shell mode must explicitly declare its risk.
- Support Windows `.cmd` / `.exe` lookup, paths with spaces, env key case and cwd validation.
- Support timeout, cancel, output truncation and streaming stdout/stderr.
- Support a sandbox policy placeholder.

Acceptance:

- Command mode does not depend on a POSIX shell.
- Both timeout and abortSignal can end the process and return a structured result.
- When output exceeds the budget it is truncated and an artifact / preview policy is produced.

### Phase 6: Add Architecture Guard Tests

Goal: prevent the boundary from regressing again.

Tasks:

- Add `tests/architecture-boundary.test.ts` or an in-package test.
- Check that core package dependencies only allow `@spark/contracts`, necessary pure type packages and test dependencies.
- Check that core source is forbidden to import low-level I/O.
- Check that adapters source is forbidden to import `@spark/core`.
- Check that contracts source is forbidden to import core / adapters / bootstrap.

Acceptance:

- Any newly added violating import makes CI fail.

## Recommended Commit Split

1. `docs: add core adapters boundary plan`
2. `fix(adapters): make config adapters typecheck`
3. `test: add architecture boundary guards`
4. `refactor(contracts): add model port`
5. `refactor(core): depend on model port instead of ai sdk adapter`
6. `refactor(contracts): add filesystem and execution ports`
7. `refactor(tools): move node tool implementations to adapters`
8. `feat(core): route model tool calls through tool runtime`
9. `feat(fs): enforce read baseline and stale write checks`
10. `feat(exec): add cross-platform execution adapter`

## Risks and Notes

- The current workspace has uncommitted changes, so the migration must be split by file domain, to avoid overwriting others' edits.
- `runtime.ts` is simultaneously taking model, tool, trace and logger changes; it is suggested to extract the ports first and then refactor the agent loop.
- The config adapter is still evolving; first make the types and tests green, then connect it to bootstrap.
- Do not copy adapter types into core just to cut the dependency quickly; shared types must go into contracts.
- Do not move the Node I/O handler from core to adapters and still have core import it directly; registration must happen in bootstrap.

## Definition of Done

When this plan is complete, the following commands should all pass:

```sh
pnpm lint
pnpm test
pnpm --filter @spark/core typecheck
```

And the following checks should have no results:

```sh
rg "@spark/adapters" packages/core/src packages/core/package.json
rg "fs/promises|node:fs|child_process|node:child_process|process\\.env|fetch\\(" packages/core/src
rg "@spark/core" packages/adapters/src packages/adapters/package.json
```
