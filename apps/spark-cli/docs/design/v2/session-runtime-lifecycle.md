# Session runtime lifecycle

This spec unifies the management of the runtime instance of a single session inside the app-server. The persistent session, messages, execution state, goal, CommandInbox and subscription projection continue to be managed by their own owners. Releasing an instance does not delete the session; it cancels the execution owned by the instance, but does not replace the "stop generation" interface and its product semantics.

## State and sole writer

The CLI's SessionLifecycleController is the sole writer of each session's lifecycle. The Host/UI can only query and initiate operations, do not persist the lifecycle, and do not guess ready from a timeout or the existence of a registry. The state is kept inside the current Agent process.

| State    | Meaning                                                        |
| -------- | -------------------------------------------------------------- |
| unloaded | No runtime instance, and no leftover resources that block a safe start |
| starting | An instance is being created or resumed; cannot accept execution |
| ready    | The instance is usable; does not mean execution is idle, and does not guarantee the history projection of a client is complete |
| stopping | Admission is closed, and the instance is being released        |
| faulted  | Release failed or a safe release cannot be confirmed, the current instance stops serving; creating a replacement instance is forbidden |

```mermaid
stateDiagram-v2
  unloaded --> starting: ensureReady
  starting --> ready: initialization succeeded
  starting --> stopping: initialization failed, clean up the partial instance
  ready --> stopping: stop / restart
  stopping --> unloaded: release succeeded
  stopping --> faulted: release cannot be confirmed
```

restart holds the ownership of the same operation, spanning stopping -> unloaded -> starting -> ready; the intermediate unloaded cannot be preempted by another call.

## Query and mutation interface

```ts
interface SessionLifecycle {
  getState(sessionId: string): Promise<SessionLifecycleSnapshot>;
  ensureReady(sessionId: string): Promise<void>;
  stop(sessionId: string): Promise<void>;
  restart(sessionId: string): Promise<void>;
}
```

The snapshot contains sessionId, state, generation, revision and lastError (operation, code, message). The error reason does not expand the state enum. Queries have no side effects such as activation, reclaim or error clearing; a nonexistent or soft-deleted session returns an error. Being unable to connect to the Agent is a transport error, and must not be interpreted as unloaded. A successful return means the target state has been reached, and a received close request does not equal a successful release.

The protocol methods are `session/lifecycle/getState`, `session/lifecycle/ensureReady`, `session/lifecycle/stop` and
`session/lifecycle/restart`. The parameters share the strict schema `{ sessionId }`; a query returns a snapshot, and a successful mutation returns
`{ completed: true }`. The client calls through `ForgeProtocolClient.sessionLifecycle` of a connected workspace,
Queries are handled as observations, and do not take part in business idle renewal or the watchdog. The four requests do not enter the ordinary serial queue of the transport layer,
mutual exclusion within the same session is decided by the lifecycle owner, and different sessions do not block each other because of a long request.
A single-session mutation timeout only returns a request timeout, and does not trigger the client's workspace watchdog; a timeout also does not cancel the backend
operation or indicate that it has been released, and the caller can keep querying. A mutation still counts as a business in-flight request, and must not be disguised as a read-only observation.

ensureReady only restores an existing session, succeeds directly when ready, and shares the result while starting. Product create/fork use an internal initialization entry, and still follow their own existence and persistence rules; no synonymous start interface is added. stop releases the instance and keeps the history; when unloaded it succeeds idempotently. The previous error is cleared only when a new operation starts.

## Concurrency and admission

| In-flight operation | New request           | Behavior                                       |
| ----------- | --------------------- | ---------------------------------------------- |
| ensureReady | ensureReady           | Shared result                                  |
| stop        | stop                  | Shared result                                  |
| restart     | restart / ensureReady | Shared restart result                          |
| stop        | ensureReady           | Wait for stop to succeed then start; failure propagates |
| ensureReady | stop                  | conflict, does not implicitly cancel initialization |
| ensureReady | restart               | Merge the restart request, wait for initialization to wrap up safely, then release and restart |
| restart     | stop                  | conflict                                       |
| stop        | restart               | conflict                                       |

Each session is coordinated independently. The state and the in-flight operation are registered before the first await. The old instance's events must be unsubscribed at release; async cleanup must not delete a later instance. ensureReady provides no long-term keep-alive guarantee; protocol operations keep holding the existing operation lease, and the automatic reclaim policy keeps respecting the work, subscription, interaction and queue pins.

A cold open uses the same lifecycle initialization entry, and registration must come before the async persistent reads prior to startup. The Gateway provides the history data and projection, and does not build a separate instance activation completion callback; an explicit ensureReady can reuse the existing history opening, but the lifecycle owner must activate the instance directly. The history projection observes the instance result, and the owner does not wait for its own observer. While waiting for an existing initialization, restart already retains the operation eligibility, and stop must not preempt it in the Promise callback window of the old initialization completing.

An active stop/restart does not inherit the busy/subscriber limits of automatic reclaim. It closes execution admission, pauses the active goal, cancels the current execution and releases the resources it owns; it waits for the old execution and the old hydration to really finish and then cleans the publisher and CommandInbox. Unexecuted input is discarded under the cold resume rules, and not replayed automatically. The resident pool keeps its original TTL/LRU protection.

Lifecycle changes are published through the independent `session/lifecycle/changed` notification, and the version increases monotonically only within the current CLI process. After listening, the App queries to reconcile; at stopping it invalidates the subscription of the current session, and at starting it goes through the history-first subscription again. The instance being ready and the new projection having been applied are two completion conditions. For the detailed interaction, queue boundaries and acceptance see the [single-task restart spec](../../../../../docs/session-task-restart.md). The existing conditional close, soft delete and process exit still reuse the resource release through the internal entry.

## Errors and recovery

Startup failure with partial instance cleanup succeeding: return to unloaded, keep the startup error, and allow ensureReady again. Pre-check failure: do not start releasing, do not unsubscribe, and do not change state. Critical resource release failure or timeout: enter faulted and save the error; a timeout does not mean released. Independent resources are still all attempted to be cleaned, and one failure must not skip the remaining resources.

Retry is applied only to idempotent resource release: when the resource cleanup at the normal end of execution fails, the specific resource is kept, and release is attempted again when the final owner closes; execution and terminal-state writes are not replayed. Failures of non-critical resources such as diagnostics/telemetry are only logged as warnings. Under faulted, ensureReady, stop and restart return recoveryRequired, no longer repeat the cached close Promise, and do not create a new instance. The final exit is the already existing user-explicit rebuild of the workspace Agent process, which affects the whole workspace; the single-session interface does not automatically escalate into a process restart.

## Migration of existing paths

```mermaid
flowchart LR
  create[create / fork / resume] --> owner[SessionLifecycleController]
  pool[Resident pool: TTL / LRU / lease] --> owner
  api[State query / ensureReady / stop / restart] --> owner
  close[Conditional close / delete / process exit] --> owner
  owner --> runtime[Original app initialization and resource release]
  runtime --> projection[V4 projection and runtimeInitialization]
```

The resident pool keeps its policy and lease, and a lifecycle error must not be turned into a safe-to-start state by the pool's log handling. runtimeInitialization is kept as a compatible representation of the history projection and initialization progress; it is not a second writer of the backend lifecycle. The process-level resource owner keeps collecting workspace apps not yet registered or temporary, and is responsible for the final resource boundary of the overall close.

The existing ready instances go through the same lifecycle release entry at process exit; the initialization not yet complete is closed for admission and cleaned by the process resource owner,
and before initialization completes the process is checked again for whether it is still serving, to prevent publishing ready after exit. The cold resume coordinator
no longer separately holds a runtime activation flight; the READY/hydration flight of the gateway only manages the projection watermark.

## Acceptance

- A query does not activate; missing/deleted does not return unloaded; ready is separated from running idle.
- A concurrent start creates only one instance; a start during closing waits for the real close to complete; restart has no intermediate preemption.
- Multiple sessions do not block each other; a conflicting operation has no side effects.
- After startup failure cleanup it can be retried; cleanup failure enters faulted; a late completion cannot lift faulted.
- Automatic reclaim, conditional close, resume, create/fork and deletion still keep the persistent history and sessions-index semantics.
- Critical resource errors and timeouts are observable; all independent resources are still closed.
- The original cold resume, desktop continuous, phone replayable and work/queue/subscription protection cases continue to pass.

## Protocol constraints for shared connections

The Host/CLI negotiate sessionWorkspaceRouting through runtime/capabilities. After negotiation the initialization preference and the subagent config reverse request carry the actual workspace; an old Host does not receive the added field. The shared CLI must support this capability, or it explicitly refuses to execute. V4 command, subscription and command query concurrency is managed by the session owner, and is no longer blocked by a long request of another session; the order and ACK contract of the single-session CommandInbox are unchanged.

## Overall close of owned work (2026-10-28)

The close scope of an active stop/restart includes the current execution, all foreground/background subagents (including those moved to the background and rerun by SendMessage),
their owned descendants, background Bash, old script Workflows, the engine and actors of the new dynamic workflow, and runtime auxiliary async work.
Background only detaches from the current turn, and not from the owning session; the historical parentSessionId is not used to traverse and close independent forks or other tasks.

A successful return of `App.close()` must mean that the owned execution, the necessary persistence and the resource cleanup are complete. A cancel signal, a task terminal state and
a workflow run settlement cannot alone serve as the basis for close completion. No lifecycle state, global task manager or persisted copy is added.
Each existing owner holds its own cancel and completion handles; startup must be registered before the first await, and close synchronously forbids new starts/resumes.

```mermaid
flowchart TD
  admission[Forbid new work and automatic wake-ups] --> cancel[Send cancel to all owned work]
  cancel --> drain[Wait for execution and subtask cleanup to complete]
  drain --> resources[Finish writes and release this task's resources]
  resources --> unloaded[Confirm unloaded]
  unloaded --> restore[restart restores along the existing history-first path]
```

Cancel is broadcast first and then waited on; shared executors, MCP and storage must be kept until the borrowers wrap up. Executor cancellation must not
become unreachable forever because of waiting for one borrower. The close of each owner is idempotent; normal execution failure and cleanup failure are handled separately, and cleanup failure or being unable to confirm completion
blocks a new instance along the existing faulted contract. A resource's own timeout means release is unconfirmed; a caller's wait timeout does not change the lifecycle. During close, automatic continuation, notification wake-up,
new permission waits or new subtasks are not accepted. Messages, the workflow journal and existing file results are kept, and old input is not replayed or stopped work resumed.

An ordinary subagent must wait for the underlying child execution and the async terminal-state write; it must not wait only for the early return of the abort guard.
The dynamic workflow keeps the existing synchronous dispose and amend silent query semantics, and additionally provides an awaitable resource close result, covering runs that are already
terminal but still wrapping up. The old script Workflow uniformly manages the tool entry and direct run/resume, and waits both for the script to exit and for
the child activities already dispatched; a script process exit is not mistaken for the agent having ended.

After close, the subtask view restores the real terminal state through the existing history/snapshot; desktop continuous and phone replayable share the backend facts.
Stop generation and cancelling a single background task keep their original scope. There is no database schema change, and no data migration is added.

## Close contract wrap-up (review revision)

Execution results, in-flight work and unreleased resources are managed by their original owners respectively. A historical execution failure cannot become a permanent close error;
a successful close means admission is closed, the owned execution and persistence have wrapped up, and the resources or borrowing rights are released, and not that all work succeeded.
No global manager, lifecycle state or persisted field is added.

- The Runtime publishes a shutdown signal uniformly, and auxiliary work such as titles (including goal titles) and MCP responds to cancellation; writes already started must wrap up.
  The residency ledger is still the sole fact of in-flight work; cancellation is the responsibility of the owner of the work, and the early return of an abort guard is not treated as drain.
- A child is registered immediately after creation, and a resume/persistence failure also enters wrap-up. The result of normal execution is not overwritten by a cleanup exception; after normal end
  the existing background work is allowed to end naturally, then the runtime is released and removed from the owner. An active close stops this background work immediately.
  When a resource release fails the child handle is kept, and the owner retries the idempotent release at final close; no irremovable historical cleanup error array is saved.
- The MCP pool entry owns the signal of the physical connection; the session lease owns only its own waits and calls. Cancelling one waiter does not cancel the shared connection of other
  sessions; lease close forbids new admission and ends its waits, and a late result cannot revive the lease. The last session-isolated
  lease close waits for the actual resource close; the workspace shared connection is still managed by the connection pool.
- The App keeps one actual close chain, all owners first receive the close request, then wait for real completion, and afterward release dependencies and the store.
  The caller's bounded wait is separated from the actual close chain; a request wait timeout does not change stopping, does not skip drain, and does not close the store early.
  Actual success ends normally; only a resource's own close failure enters faulted. Work that permanently does not respond to stop is handled along the explicit process recovery exit.

```mermaid
sequenceDiagram
  participant L as Lifecycle
  participant A as App
  participant O as Runtime / Workflow owners
  participant R as Resources and storage
  L->>A: close
  A->>O: Close admission and request stop (in parallel)
  O-->>A: Owned execution and writes really end
  A->>R: Release resources and borrowing rights, close the store last
  R-->>A: Release complete
  A-->>L: Actually complete; a caller wait timeout does not terminate this Promise
```

Acceptance covers title cancellation, MCP two-lease isolation/late connections, cleanup retry of a successful subagent, reclaim of natural background end,
reclaim of initialization failure, the three kinds of child owner, store keep-alive and actual completion during a slow close, and the original desktop/phone restart contract.

### Browser control resource release (2026-10-29)

BrowserControl closeSession releases the control relationship, and the main session does not destroy the web page by default. Stopping admission is separated from cleanup eligibility:
a normal request registers a validated workspace/tab owner/browser generation route; close, end of turn and cancel reuse that route,
and do not depend on the session record already detached after stopping. After all targets have settled, failures are checked, successful items are deleted by object identity,
and failed items and child session bindings are kept for the owner to wrap up; new business still does requireSession, and the lifecycle state and concurrency contract are unchanged.

### Browser control scope release confirmation

The new backend declares the contract through the descriptor metadata.controlScopes=1. Before the first execute the broker
establishes a scope with a new controlScopeId, explicitly rejects revocable responsibility, and an unknown response must keep the responsibility;
the released/absent of releaseScope is the confirmation of the Main owner, and is not inferred from an ordinary error code or sideEffect.
The backend identity is held by Main per window, and a Host reconnect does not change the generation. Scope close first rejects new commands,
then waits for controlled requests, recording and CDP to wrap up; the closed barrier is kept until the window owner exits, and rejects late requests.
Parent and child owners cache only a close in progress or successful, and a specific release failure allows the final owner to try again;
after the App as a whole enters faulted it is still handled by the original recovery contract, and execution or terminal events are not replayed.
For the complete routing, window/instance isolation, compatibility and verification see Browser control scope in the root `docs/session-task-restart.md`.

## Startup context and close completion revision (2026-10-30)

ensureReady/restart accept an optional workspace; new Host calls must carry a trusted attachment through capability negotiation.
With no context only the old-call compatibility is kept. The initialize of an ordinary cold resume also registers the same workspace, to prevent a conflicting request
from sharing a startup of another ownership. restart first validates ownership within the same operation, then releases, and cannot be split into ensureReady + restart.
The history preparation of the Gateway passes through the same reference; instance ownership is verified jointly by the CLI persistent owner resolution and the Host attachment.

The close Promise expresses only real completion, and a single session no longer uses a six-second wait budget in place of resource facts. The failure of a resource's own RPC and
the forced termination budget at process exit are unchanged. Errors must keep the stage and the original cause; a failure of the necessary goal/queue wrap-up
still blocks the next instance, and dependency-free cleanup is not skipped because of an earlier failure. No new state, background retrier or database migration is needed.

For the complete cross-end and upgrade/downgrade contract see the [task restart spec](../../../../../docs/session-task-restart.md#startup-ownership-and-real-close-completion-2026-10-30).

### Entry ownership and compatibility pre-check completion

The create mode of the internal initialize is used only by creation entries that already occupy a new ID; fork and resume use the default resume mode.
All four entries (create, fork, ordinary resume, V4 cold resume) register the workspace. An already registered flight rejects conflicts;
when compatible with an old context-free flight, the joiner verifies its own workspace after completion, and does not activate again.
An old WSL NULL identity record reuses the original exact recognition rules at pre-check, and reads only the equivalent identity/path;
the activation stage is still persisted and re-read for confirmation by the original atomic repair. A slow close of 30 seconds only records the resources currently unfinished, and keeps the real wait.
