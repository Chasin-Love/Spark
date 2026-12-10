# @spark/dynamic-workflow-runtime

Sandbox harness (phase 1.4 of the dynamic workflow execution engine). Runs a workflow script in a controlled child process,
and uses NDJSON to bridge the child process's `__host.*` calls to the pure engine core of `@spark/dynamic-workflow`.

Spec: `@spark/dynamic-workflow/docs/execution-engine.md` ("The sandbox" and "The shape of a run:
three boundaries" name this package).

## Dependency boundary

Depends **only** on `@spark/dynamic-workflow` (workspace) and node built-ins. **Never** import `@spark/core` /
`@spark/contracts` / `@spark/bootstrap` / `@spark/adapters` -- this package is the proof of phase 1 that "the whole sandbox↔engine
pipeline runs app-free".

## Usage

```ts
import { runWorkflowScript } from "@spark/dynamic-workflow-runtime";

const settlement = await runWorkflowScript({
  scriptText,                 // or lowered: <async function body>
  caps: { maxConcurrency: 16 },
  askSpecs,                   // a site id ∈ the synthesized schemas record is typed
  validate,                   // validate of @spark/dynamic-workflow (adapted to ValidateFn)
  makeDriver: (sink) => driver, // the driver brings its own journal + emit; sink is the engine's upward report surface
  signal,                     // optional: AbortSignal
  timeoutMs,                  // optional: wall-clock timeout
});
// settlement: { status: "completed", artifact } | { status: "failed", error } | { status: "cancelled" }
```

## Architecture

```
┌─ parent (harness) ──────────────┐  NDJSON  ┌─ child (vm.createContext) ──────┐
│ runWorkflowScript               │  stdio   │ only ES intrinsics + __host       │
│  - lower(scriptText)            │◀────────▶│  createActor returns a local handle synchronously  │
│  - WorkflowEngine(driver,...)   │          │  ask/worldRead → request the parent process       │
│  - bridge __host.* ↔ engine     │          │  args frozen global (crosses the boundary once at spawn)  │
│  - spawn/kill/timeout/abort     │          │  Date.now/Math.random banned at run time  │
└─────────────────────────────────┘          └──────────────────────────────────┘
```

## NDJSON wire protocol

See `src/protocol.ts` (the only source of truth). child→parent: `create-actor` (fire and forget) / `request` (ask,
world-read）/ `event`（log）/ `complete`；parent→child：`response`。

## Build order

Tests and typecheck resolve dependencies through the **already built dist** of `@spark/dynamic-workflow`, so `pretest` /
`pretypecheck` first run `pnpm --filter @spark/dynamic-workflow build`. On a fresh checkout just run `pnpm test`,
and you will not hit a stale dist.

## Failure verdicts and trade-offs

- The verdict of a run belongs to the engine. Terminal failures (script throws / child process crash / timeout / protocol corruption) all call
  `engine.fail(error)` -- which settles `failed`, cancels in-flight asks on the driver side, and records `dwf_run.status =
  "failed"` + `failure_json` in the journal, so the journal and the result the caller sees agree. The abort signal is the only "real cancel",
  which calls `engine.cancel()` (settles `cancelled`, can be resumed). The harness side's first-wins finalize only handles
  child-process cleanup (clear the timer, close stdin, kill the child) and does not invent a settlement.
