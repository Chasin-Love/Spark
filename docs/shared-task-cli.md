# Shared CLI for Project-Free Workspaces

## Goal and Assignment Rules

This phase puts local project-free execution workspaces into the same chat CLI. Project workspaces continue to be assigned per workspace; remote, plugin management and MCP state probing stay independent. Long term, the same selection entry can be extended to all sessions. CLI process sharing does not change task cwd, config discovery, project attribution, two-store persistence or the input queue.

The Host is the sole owner of process selection and run ownership. The logical address is still `workspaceIdentity?.trim() || workspacePath`; the process-pool key must not be written into business identity, cwd or the database. All sessions of one workspace reuse the same run ownership; on first assignment, a local workspace with no undeleted project roots/project task association enters the shared pool, everything else keeps an independent process. An existing ownership at the same directory wins; a second CLI must not be enabled at the same time because of a new task or an organization-state change. Task associations kept by soft-deleted projects remain valid; the default task migration has cleared associations, and its leftover roots do not count as project attribution.

An assigned workspace keeps its ownership for that process's lifetime. Moving a project-free task into a project, moving between projects, closing the page, stopping generation and session stop/restart all do not migrate the CLI. A project move only changes project_id, atomically adding the task's original directory as a root when necessary. One project may contain multiple run ownerships. After the original CLI confirms exit, the binding is revoked; the next request reads the current project facts and reassigns, without persisting the initial classification.

```mermaid
flowchart LR
  A[Task or workspace request] --> B{Host already has a run ownership?}
  B -->|yes| C[Reuse the original CLI]
  B -->|no| D[Read the current workspace's project association]
  D -->|local, no project| E[Shared chat CLI]
  D -->|project or remote| F[workspace CLI]
  C --> G[Session executes independently]
  E --> G
  F --> G
```

## Communication and Lifecycle

- One physical CLI has only one protocol client, one request ID allocator and one set of message listeners. Responses keep matching by request ID.
- Session messages route by session registration; workspace messages route by explicit workspace/topic. Reverse requests must also find the actual workspace; with no provable ownership they are rejected, never falling back to the first connected directory.
- List, create, update, delete and pause requests of scheduled and idle tools likewise carry the owning workspace; an empty business parameter, automationId or bound-session field in a list request is no reason to reuse the first directory. New fields are only sent after capability negotiation succeeds.
- First creation, cold recovery and subscription register the session ownership before sending commands, ensuring the first frame and initialization reverse requests are routable. Derived sessions created by the CLI must explicitly carry a workspace or a verifiable parent-chain ownership.
- Shared startup is merged by the same process-start Promise; a logical workspace release cannot cancel another workspace's startup.
- Draft release only tries to close that workspace's deferred session, not the shared CLI. The logical run ownership is kept until process exit; page subscriptions are still released by their original subscription owner. A single-session restart reuses the session lifecycle and is not widened to a process restart.
- Explicit process rebuild and unrecoverable process failure invalidate all of that process's workspace connections, subscriptions and pendings. The failure-recovery confirmation must state that all shared tasks will be affected.
- Old-process exit and old-request completion must not clean up the new generation's bindings. A second instance must not be established when process-tree release fails. The next generation still starts through the existing initialization and history-first recovery chain, without replaying input.
- desktop continuous and mobile replayable keep their existing attachment, owner, sequence and recovery semantics.

### Recovery After Cleanup Failure

`ownedProcesses` is the sole source of truth for old process-tree ownership; `closing` only registers a cleanup in execution, removing the corresponding Promise on both success and failure. When an ordinary start request finds a retired but still managed process, it runs one bounded cleanup again; concurrent requests share that result. Passive queries do not trigger cleanup or startup. A cleanup failure keeps the old ownership and bindings; a second tree must not be started merely on the root process exiting. Only after the whole tree's exit is confirmed is the binding released and the current project ownership re-read; user input is not replayed.

```mermaid
stateDiagram-v2
  running --> cleaning: protocol failure or explicit release
  cleaning --> pending-verification: leftovers or unverifiable
  pending-verification --> cleaning: next active connection acquisition
  cleaning --> unassigned: old tree exit confirmed
  unassigned --> running: start by current project ownership
```

On Windows, a physical CLI instead creates an independent Job Object before startup: the creation attributes directly place the suspended CLI into the Job, and only after the Host takes over is it allowed to execute and published as available. A custody failure aborts startup rather than degrading to PID-based process-tree inference. Each physical CLI corresponds to one Job; the single-session lifecycle does not terminate the Job. The native process host holds a non-inheritable Job control handle and monitors the Host; an unexpected exit of either the Host or the host triggers whole-group termination.

```text
Host admission → native host → placed into Job at creation (suspended) → Host confirms → execution resumes
Shutdown: EOF → 1800ms normal wrap-up → TerminateJobObject → confirm active processes = 0
```

Job custody is the sole ownership evidence for Windows cleanup. Cleanup no longer calls CIM/PowerShell/taskkill, and does not rediscover descendants from exit-observation time. Protocol invalidation, CLI root exit and Job emptying are reported separately; the binding is released only after the Job is confirmed empty and bounded host-exit diagnostics complete. The root PID and the host PID are recorded separately; network sampling and the CLI lifecycle use the real CLI PID. When the host exits abnormally without delivering empty, wait for the old host to exit first, then verify by the unique Job name; release is allowed only when the Job does not exist or has zero active members, and a verification failure keeps the ownership for the next active request to retry.

The native host and the Host use an independent control channel; stdio continues to carry only the original App<->CLI protocol. No CLI business may execute before startup ready; cancellation or channel disconnection closes the Job. The normal-shutdown budget is fixed from request initiation; retries neither extend it nor shorten an already-started normal wrap-up window. Host budget exhaustion only returns incomplete and keeps the ownership; it cannot be read as cleanup success. When the host disappears on the control side, the Job's termination ability closes things out, not depending on later user requests.

macOS/Linux keep the process group and registered-member boundaries. There is no database migration; old instances go away with the App closing, and the new mechanism only takes effect on the next startup. Nesting with third-party existing Jobs, Windows native custody and exit anomalies need real-machine verification; container simulation and Wine runs are not equivalent to a real Windows machine. Process management must not affect desktop continuous / mobile replayable input and subscription recovery rules.

Acceptance additions: after EOF, a 1400-1500ms normal wrap-up is not force-killed early; descendants created at startup remain under Job custody; descendants are still cleaned after root exit; control-channel or Host disappearance triggers reclamation; PID reuse is not an addressing basis; multiple instances exiting in parallel do not start PowerShell; startup cancellation leaves no suspended CLI; custody failure must not execute the CLI; repeated closing does not extend; shared recovery is one generation only, with independent-project and move ownership correct.

## Impact and Implementation Order

The change layer is commit-effect / recovery. ProcessManager, AgentService message wiring, TaskService draft release/process rebuild, Host project-fact injection, CLI initialization reverse requests and global transport queuing must all be checked. Task directories, project-move storage, CommandInbox and the single-session lifecycle keep their original owners.

| User entry               | Existing commit path                        | Checkpoints this time                 |
| ---------------------- | ------------------------------------------- | ------------------------------------- |
| Global new, prewarm, send   | Project.prepareSession → AgentService → CLI | Independent directory, shared process, concurrent startup |
| Open history task, phone view | V4 subscribe → same Host                | First-frame ownership, recovery, continuous/replayable |
| Stop, approve, restart task   | session command/lifecycle               | Affects only the target session       |
| Drag into project           | Project.moveTask                        | cwd and active run ownership unchanged |
| Abandon draft               | releaseWorkspacePreparation             | Does not reclaim the shared process   |
| Failure recovery            | restartWorkspaceProcess                 | All associated workspaces regenerate  |

Implementation: first register cases and runtime regression, then implement unified process selection; then change message routing, release/regeneration and recovery copy; finally do type, lint, architecture, CLI and desktop/phone verification. New modules use controlled contracts. There is no usable codegraph; call relationships rely on exact symbol and text search; the architecture services/session layer is currently legacy, so a gate pass does not prove runtime semantics.

## Acceptance Scenarios

| ID      | Setup and operation                    | Must assert                                        |
| ------- | -------------------------------------- | -------------------------------------------------- |
| STCLI01 | Two independent-directory project-free tasks start concurrently and send | Same PID; directory, replies and state each correct |
| STCLI02 | A works; create and abandon draft B    | A's PID, subscription and execution unchanged      |
| STCLI03 | A and B share a CLI; stop/restart A    | B keeps working; A uses the same PID, new session generation |
| STCLI04 | Move A into a project, keep sending, then fully restart the CLI | PID unchanged while alive; next time assigned by the current workspace association |
| STCLI05 | Shared process exit / explicit recovery | All associated tasks' old subscriptions invalidated; recovery has no duplicate input or late pollution |
| STCLI06 | Project workspace, remote and shared tasks coexist | Project/remote isolation; workspace identity and cwd do not cross |
| STCLI07 | Phone and desktop view two shared tasks | Same runtime; phone reconnect only restores the corresponding subscription |

For verification evidence and uncovered boundaries see the [coverage matrix](testing/conversation-session-e2e-coverage-matrix.md#无项目工作区共享-cli-stcli). Candidate cases stay pending; a passing run does not mean manual promotion. Project→project-free has no existing product entry and is not added; deleting a project still keeps task attribution. Theme and locale do not produce different process rules; only the shared UI involving recovery hints is verified.

## Protocol Constraints of Shared Connections

Host/CLI negotiate sessionWorkspaceRouting through runtime/capabilities. After negotiation, initialization preferences and subagent-config reverse requests carry the actual workspace; old Hosts do not accept the new fields. A shared CLI must support this capability or explicitly refuse execution. V4 command, subscription and command-query concurrency is managed by the session owner, no longer blocked by another session's long request; the single-session CommandInbox order and ACK contract are unchanged.
