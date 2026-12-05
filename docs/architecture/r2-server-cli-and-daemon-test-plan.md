# R2 Server CLI and Daemon Lifecycle Test Plan

This doc is the executable test supplement to `r2-server-cli-and-daemon.md`, covering R2-CLI-01 to R2-CLI-14 and the P0/P1 release chain. The tests keep business state in the Server Core and limit the Supervisor to lifecycle snapshots and the control plane; no Task/Session registry is duplicated in the Supervisor just to count running tasks.

## Test Boundaries

```text
CLI command parsing ── JSONL control contract ──> Supervisor
                                       │
                                       ├─ lock / status / crash budget
                                       └─ child IPC ──> Server Core ── HTTP/WS ingress
                                                               │
                                                               └─ Agent CLI turn lifecycle facts
```

- File tests use a temporary data root, verifying the `install.json` ownership and the atomic temp-file + rename writes of `current.json`, `pending.json` and `status.json`; concurrent writes in the same process use unique temp file names.
- IPC tests also cover JSONL sticky packets, split packets, illegal schema, oversized frames and request timeouts.
- Supervisor tests use a controllable fake Core process, plus a real `fork()` spawn error process test, verifying ready, heartbeat, shutdown-ack, abnormal exit, restart backoff, rollback and crash-loop circuit breaking; concurrent lifecycle write operations can have only one owner, a process with no terminal state after SIGKILL enters `stop-failed` and must not release the lock or start a replacement Core, and messages from an old child/generation must not pollute the current state.
- Core HTTP/WS contract tests verify loopback dynamic ports, `/api/server-info`, Web replayable `/ws`, capability-gated desktop continuous `/ws/host`, and check that `clientMode` does not cross lines.
- Platform tests do not call the real system service manager: they check the stable fields and command parameters of the macOS launchd, Linux systemd user and Windows Task Scheduler descriptors.
- update/uninstall tests only allow deleting the Spark allowlist inside a server root with a valid `install.json` ownership, and explicitly keep unknown files, workspaces, git repos and other user files inside the root; without ownership they must refuse.

## Case Mapping

| Case            | Automated coverage |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| R2-CLI-01       | `cli.test.ts`: no arguments and unknown commands go through the lazy legacy delegate and do not import Core |
| R2-CLI-02/03/04 | `supervisor.test.ts` fake Core ready/dynamic port and real spawn error; `runtimeUpdateIntegration.test.ts` port wrap-up after a real Core parent IPC disconnect; `parentDisconnect.test.ts` handler register/revoke; `lock.test.ts` with multiple child processes competing for a stale lock only one succeeds; `linux-amd64-dev` SSH real-device daemon ready/duplicate start verification done |
| R2-CLI-05       | `cli.test.ts` stop idempotent; `supervisor.test.ts` concurrent stop converges, different lifecycle operations return `operation-in-progress`, an unfinished stop enters `stop-failed`, a Core reclaimed only 3 seconds after SIGKILL under the production budget still stops normally and the stop waiter does not time out early; `daemonRegistration.test.ts` `serve --daemon` first wraps up a Supervisor in `stop-failed`+`pid:null` and then starts; `ipc.test.ts` control client bounded timeout |
| R2-CLI-06/07    | `crashBudget.test.ts` backoff sequence unit; `supervisor.test.ts` a fake Core crashing continuously restarts at 1/2/4/8/16 seconds and trips the circuit breaker once the budget is exhausted, running tasks are counted only in the current Core snapshot, and after a generation change old child messages are rejected and the ghost running count goes to zero |
| R2-CLI-15       | `supervisor.test.ts` after a fake Core is ready, stop sending IPC messages: SIGKILL only at the 6th heartbeat period, `lastExitReason` carries `core unresponsive` and restarts with crash backoff; no false kill when heartbeats keep arriving; wall-clock jumps do not trigger; `starting` does no liveness check; the SSH local Docker E2E `conversation-session-ssh-remote-core-unresponsive` (pending) uses a real synchronous dead loop to hang the remote Core, verifying SIGTERM is ineffective, Desktop reconnects successfully after the Supervisor automatically changes generation, and no false kill when the Supervisor and Core are SIGSTOPped together then resumed |
| R2-CLI-08/09    | `pathsAndRelease.test.ts` pending release atomic switch and concurrent temp file isolation; `releaseInstaller.test.ts` concurrent install does not overwrite an existing release and leaves no incoming; `componentCache.test.ts` an existing release is only verified and reused, never moving the active directory; `cli.test.ts` covers `prepared` / `prepared-offline` / `up-to-date` / source missing, concurrent update owner, and verifies stale pending is cleared when the online catalog confirms the latest; `taskActivityTracker.test.ts` counts cross-workspace activity from Agent turn facts; `supervisor.test.ts` two concurrent applies produce only one candidate, the running-task guard rejects update/uninstall, and the `--force` interrupt path is verified end to end through the control socket; `updateHandoff.test.ts` verifies runtime identity and failure rollback; `runtimeUpdateIntegration.test.ts` verifies the old Supervisor PID exits and the new Supervisor/Core/Agent all belong to the target release; a spawn error/timeout first wraps up the candidate, rolls back the pointer and restores the old Core |
| R2-CLI-10/11    | `cli.test.ts` double `DELETE` confirmation cancel protection, uninstall refused without ownership, with valid ownership only the allowlist is deleted, writes `uninstalled.json` and reports kept unknown files; `supervisor.test.ts` confirm-uninstall is rejected when tasks are running; launchd/systemd/Task Scheduler registration is removed before uninstall |
| R2-CLI-12       | `coreHttp.test.ts`: server-info, Web replayable `/ws`, capability-gated `/ws/host`, ticket replay and expiry 401, explicit stable serverId; `serverIdentity.test.ts` ownership marker to installationId; `hostCapability.test.ts` TTL/one-time semantics; real Core wiring/transport RPC frames are still left for the R3 Transport contract |
| R2-CLI-13       | `cli.test.ts`/real daemon verifies the `--server-root` full chain; `lock.test.ts` locks of different data roots do not interfere; `platform.test.ts` different canonical roots derive different service identities and descriptor file names, and safely recognize the old fixed service id |
| R2-CLI-14       | `platform.test.ts` descriptors of all three platforms use the stable launcher and carry the absolute server root; `pathsAndRelease.test.ts`/`contracts.test.ts` Node 22 runtime manifest validation; `packaging.test.ts` staging layout (bundle bare-dependency scan, production dependency closure, node-pty cross-packaging allowlist, the whole linux package switched to the same-version @lydell platform package (JS and native from the same source and version, failing on version mismatch; still wholly replaced when the workspace node-pty has been backfilled with the linux pty.node by desktop), spawn-helper execute bit, manifest entrypoints, Windows cmd/zip); `agentWiring.test.ts` verifies wiring computation and explicit config taking priority, `runtimeUpdateIntegration.test.ts` uses real old/new Core child processes to verify wiring and data root are recomputed by the release runtime after update |
| P0-01           | `packaging.test.ts` six-platform staging, Windows cmd/zip, runtime/tools, runtime/packages, agent external dependency closure |
| P0-02           | `releaseDownload.test.ts` catalog, SHA-256, timeout, temp file cleanup and target verification |
| P0-03           | `releaseInstaller.test.ts` immutable archive install, stable launcher, pending/current atomic switch, concurrent reuse and incoming cleanup; when `$HOME` goes through a symlink the POSIX launcher still executes the canonical release |
| P1-01           | `componentCache.test.ts` five-component content-addressed cache, archive SHA/content double verification, changed component overwrite, malicious link rejection, final release consistency and immutable target reuse |
| P1-02           | `serviceManager.test.ts` root-scoped descriptor identity + launchctl/systemctl/schtasks executor adapter, systemd invoked as `daemon-reload`→`enable <path>`→`start <unit name>`, a failed `enable` does not call start and the error is marked as load stage, a failed start is marked as start stage; `daemonRegistration.test.ts` verifies a load-stage failure forks only once and returns `serviceRegistered=false` with `serviceFallbackReason`, a start-stage failure or an error with no stage does not fork and does not pretend success, a live ready / starting fallback (including running tasks) is reused directly with no stop sent and no registration, and an old-identity service of the same root is still stopped before registering; `cli.test.ts` verifies an explicit fallback reports unregistered and the service entry does not register twice; `sourceServerTransportAdapter.test.ts` verifies the fallback log carries the reason and the wording is unchanged when there is no reason; the launchd descriptor verifies a normal stop does not restart immediately because of `KeepAlive` |

What still needs manual supplementing is only OS-specific permissions: Windows named pipe ACL, and real launchd/systemd/schtasks login session behavior; the rest of the download, install, component reuse, rollback and Linux x64 SSH flows are all automated or verified on a real device.

## SSH Remote Deployment Verification (Layer 2, R3 SSH Transport Rehearsal)

`packages/spark-server-cli/scripts/verify-remote-ssh.mjs` deploys the staged release package to an
Ubuntu 22.04 container with sshd and verifies the full chain from the local machine through an `ssh -L` tunnel. After R3 wrap-up this script and the real
`proxy-stdio` container verification are kept as a manual pre-release Transport gate and do not enter the default GitLab CI. The default path uses a systemd
user service to verify registration, autostart and status; when the local environment cannot run a privileged systemd container it can be passed explicitly with
`--skip-systemd`, but that degraded result is not used as release evidence:

In addition, Linux x64 real-device verification was completed using `linux-amd64-dev` (SSH user `dev`): after unpacking the roughly 74 MB
release package, `serve --daemon`, status/stop, online full update with Supervisor/Core/Agent release convergence, component incremental update with archive SHA and content hash verification,
bad release rollback, `node-pty`, dynamic loading of `@spark/tui`/`playwright-core`/`koffi`,
and bfs/rg/ugrep and the seven bundled official plugins all passed.

```bash
pnpm --filter @spark/server-cli stage --target linux-arm64
node packages/spark-server-cli/scripts/verify-remote-ssh.mjs --target linux-arm64   # --keep keep the environment
```

```text
Local                                     Container (ubuntu 22.04 + sshd)
────                                     ─────────────────────────
stage artifact tar.gz ──scp──────────────>   unpack /root/zcode-server
ssh "bin/zcode serve --daemon --json" >  Supervisor+Core ready(loopback only + dynamic port)
ssh -L <local>:127.0.0.1:<port> ─────>   tunnel (Core listens on loopback only, the tunnel is the only path)
fetch /api/server-info               ✓
WS /ws replayable upgrade               ✓
GET /ws/host no ticket → 401         ✓
ticket issued → /ws/host upgrade → replay 401 ✓
runtime/node loads node-pty spawn pty ✓   (linux node-pty whole package comes from the same-version @lydell platform package)
ssh status → stop → stopped          ✓
```

This script is also the real-environment supplement for R2-CLI-12 (the ingress contract across a network boundary) and R2-CLI-14 (the linux target Node runtime
can start); `ssh -L` is the minimal form of the future SSH Transport Adapter, and the R3 spec should take the facts
this script exposes as design input.

## Failure Semantics

- A Core abnormal exit only triggers the Supervisor's backoff/circuit breaking and does not replay accepted input.
- A Core fork spawn error, even with only `error + close` and no `exit`, must go through the same crash/update rollback terminal state, and the Supervisor must not exit.
- Only one lifecycle write operation at a time; a conflicting request returns retryable `operation-in-progress` and must not queue or start a second Core.
- Core IPC must be bound to child/generation; when the Core terminates or changes generation Core-scoped state is cleared, and old heartbeat/task-activity must not change the current guard.
- A ready Core with no IPC message for 6 consecutive heartbeat periods must be SIGKILLed and enter the crash budget; counted by period, and the Supervisor's own hang is not counted.
- After a Core startup failure (fatal) the process must exit explicitly so the Supervisor observes the exit and enters backoff; it must not get stuck in `starting`.
- `update` by default returns an actionable guard error when running tasks exist; only an explicit force stops the Core.
- `uninstall` keeps the original state and returns a structured error when running tasks exist, any confirmation fails, path validation fails or service removal fails.
- The single-instance lock must be recoverable: when the lock-holding process is dead (kill -9/power loss), claim the stale file by ownership token and retry, and refuse to start only when a live process holds the lock; when several real processes reclaim at the same time only one may succeed, and a failure must not delete the winner's lock.
- A foreground `serve` startup failure (including crash-loop) must first stop the Supervisor to wrap up the lock and control socket, and then report the error to the user.
- When update reaches ready timeout it must first stop the still-alive new Core, then restore the old current pointer and start the old Core; if no exit/close is observed after SIGKILL it enters `stop-failed` and keeps the lock, and two Cores coexisting is forbidden.
- Update candidate Core ready only completes the first stage of verification; success may be returned only after the old Supervisor exits, the target release daemon is ready and the control runtime identity all match. An identity mismatch must stop the candidate daemon, restore the previous pointer and restart the old release.
- `serve --daemon` allows only one OS service owner; the service entry must not register twice or start a second Supervisor in parallel. A systemd load-stage (`daemon-reload`, `enable`) failure must switch to the detached fallback and carry `serviceFallbackReason`; a start-stage failure and a launchd / Task Scheduler registration failure must return an error; any fallback must report `serviceRegistered=false`. A live daemon is always reused, and only the migration of an old-identity service of the same root stops it.
- The service descriptor must use the `<serverRoot>/bin/zcode` stable entry and explicitly carry `--server-root`; the service identity and descriptor file name are isolated by canonical root, and a real daemon test with a custom root must confirm the default root has no side effects.
- The POSIX stable launcher must compute the root with the physical path, consistent with the canonical root written to `current.json`; when invoked through a symlink alias it still executes the legitimate release under `releases/`, and an out-of-bounds release still fails closed.
- The Core-local activity tracker must count desktop continuous and Web replayable from Agent turn lifecycle facts; tests must not merely forge the Task facade's `activePromptInputIds`.
- A normal launchd stop must not be restarted automatically because of unconditional KeepAlive; an abnormal exit still keeps the service manager's restart ability.
- A component incremental update must delete the old files of components removed by the new manifest.
- Archive install and component assembly may only promote to a non-existing immutable release; when the target exists it is verified and reused and incoming is cleaned, and moving or deleting the target is forbidden.
- All high-frequency heartbeat and frame details go to the debug logger; status and exit reasons return only secret-free summaries.
- When the Supervisor is killed/IPC disconnects the Core must clean up and exit, leaving no orphan Core still listening on a port; when the online
  catalog has confirmed current is the latest, stale pending must be cleaned to avoid a later offline branch downgrade.
