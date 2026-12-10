# Background Task POSIX Process Tree Stop

## Status

- Date: 2026-08-14
- Status: accepted
- Type: bugfix

## Problem

`NodeExecutionAdapter` starts executions on POSIX with `detached: true`. The old stop logic only sent
`SIGTERM` to the process group of `-rootPid`, and `SIGKILL` to the same process group after 750ms.

Bash job control, pipelines, `xargs -P`, or a PTY can move processes still in the root PPID descendant
tree into different PGIDs. When only the root process group is signaled, these descendants do not stop with `TaskStop` or session close.

## Behavior contract

This change only implements POSIX Bash process-tree stop, without changing Windows, the TaskStop protocol, the UI,
background notification, desktop continuous, or web remote replayable behavior.

```text
cancel / close
      |
      +--> read `ps -A -o pid= -o ppid=` once asynchronously (waiting at most 500ms)
      |          |
      |          +--> SIGTERM the root process group; on failure degrade to the root PID
      |          +--> SIGTERM the transitive PPID descendants in this snapshot
      |
      +--> wait a fixed 1500ms
                 |
                 +--> SIGKILL the root process group (best effort)
                 +--> re-read `ps` once, then SIGKILL the transitive descendants still under root at that moment
```

Must satisfy:

1. Every process-tree signal first computes the transitive PPID descendants from an independent `ps` snapshot of at most 500ms.
2. Each round signals the root process group first; when the group signal fails, fall back to the root PID; then send the same signal to the snapshot descendants one by one.
3. The first `SIGTERM` round does not block the stop ACK; the `SIGKILL` escalation runs unconditionally after 1500ms, with no early exit polling.
4. The escalation uses a fresh PPID snapshot, does not remember the first round's descendants, does not read start times, and adds no PID identity check.
5. When `ps` fails to start, errors, or times out, treat the descendant set as empty; the root process group/root PID fallback still proceeds.
6. A single execution and the stop ACK do not explicitly await the escalation Promise; adapter shutdown waits for the registered
   1500ms escalation timer and the escalation round's actual PPID snapshot/signal sends, and references their cleanup handles to stay alive.
   2026-09-08 addition: after Bash direct-write, pipe liveness cannot be relied on, and awaiting a Promise alone cannot be assumed to stop Node from exiting.
7. Windows keeps the existing `taskkill /T /F` path.
8. This contract only applies to Bash executions with `command.shellProfile === "posix-bash"`. Generic shell, argv,
   hook, and custom command expansion keep the existing POSIX process-group stop policy: `SIGTERM` to the root process group immediately,
   and `SIGKILL` after 750ms only if the process group is still alive; PPID descendants must not be enumerated or Bash escalation registered for these executions.
9. The current Bash direct-write contract of 2026-09-08: natural root exit settles the result, without entering foreground pipe drain
   and without proactively cleaning descendants. Bash process-tree stop is only triggered by real termination paths like task cancel, adapter close, abort/timeout,
   and output limit; this shutdown liveness fix does not restore the historical drain behavior.

## Known boundaries

The following boundaries are kept intentionally, with no extra hardening this time:

- Cross-PGID descendants that reparented after the first TERM round and ignore TERM will not appear in the second PPID snapshot and may stay alive.
- There is no PID/start-time identity check between the snapshot and the per-PID signaling.
- No cgroup, systemd scope, Windows Job Object, extra process ownership, or new stop surface is added.

## Verification

- POSIX real-process test: a background Bash creates a cooperative worker in its own PGID via job control;
  after stop, both the launcher and the worker exit, and the result settles as cancelled.
- POSIX real-process test: a generic argv execution creates a worker in its own PGID; cancel only stops the original process group, and the worker
  stays alive and is cleaned up by the test itself, proving the Bash tree-kill policy did not spread to generic ExecutionPort callers.
- Current Bash direct-write regression: natural root exit settles the result, descendants may still write files and the test handles the cleanup; the historical
  foreground Bash pipe drain is no longer required. The pipe drain and stop policy of generic argv/Hook remain.
- Independent Node process regression: after abort, close, background Stop, timeout, and output limit, calling adapter close,
  a same-group worker ignoring TERM must terminate, and the close must complete before Node exits, without relying on test-framework IPC liveness.
- Controlled-clock regression: after the 1500ms timer expires, shutdown must still wait for the async SIGKILL table lookup and signal sending to finish.
- The existing same-group descendant, generic-execution inherited pipe / foreground drain, adapter close, and Windows tree-kill
  tests remain.
- `pnpm typecheck` and `pnpm lint` must pass.
