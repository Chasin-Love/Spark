# Windows Agent process tree cleanup state machine

## Background

The desktop Host starts an Agent CLI for each workspace. When a workspace is closed, the runtime restarted, the Computer
Use Helper credentials rotated and the App quits, the Agent root process and the runtime/MCP
descendants it spawned must all be reclaimed. Windows does not use POSIX process groups, and instead closes out the process tree via `taskkill /T` and identity-rechecked
`taskkill /T /F`.

The existing wait paths are as follows; adding a second set of wait semantics is forbidden:

```text
SparkAgentProcessManager
  -> SparkProtocolClient.disposeAndWait
  -> SparkStdioTransport.disposeAndWait
  -> terminateProcessTreeAndWait
  -> waitForProcessTreeTermination
```

The non-waiting `terminateProcessTree` is still used for best-effort dispose; a waiting call must obtain and observe the taskkill flight within the same path
itself.

## Confirmed defects

Runtime logs confirmed three races stacked on each other:

1. After the waiting reclaim started a graceful `taskkill /T` it did not expose its flight, so the waiter could not observe command completion;
2. When `taskkill /F` has succeeded and the OS PID is gone, Node's `ChildProcess.exit` may be delivered 1-10 ms late;
   after the waiter returned success, the transport used the lagging `exitCode` to append the root PID back into the residual result;
3. The process table query shared by multiple workspaces may start earlier than the new Agent spawn. If the new root's cleanup reuses
   this stale table it cannot find itself, then correctly fails closed, but therefore also cannot send taskkill.

All three are cleanup state machine implementation errors, not the app auto-update logic, and not the user still running Spark.

## Safety invariants

1. A PID represents only a number, not ownership; before a force kill the process creation identity must match, or the live root handle of a Host-held managed
   `ChildProcess` must prove ownership. The handle exception applies only to the root, not to descendants.
2. When the identity query fails or times out, unrechecked descendants and `unverifiedRootOnly` must fail closed, and sending to a bare PID
   `/F` is forbidden. A managed root that has not entered `unverifiedRootOnly` and whose handle still confirms it alive is not a bare PID.
3. The pre-exit process tree snapshot remains the only basis for claiming descendants after the root exits.
4. Non-waiting reclaim must not block the Host event loop.
5. Multi-workspace reclaim must run concurrently; restoring synchronous or workspace-by-workspace serial taskkill is forbidden.
6. Only a PID that still belongs to the original process tree after the absolute deadline is a confirmed residual.
7. A confirmed residual must keep being reported to the caller; swallowing real cleanup failures is forbidden.

## State machine

```text
running
  -> snapshot-query
       |-> query-started-after-root -> verified snapshot
       `-> query-started-before-root -> start fresh query
  -> stdin-eof-requested
  -> graceful-taskkill-in-flight
       |-> os-tree-exited -> wait-child-exit-event ----------> success
       `-> force-deadline
            -> verify-current-identities-in-parallel
                 |-> verified root/descendant -> force-taskkill-in-flight
                 |-> managed root handle live -> root-only force-taskkill-in-flight
                 `-> unverified descendant/root-only -> skip-that-pid-and-observe
                                      |
                                      |-> child-exited ------> success
                                      `-> cleanup-deadline --> confirmed-residual
```

`graceful-taskkill-in-flight`, the force flight and the ChildProcess `exit` must be observed concurrently. A taskkill
command returning does not mean Node has delivered the exit event; conversely, the root exiting does not mean all descendants in the snapshot have exited.

## Deadline contract

Waiting Windows reclaim uses two upper bounds and finally takes the earlier:

1. The transport fixes one full-chain absolute deadline from the cleanup start of `disposeAndWait`, covering the process table
   snapshot, stdin EOF, taskkill and exit observation;
2. The waiter still computes this stage's relative deadline from the already fixed ownership state, to avoid waiting in vain when there is no signal target.

```text
transportDeadlineAt = cleanupStartedAt
  + forceBudgetMs
  + windowsTaskkillTimeoutMs
  + boundedExitObservationGraceMs

waiterDeadlineAt = waiterStartedAt
  + remainingForceAfterMs
  + ownedTargetTaskkillBudgetMs
  + boundedExitObservationGraceMs

effectiveDeadlineAt = min(transportDeadlineAt, waiterDeadlineAt)
```

The waiter's taskkill budget is allocated by the already fixed ownership state:

```text
                         +---------------------------+
                         | 至少一个已验证信号目标？  |
                         +-------------+-------------+
                                       |
                 +---------------------+---------------------+
                 | yes                                       | no
                 v                                           v
waiterDeadline = waiterStartedAt                waiterDeadline = waiterStartedAt
  + forceAfterMs                                  + forceAfterMs
  + windowsTaskkillTimeoutMs                      + boundedExitObservationGraceMs
  + boundedExitObservationGraceMs
```

- `forceAfterMs` defaults to 2,000 ms.
- The process layer's default single-taskkill cap is 2,000 ms; Spark transport's waiting path explicitly uses 1,000 ms.
- The graceful taskkill runs concurrently with the force timer from the start of waiting, and does not stack one timeout each for the graceful and force
  commands; the deadline keeps only one terminal taskkill cap after the force margin.
- When the identity query is unavailable and there is no verified identity at all, the target sets of both graceful and force are necessarily empty; in that case
  no taskkill timeout is reserved for a nonexistent command, keeping only the force margin and the exit observation grace.
- As long as any verified target exists, the waiter's relative deadline keeps the full taskkill budget. Temporarily shortening the boundary based on whether a
  Promise has settled at some moment is forbidden; but the transport's full-chain absolute deadline is still a hard cap, and time
  already consumed by a slow snapshot must not be given back.
- `boundedExitObservationGraceMs` is used only to absorb the delivery difference between the taskkill callback and the ChildProcess exit event,
  and must not turn into an unconditional sleep.
- The identity recheck is still covered by the force budget and is not an extra serial period.
- Before force, the root and every descendant in the initial ownership must be rechecked in a targeted, concurrent manner within the same bounded window; only identities whose
  CreationDate still matches may enter the generic `/F` target set. The only exception is a root that has not entered
  `unverifiedRootOnly`, whose original managed `ChildProcess` still has `exitCode/signalCode` both `null`,
  whose handle can send signals and confirms the PID alive: when the targeted recheck has not completed, `/T /F` is allowed for that root,
  but descendants must not be rediscovered or claimed along that PID. A failed identity recheck of a single descendant only skips that PID and must not block the other
  verified targets from closing out.
- Multiple workspaces share the same relative deadline and close out in parallel; total wait time must not grow with the number of workspaces.
- The transport fixes at the cleanup start a deadline of `cleanupStartedAt + 2,000 + 1,000 + 250 = 3,250 ms`
  and passes it to the waiter. Even if the CIM snapshot and EOF have already used up the force window, the waiter can only use the remaining time of
  this deadline, so the full-chain hard cap remains 3,250 ms, below the 3,500 ms service-dispose phase of the desktop Host and the server
  stdio lifecycle.

## Testability boundary

The Windows taskkill runner is a process-layer dependency, and the default implementation still uses async `execFile`. Tests may inject a runner
to control the started, completed, failed and hang timings, but the injection must not bypass the production PID identity check.

Must cover:

- No early residual report while graceful taskkill has not completed;
- Still success when exit comes 1-10 ms after taskkill completes;
- A new root does not reuse a shared process table that started earlier than its own spawn;
- On PID reuse or identity query failure, no `/F` is sent to unrechecked descendants or `unverifiedRootOnly`; the managed live root
  handle exception may only send root `/T /F` and must not bring descendants into the explicit `/F` target set;
- On targeted CIM recheck failure, the managed live root handle still triggers root-only `/F`, while unrechecked descendants are skipped;
- When the graceful flight hangs, force sends `/F` separately to the root and descendants still matching this time, and skips reused descendants;
- Returns the remaining PID when the deadline is reached and the original-identity PID is still alive;
- When the CIM snapshot takes longer than the force window, taskkill/exit observation must not reset the full-chain deadline backwards;
- Multi-workspace taskkill is concurrent;
- Workspace restart, App quit and CUA Helper credential rotation reuse the same state machine.

## Diagnostics

Low-frequency cleanup logs should record taskkill started/completed/failed, identity verification results, force
skip reasons, exit observation, deadline and remaining PID. Logs must not contain prompts, tokens or user
content.

## 2026-08-24 verification record

- `zcodeAgentProcessManager.test.ts` passed 10 consecutive rounds under real-machine permissions: 360/360;
- Process terminator, stdio transport and manager related test set: 55 passed / 11 skipped;
- Deterministic cases cover taskkill flight, exit delay, cumulative deadline, PID reuse, identity query failure and
  shared process table freshness; among them the unverified branch with no signal target does not reserve a taskkill timeout, and the unverified branch with verified
  descendants still keeps the full timeout;
- After 10 consecutive runs no orphaned test Node Agent was found; the temporary directories generated this round could all be deleted after the processes exited;
- `pnpm typecheck` and `pnpm lint` passed, and lint keeps 110 existing warnings unrelated to this change;
- A restricted sandbox without permission to read `Win32_Process` enters unverified fail-closed by safety design, and Windows
  real-machine process tree regression must run in a test environment with CIM read permission.

## 2026-08-25 force descendant reclaim verification record

- Targeted identity recheck/force timing of root and descendant passed 10 consecutive rounds: 160/160;
- Under real Windows permissions, the process terminator, stdio transport and Agent manager cleanup test set:
  59 passed / 11 skipped；
- The descendant PID reuse case confirmed: an identity that does not match does not receive `/F`, the other matching targets can still close out concurrently,
  and an unconfirmed old identity keeps being reported as fail-closed rather than misjudged as success.
