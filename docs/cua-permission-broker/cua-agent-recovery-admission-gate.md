# CUA Helper Recovery-Period Agent Spawn Admission Spec (Historical Proposal, Deprecated)

> The `beginRecovery -> recycleUntilStable -> disposeWorkspace` proposal recorded in this document has been
> superseded by the P0/P2 of `2026-09-02-helper-lifecycle-agent-runtime-isolation-spec.md`. The current default assembly no longer
> injects the Helper recovery gate into the Agent process manager; Helper ready/recovery must not block, recycle or restart Agents.
> The flow here is only for incident retrospection and must not be used as the basis for new implementation.

## Background and Problem Statement

On Windows, 3.9.1 showed "cannot chat after upgrade / all historical sessions fail to open". The tickets
`ZCT-2092090611952312320` and `ZCT-2092131182991814656` share the same pattern: during a Helper cold start or recovery,
the Agent was already spawned but got `BROKER_UNAVAILABLE`, and then Helper ready triggered a recycle; UI, warmup and the recovery recycle
requested new Agents at the same time, so after the old client was disposed an in-flight start promise still wrote back into the process pool. The result was the same workspace
repeatedly spawn/`workspace-dispose` in a short window, leaving the conversation protocol client disposed and both the central content area and the input box unusable.

This is not a Windows-only protocol problem. Windows has no POSIX `.pending` rendezvous, so the Helper and Agent startup window
is more exposed there; macOS can still hit the same race when the first Helper ready, credential rotation and workspace dispose coincide. That is why the admission
barrier sits in the shared Host/Agent layer, not in any one platform Helper transport implementation.

## Goals and Non-Goals

Goals:

- Once Helper recovery/credential rotation starts, new Agent child process spawns are forbidden; a start request already resolving command/env must re-check admission before the real `spawn()`.
- Concurrent starts of the same workspace keep merging into one promise; a workspace dispose must not lose an unfinished start promise from the tracking table.
- After the recovery recycle finishes and commits the current generation, admission opens once, and later Agents start from the new Helper credentials.
- Stay fail-closed: on recovery failure, do not admit Agents carrying old broker state; the request returns a retryable error, backed by the existing UI bounded retry.
- desktop uses the `continuous` realtime link and web remote uses the `replayable` recovery link; this spec does not change the message-delivery boundary of either.

Non-goals:

- Do not add a new infinite retry loop in the UI, and do not push task/session state down to relay or Main.
- Do not mask the race by extending the Helper cold-start grace; Helper ready still triggers recycling through the existing watchdog/reconcile.
- Do not change the protocol format of the Windows named pipe or the macOS POSIX rendezvous.

## State and Event Ordering

Each shared CUA Helper in the Host has one admission gate. The gate only protects Agent child process spawn;
it does not block starting or stopping the Helper itself.

```text
                  beginRecovery(epoch)
       +----------------------------------------+
       |                                        v
   +--------+   close gate   +-----------------------+
   | OPEN   | --------------> | RECOVERING(epoch)   |
   +--------+                 +-----------------------+
       ^       commitRecovery / failRecovery |  ^
       |                                      |  |
       +--------------------------------------+  |
       waitForSpawnAdmission()                 |
       - OPEN: resolve                         |
       - RECOVERING: queue                      |
       - stale generation/dispose: reject      |
```

The correct order of recovery and startup is:

```text
Helper unavailable/credentials rotated
        |
        v
gate.beginRecovery()  --->  disposeWorkspace() increments generation
        |                                      |
        |                                      +--> in-flight start cannot spawn
        |                                           and remains tracked until finally cleanup
        v
registry.recycleUntilStable(dispose, guardedCommit)
        |
        +--> all registered workspaces disposed
        +--> revision stable
        +--> guardedCommit() attempts to publish the current generation
        |
gate.commitRecovery() ---> queued starts re-check generation/env, then spawn once
```

## Implementation Contract

### 1. Host admission gate

- `beginRecovery()` returns a monotonically increasing epoch; a repeated begin does not open or reset an existing recovery period.
- `waitForSpawnAdmission()` is an optional hook of the Agent process manager, called before `spawn()`.
- `commitRecovery(epoch)` only takes effect for the current epoch and releases the waiters.
- `failRecovery(epoch, error)` releases the waiters as failed; the next request still goes through the fail-closed check of `resolveSpawnEnv`.
- The gate holds no workspace/session/task data and takes no part in the desktop continuous or web replayable snapshot/queue logic.

### 2. Pending Starts and the Generation Fence

- `startingByWorkspaceKey` is a per-workspace single lane; dispose only bumps generation +1 and keeps the in-flight promise until its finally cleanup.
- The start promise checks, after command/env resolve and before the real `spawn()`, in order: the manager is not disposed, the workspace generation is unchanged, and the admission gate is open.
- Any failed check must not create a child process or write the old promise/client into `processesByWorkspaceKey`.
- A new request after dispose keeps reusing the old promise until it settles, avoiding a second spawn lane; after the old promise settles, the next request creates a new start promise, and finally may clean the map entry only by promise identity.

### 3. Recovery Closure

- `recycleUntilStable` still uses the workspace registry revision as the stability condition; the consumer uses a guarded commit to open the gate and commit the Helper marker at the same time.
- After the gate closes, a new `getClient` waits before command/env resolve, so it no longer creates registry revisions; only an old request already inside resolve may contribute one extra pass, which then commits on the stable revision.
- The registry duplicate-admission semantics remain maintained by the producer; this fix changes neither the Windows named pipe nor the producer package version, avoiding coupling the consumer-side recovery fix with a CUA producer release.
- The producer `commitRecovery` is currently a `void` callback, and the spawn-env Healthy⇒clear may clear the marker before the producer reads it next round. So the gate cannot take "the producer will definitely call back again" as its opening condition, or it would deadlock permanently active; the current gate still closes on the consumer side via the commit/fail path.
- A stale-generation commit may open the gate one short window earlier than the producer final closure. That window never hands out an old socket/token, but may produce extra `BROKER_UNAVAILABLE` Agents; this is a P2 observation item, and this fix introduces no new cross-repo contract for it.
- If recovery throws, the gate fails closed, logs one warning/error, and leaves recovery to the next request and the existing UI bounded retry; no background infinite retry may be started in the Host.

### 4. Cross-Platform and Message Links

- Windows: the named pipe has no `.pending` rendezvous, so the Host admission gate is required to prevent an Agent spawning before Helper ready.
- macOS: the POSIX rendezvous is kept to reduce cold-start races; the gate acts as the shared recovery barrier covering the Helper restart/credential-rotation window.
- desktop `desktop-continuous` does not splice web replayable recovery messages; web `web-remote-replayable` keeps recovering through snapshot/gap.

## Acceptance and Observability

Cover at least these regression scenarios:

1. With the gate closed, concurrent `getClient` keeps only one pending start, and only one Agent spawns after the Helper commit.
2. Running `disposeWorkspace` while command/env resolve is pending: the old start does not spawn after recovery, and a later new request spawns successfully.
3. When the recovery commit fails, waiters receive the error and no Agent with old credentials is spawned.
4. Windows and macOS use the same gate behavior; platform differences stay in the Helper transport/rendezvous layer.
5. The existing desktop continuous and web remote replayable session realtime tests keep passing.

Production logs should correlate these one-time lifecycle events by workspaceKey/epoch: `recovery_begin`, `spawn_admission_wait`,
`recovery_commit`/`recovery_fail`, `spawn_blocked_by_generation`; the commit log also records whether admission was actually released.
Do not judge a stale generation by the spawn count between two admission logs alone; it must be combined with generation or marker evidence.
Per-stream/chunk lines stay at debug, to avoid log volume blow-up.
