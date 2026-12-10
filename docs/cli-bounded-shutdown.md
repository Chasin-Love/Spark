# Spark CLI bounded shutdown spec

> Status: accepted, 2026-07-22.

The protocol-type CLI's lifecycle is defined by the [Agent Server spec](../apps/spark-cli/docs/design/v2/zcode-protocol-agent-server.md#协议进程生命周期):
its deadline starts at the first EOF/signal/fatal error and covers in-progress startup and in-flight requests; it does not wait for `run()`
to return before starting the watchdog. The existing rules for one-shot commands and the plugin-host below are unchanged.

## Feature/change summary

| Field        | Decision                                                                                                                                    |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| Change       | Fix one-shot CLIs being kept alive forever by inherited pipes, dangling Browser closes, or other adapter handles after the model finishes                                         |
| User-visible entry | `zcode --prompt`, `--target`, and TUI exit; Desktop/remote hosts reuse the same session-cleanup invariants                                           |
| State owner   | The execution adapter owns the command process group and stdio; the managed CDP adapter owns Chromium; the session facade orchestrates teardown; the CLI entry owns only the final exit boundary |
| Success criterion     | Normal cleanup first; when any external close never settles, the Spark CLI still ends within a fixed ceiling, never waiting for orphan processes to die naturally                                       |
| Out of scope | Pure-Node cross-platform guarantees to kill any third-party process that has `setsid`/daemonized and left its original process group; changing desktop continuous / mobile replayable semantics          |

## Clarification log

| Question                                 | User input / field evidence                                                                               | Fixed boundary                                                                                         |
| ------------------------------------ | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Is fixing inherited pipes enough               | Still reproduced after packaging `fix(cli): clean up inherited subprocess pipes` alone                                 | Shutdown must cover execution, browser, MCP, and the CLI entry; the pipe fix is not a global teardown                 |
| Should `process.exit()` be the main fix directly | teardown logs can complete, but the Node event loop may still be kept alive by unknown handles                                  | Bounded cleanup of all known resources first; forced exit by the watchdog only when `run()` has returned and the event loop is still alive            |
| Does `run()` returning always mean the process should exit     | `__zcode-plugin-host`'s `main()` returns after the MCP `server.connect()` completes, but the stdio service should keep running | the watchdog belongs only to one-shot CLIs; the plugin-host lifecycle is held by MCP stdio/the parent process and does not enter the one-shot exit policy     |
| Must arbitrary daemons be killed                | after a POSIX new session / Windows reparent, the parent PID or original PGID no longer suffices for addressing                             | best-effort kill of same-group descendants; on lost ownership, destroy the local pipe and guarantee CLI exit; OS-level absolute containment is a separate capability |

## Boundary decisions

| Boundary                     | Decision                                                                                                                       | Forbidden behavior                                                                               |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| root shell `exit`        | only means the direct child exited, not that execution's pipes/descendants finished                                                                    | must not remove a background execution from active ownership before its pipe EOFs                 |
| foreground pipe drain    | wait at most a bounded drain; then clean the process group and destroy the local read stream                                                                           | must not block the prompt with an unbounded `await closePromise`                                          |
| background session close | keep sending TERM/KILL to the original process group even if the group leader already exited; finally destroy the pipe                                                            | must not skip cancel because `exited === true`                                                   |
| runtime admission        | the first beat of teardown closes background notification/model-wake admission                                                           | an execution-cancel terminal event must not start a new model round during shutdown                       |
| resource teardown        | Browser session, Execution, MCP, and the Node REPL broker each fail-soft with a deadline; one failure must not skip the others                          | must not serially `await` one never-settling close and stall forever                                   |
| managed Chromium         | context, browser, and late launch all use bounded close; the CLI adapter still handles best-effort reclamation                                        | a dangling `context.close()` or `browser.close()` must not block execution cleanup               |
| CLI entry                | after a one-shot command's `run()` returns, set an unref watchdog; it does not fire when the event loop drains naturally, otherwise force-exit keeping the existing exit code                   | must not `process.exit()` early while the model response/stdio output is unfinished                               |
| plugin-host entry        | after `__zcode-plugin-host` successfully starts the MCP server, stdio/the parent process decides its survival and shutdown; no one-shot CLI watchdog registered; init failure still force-exits bounded | a valid MCP-server stdio handle must not be treated as a leak, and a failed plugin's leftover handles must not keep it alive forever |

## Domain scope and high-risk cross-products

The main domains are architecture/process boundary, background Bash lifecycle, managed Browser lifecycle, and CLI release.

| Cross-product                                           | Risk                                                                      | Handling                                                               |
| ------------------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| background Bash x root exited x inherited stdout/stderr | the `close` event depends on the grandchild's EOF, keeping the CLI alive forever                                  | accepted: keep ownership, kill the group, destroy the stream                             |
| detached descendant x lost PGID                         | the third-party service stays alive and the original pipe never EOFs                                          | accepted: local release + CLI watchdog; process reclamation is only best-effort      |
| BrowserContext close x WS/SSE pages                      | Playwright close may never resolve                                         | accepted: per-operation deadline, continue execution/MCP cleanup       |
| normal prompt x unknown active handle                   | all known teardown finished but the event loop is not empty                                | accepted: entry watchdog                                            |
| plugin-host x MCP stdio active handle                   | the stdio handle after `server.connect()` returns is the service's survival condition, not a one-shot-command leak | accepted: skip the CLI exit watchdog; exits naturally after the parent closes stdin        |
| desktop/mobile/remote delivery x cleanup                | wrongly spreading host cleanup into conversation replay rules                         | pruned: no changes to protocol, snapshot, queue, clientMode, or deliveryKind |

## State sequence

```text
model terminal
  -> runtime.beginShutdown()          # seal off new notification/model wakes
  -> [browser session | execution | MCP | REPL broker] bounded cleanup
       | timeout/error on one stage
       +---------------------------------> other stages still run
  -> session store close
  -> CLI-owned browser runtime bounded close
  -> run() returns exitCode
  -> process role
       | one-shot CLI  -> unref exit watchdog
       |                  | event loop empty -> natural exit
       |                  + handles remain   -> process.exit(existing exitCode)
       + plugin-host   -> MCP stdio owns lifetime -> parent closes stdin / signal exits
```

## Candidate combinations and pruning

| Case       | Setup / action                                                     | Assertions                                                              | Classification / evidence                                         |
| ---------- | ------------------------------------------------------------------ | ----------------------------------------------------------------------- | --------------------------------------------------- |
| CLI-SD-001 | foreground wrapper exits, grandchild inherits the pipe                           | grandchild group cleaned after a bounded drain; stream destroyed; result settled                        | accepted; real-process integration                              |
| CLI-SD-002 | background wrapper exits, grandchild inherits the pipe, then session close       | task still running before close; cancelled/killed after close, CLI not kept alive by the pipe | accepted; real-process integration                              |
| CLI-SD-003 | grandchild starts its own session/process group and keeps the pipe                             | local pipe eventually destroyed, close bounded; no claim of surely killing escaped processes              | accepted; real-process integration + finally-cleanup fixture       |
| CLI-SD-004 | BrowserContext `close()` never settles                               | Browser close still attempted; Execution/MCP cleanup still runs                    | accepted; adapter/session focused test              |
| CLI-SD-005 | `browser.close()` or app `close()` never settles                     | prompt/TUI cleanup returns; entry watchdog force-exits with the original exit code            | accepted; CLI focused test                          |
| CLI-SD-006 | all closes normal, event loop drains naturally                               | watchdog is unref, never artificially delaying a normal exit                                   | accepted; CLI focused test                          |
| CLI-SD-007 | Windows process tree                                               | `taskkill /T /F` best-effort, same pipe fallback and watchdog            | accepted pairwise; macOS currently cannot verify taskkill on real hardware |
| CLI-SD-008 | mobile replayable / remote identity full permutation                         | cleanup neither reads nor changes delivery/workspace state                            | pruned; host-side invariant                         |
| CLI-SD-009 | plugin-host `main()` returns after MCP connect, parent keeps stdin open | host still alive past the one-shot watchdog deadline; exits normally after the parent closes stdin  | accepted; real CLI child-process integration + SEA smoke           |
| CLI-SD-010 | plugin-host init throws after occupying stdin                                | failure exit code kept, bounded forced exit by the watchdog                              | accepted; real CLI child-process integration                       |

## Coverage matrix / E2E handoff

- conversation background catalog: `BG40`, focused adapter/runtime coverage, no new GUI E2E.
- Browser Use matrix: `BCP-212` / `HCDP-013`, covering dangling close and the following cleanup.
- The CLI layer centers on real child-process integration and Node focused tests; plugin-host must cover "staying alive with stdin held past the watchdog deadline, exiting after stdin closes"; GUI E2E cannot be stronger evidence than process PID/pipe handles.
- Linux/Windows await CI for the corresponding process-tree real machines; macOS locally verifies the POSIX PGID, detached escape, and final bounded exit.
