# Agent Shutdown Latency

## Goals and boundaries

A normal shutdown first lets the stdio CLI receive EOF and finish its protocol, SQLite, and session wrap-up within its 1500ms total exit budget; when it does not respond, reclaim the whole managed process group. Protocol invalidation, root-process exit, and full-group reclamation are three distinct facts and cannot substitute for one another.

The shared CLI and workspace attribution rules are in [shared-task-cli](../shared-task-cli.md). This does not change the input or recovery boundaries of session data, the App<->CLI protocol, desktop-continuous, or mobile-replayable.

## Windows: attribution established at creation

Windows 10 / Server 2016 and above use the native `forge-runtime-host.exe`: create an independent, uniquely named Job with `KILL_ON_JOB_CLOSE` enabled; group the CLI at creation through `PROC_THREAD_ATTRIBUTE_JOB_LIST`, with the main thread kept suspended. After the Host finishes protocol and lifecycle listening it issues start, and the native host resumes the main thread and confirms started. If grouping fails, startup is refused, with no fallback to PID/PPID/CIM inference.

```mermaid
sequenceDiagram
  participant H as Host
  participant N as native host
  participant J as Windows Job
  participant C as CLI
  H->>N: start, dedicated control pipe
  N->>J: unique Job, KILL_ON_JOB_CLOSE
  N->>C: attribute grouping at creation, main thread suspended
  N-->>H: ready (real CLI PID)
  H->>H: install protocol and lifecycle listeners
  H->>N: start
  N->>C: resume the main thread
  N-->>H: started
  H->>C: stdin EOF
  H->>N: close (only the first is recorded)
  Note over N,C: normal wrap-up waits at most 1800ms
  C-->>N: root process exited (dedicated handle)
  N->>J: TerminateJobObject if needed
  N->>J: query ActiveProcesses
  J-->>N: 0
  N-->>H: empty, host exits
  H->>H: release old attribution, allow the next generation to start
```

- The CLI's standard input, output, and error pass through as-is; the control pipe never mixes in the business protocol. Only the three stdio handles are inheritable; the Job, control connection, and Host handles are not inheritable.
- The CLI PID is used for resource management, network capture, and lifecycle events; the Node `ChildProcess` PID/exit belong to the native host, and the two are clearly separated.
- Normal wrap-up keeps the full 1800ms, without first subtracting reserve time for queries/forced kills. A repeated close does not extend the grace. Once the root has exited, residual members may be cleaned up immediately.
- The normal path succeeds only when the Job's active members are zero and the host has exited. The native host queries its own Job, never the system process table, never calls PowerShell/CIM/taskkill, and never rediscovers descendants along a reused PID.
- When the Host process handle ends or the control pipe disconnects, the native host terminates the Job immediately; when the host is killed, the last Job handle closes and the kernel terminates the members. Creation attributes avoid leaving an unmanaged suspended CLI between create and a later assign.
- An abnormal host exit may never deliver empty. The Host must first wait for the old host to exit, then start a read-only `--check-empty <jobName>` of the same binary: the original Job not existing or having zero active members is what counts as cleanup complete. A named object is destroyed by the kernel only after the last handle closes and all associated processes exit. On access failure or remaining members, keep the attribution and re-verify on a later active request.
- A timeout is not reclamation evidence. A cleanup wait failure must not break the control connection, must not cache a permanent-failure Promise, and must not allow a new instance to overwrite the old attribution. Concurrent in-flight cleanups share one Promise; a retry must not reallocate this round's deadline. A passive query never starts a cleanup.

## Windows exit diagnostics

Diagnostics only add facts; they do not change exit classification, control frames, the 1800ms grace, or the Job cleanup order.

- The Host records in the existing helper exit and control-pipe error/close callbacks the Host/helper/CLI PIDs, exit code, error code, last legal control event, root/empty, and active-close state. Each spawn uses a workspace-free random run identifier, correlating handshake failures whose PID is not yet known.
- The native helper fixes the first cause at the existing termination decision points, distinguishing control loss, parent-process exit, root exit, suspended-start cancellation, startup timeout, and close-grace exhaustion; it outputs a single exit summary with a fixed marker. Failures record only the fixed stage name and the Win32 error code, never commands, paths, environment, or arbitrary text.
- The native summary reuses the existing stderr line-by-line entry and is written into the production log after strict projection onto finite enum, number, and boolean fields; other stderr still takes the original path, with no new protocol or listeners.
- Pipe EOF and helper exit belong to different event queues, and log order cannot prove failure causation. When the helper is force-killed externally there may be no native summary, and the Host's actual exit record cannot identify the terminator either.

```text
helper/pipe facts → existing stderr and exit callbacks → safe-field logs → existing diagnostic bundle
                                          └→ existing exit and Job cleanup (unchanged)
```

Acceptance confirms, in the existing native/Host scenarios, the diagnostic fields and cleanup behavior for normal root exit, control disconnect, and helper killed; "historical failures are fixed" is not an acceptance conclusion.

## Exit budget and concurrency

Main normal exit and update install share a 7.5s forced Host termination and a 9s total wait ceiling; early completion returns immediately. Cron and the Host start concurrently, and update install keeps its own resource scan and installer handoff.

The Host's local service cleanup and remote registry cleanup start in parallel. Local services first close Agent admission and start CLI reclamation, so the normal EOF grace is not exhausted by cloud-content, terminal, or remote-connection cleanup. Agent single-round cleanup and internal retries share a 3250ms deadline; the service phase waits at most 3500ms. Other services and remote connections remain the responsibility of their original owners.

stderr is kept until the stream closes or a bounded 250ms drain after root exit, and diagnostics are reported under the old runtime identity. A stderr fault alone cannot close a healthy protocol.

## macOS/Linux

Keep using the independent process group established at Host spawn and the discovered-member snapshot. Save the snapshot before EOF, then signal and verify the registered identities. When a PID is reused, signaling the new process is forbidden. If the process has already exited, return immediately; on failure keep the owned process and retry on the next active request.

This round retracts the earlier incremental patch aimed at Windows CIM/taskkill, without extending the general process-tree tools' behavior. Other independent callers still using those tools are outside this round's CLI Job management boundary.

## Build and acceptance

- The native source, CMake, and process acceptance live in `scripts/windows-runtime-host/`; the build entry is `scripts/build-windows-runtime-host.mjs`.
- Desktop dev/packaging, Windows Web Server dev, and Windows Source Server stage all prepare this component. Windows supports MSVC x64/ARM64; cross-building needs the corresponding MinGW toolchain. The artifact check examines the PE architecture, and the dev cache validates source and binary digests. Desktop release follows the existing signing and signature-consistency checks.
- Native acceptance checks normal 1450ms wrap-up, unresponsive tree, root exit with descendants, control disconnect, helper killed, and suspended-start cancellation, holding root and descendant handles to confirm exit. The Host scenarios additionally check retry after failure, shared concurrency, move, and passive query.
- In-container cross-compiling, Wine, Linux Host, and desktop/mobile regressions are recorded separately. Wine does not count as native Windows verification; Windows real machine, real nested Job/MCP/browser, signed installer, and ARM64 runs are deferred per convention.
- No database migration. The new mechanism is established on the new CLI after an upgrade restart, without trying to take over processes left by the old App.

The repeatable acceptance entry for native Windows (run at the repo root):

```powershell
cmake -S scripts/windows-runtime-host -B .tmp/runtime-host -A x64
cmake --build .tmp/runtime-host --config Release --target forge-runtime-host forge-runtime-host-acceptance
pnpm exec esbuild packages/services/src/windows-runtime-host/index.ts --bundle --platform=node --format=cjs --outfile=.tmp/runtime-host/Release/adapter.cjs
.tmp/runtime-host/Release/forge-runtime-host-acceptance.exe .tmp/runtime-host/Release/forge-runtime-host.exe
node scripts/windows-runtime-host/host-acceptance.cjs .tmp/runtime-host/Release
```

On acceptance timeout, keep the logs; a process still running must not be interpreted as passed. Container execution additionally needs the corresponding cross compiler and Wine; Node 20 compatibility execution is only for Wine, and the production App still uses the repo-mandated runtime.
