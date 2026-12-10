# 3.16.2 Source Server Startup Failures: Ticket Triage and Fix Record

Status: in-progress

The fix in this change (diagnostic information) is implemented. The issues under "Pending Decisions and Evidence" below are still unfixed, waiting for a product decision or more material from users.

## Scope

- Tickets: of the 3.16.2 user feedback, the 26 whose connection log fails after `[source-server:daemon] Starting Source Server`.
- Incident version: `v3.16.2` (`2469e25346`). From 3.16 the remote path was switched wholesale to the R3 Source Server, so users upgrading from 3.15.x were deploying Source Server on the remote for the first time.
- Fix target: the `hotfix/3.16.3` line (the branch of this record). Code line numbers follow that branch.
- Evidence: the latest 30 connection log lines in ticket descriptions; 6 tickets with ZIP logs; reproduced locally in Docker with the real modules of the official 3.16.2 package. Raw material is not checked in.

## Failure Points

```text
Desktop ensureDaemon ── exec: spark serve --daemon --json
  ▼
CLI runServe
  ├─ existing Supervisor in starting → returned as success with port=null ─────────▶ [F] invalid ingress port
  ├─ SSH service mode: write unit → daemon-reload → enable --now ────────▶ [C] registration failed (no fallback)
  ├─ WSL/Docker fallback: fork Supervisor ─ hits lock, exit 1 ──────────────▶ [B] exited before ready
  └─ wait for ready (hardcoded 10s in 3.16.2) never comes ───────────────────────────────▶ [A] Timed out waiting for Server ready
Supervisor: take lock ─ launchCore ─ wait for Core ready (15s)
              │       ├─ Core startup crash (e.g. user without passwd)
              │       └─ runtime/package.json corrupted ─────────────────────▶ [D] run_main:92
              └─ lock liveness checks only the PID, and a reused PID hits the lock
Desktop
  ├─ readFile run/ingress-token ───────────────────────────────────────▶ [G] cat failed
  └─ GET /api/server-info → token differs from the running Core ─────────────▶ [E] Server info invalid
```

## Conclusions by Class

| Class | Tickets | Root cause | Status |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| A   | ZCT-2112481920585723904, ZCT-2112460980290879488 (Docker, same user) | Confirmed: the numeric UID has no passwd entry, and Core crashes calling `userInfo()` | Fixed: `54a7e21c49` |
| A   | ZCT-2112914768197320704 (WSL), ZCT-2112775586956857344 (SSH) | Likely: slow remote, the 10s wait in 3.16.2 is not enough | Fixed: `46b6a998f2` (wait changed to 25s) |
| A   | ZCT-2112917698278555648, ZCT-2112435343789551616 (same user), ZCT-2112851845933568000, ZCT-2112848580579258368, ZCT-2112590910155751424, ZCT-2112431540050116608, ZCT-2112389768754774016 (SSH) | Insufficient evidence, see [05](05-unexplained-ssh-timeouts-and-token-read.md) | The slow-machine and stale-lock candidates are covered; this fix makes later tickets carry the Core failure reason |
| B   | ZCT-2112829415748423680, ZCT-2112594176134447104 (WSL) | Likely: after a remote restart the lock PID is reused, and the new Supervisor hits the lock | Fixed: `e9c1bc2e8b`; residue of the old-format lock, see [06](06-legacy-lock-pid-reuse-after-upgrade.md) |
| C   | ZCT-2112890300914847744, ZCT-2112493484545282048, ZCT-2112467993947463680 (the last two are the same device) | Confirmed mechanism: the user manager cannot read the unit file just written | Fixed (2026-10-23): a load-stage failure falls back to detached fallback, see [02](02-service-registration-failure-fallback.md) |
| C   | ZCT-2112838145302466560, ZCT-2112472098199756800 (root, empty stderr) | Insufficient evidence | Same as above |
| D   | ZCT-2112751986554916864 and 3 others (same incident) | Confirmed mechanism: `runtime/package.json` of the installed release is corrupted; the source of corruption is unknown | Fixed (2026-10-24): same-version reinstall repairs the corrupted copy + a 「重新安装远端服务」 (Reinstall remote service) entry, see [03](03-corrupted-release-recovery.md) |
| E   | ZCT-2112747431410888704, ZCT-2112410572815409152 | The former is likely multiple hosts sharing a home, the latter has insufficient evidence | Pending product decision, see [04](04-shared-home-across-hosts.md) |
| F   | ZCT-2112819424161320960 | Confirmed: when reusing a `starting` Supervisor it returns `port:null` with exit 0 | Fixed: `6e6dc621cd` |
| G   | ZCT-2112503947329736704 | Insufficient evidence | See [05](05-unexplained-ssh-timeouts-and-token-read.md) |

## This Fix: Core Startup Failure Reason Was Discarded

### Root Cause

- Symptom: when Core fails to start, `serve --daemon` only reports `Timed out waiting for Server ready` (service mode) or
  `ZCode Server daemon exited before ready (code=1 …); check status.json for details` (fallback). The remote
  `status.json` has only `core exited code=1 signal=none`, and the remote has no log file. So the root cause of the 7 class-A SSH tickets above could not be determined.
- First error: `handleTerminal` in `supervisor.ts` overwrote the `fatal` Core had sent earlier with the exit code when Core exited.
  The wait-failure branch of `cli.ts` also does not read the `state` and `lastExitReason` written by this start.
- Reproduction (reproduced, at the real module boundary): local Docker, `debian:bookworm-slim` arm64, the official 3.16.2 linux-arm64 package, fallback mode.
  - uid 10001 with no passwd entry: the CLI only reports a timeout after 10.4s; `status.json` ends up as `state: stopped`,
    `lastExitReason: core exited code=1 signal=none`, and the `uv_os_get_passwd returned ENOENT` reported by Core appears nowhere.
  - Normal user, `~/.spark/v2` not writable: the same shape.
  - The Supervisor and wait code are unchanged from 3.16.2 to this branch before the fix, so the reproduction conclusion applies to this branch before the fix.

### Fix

- `supervisor.ts`: record the current Core `fatal`, and when Core exits write `core exited code=1 signal=none: <fatal>` (truncated to 500 characters,
  matching the status schema). It is cleared with the Core scope, so a restarted Core does not inherit the previous Core reason.
- `cli.ts`: on wait failure, if this start wrote state, append `(state=…, last exit: …)` after the original sentence. Old snapshots from before the start are not appended.
  The first sentence of the error, the wait budget, exit code and reclaim behavior are unchanged.
- Error category unchanged: the appended reason may contain text such as `permission denied`, `ECONNREFUSED`, and when Desktop classifies by text it would report another category
  (the first local E2E round actually changed it to "no remote write permission"). The CLI keeps the public code of the original first sentence (timeout `remote-connection-timeout`, early exit
  `remote-connection-unknown`), and `ensureDaemon` in `transportAdapter.ts` prefers that code, so the UI title is the same as before the fix.
- Spec: the `serve --daemon` failure details of [r2 Server CLI and daemon](../../architecture/r2-server-cli-and-daemon.md).

### Verification

- Unit tests: 4 new cases in `supervisor.test.ts`, `daemonRegistration.test.ts`, `sourceServerTransportAdapter.test.ts`,
  all failing before the fix and passing after; the affected unit tests, 1452 files and 16418 cases, pass.
- E2E: `conversation-session-ssh-remote-core-start-failure` (pending), before/after comparison in "Local Docker Verification" below.

### Residue

- When the Core `fatal` summary exceeds 500 characters, the Supervisor IPC schema drops the whole message. The sender was not changed this time, since there is no ticket evidence.

## Local Docker Verification

2026-10-22, macOS arm64 Desktop (E2E build) connected to a local Docker arm64 container. The SSH target used `zcode-remote-ssh:test`
(ubuntu 22.04 + sshd, no systemd, SSH goes through detached fallback); the Source Server is the linux-arm64 package built from this branch.
Environment variables were injected the way `harness/remote/run-wdio-server.mjs` does it; the case stays pending and was not promoted.

| Verification | Corresponding fix | Result |
| ----------------------------------------------------------------- | ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `conversation-session-ssh-remote-core-start-failure` | This fix | PASS after the fix: the error is `ZCode Server daemon exited before ready (code=1 signal=none) (state=stopped, last exit: core exited code=1 signal=none: EACCES: permission denied, mkdir [redacted-path])`, category `remote-connection-unknown`. Before-fix comparison FAIL: only `…; check [redacted-path]`, and status has only `core exited code=1 signal=none` |
| `conversation-session-ssh-remote-daemon-starting-reuse` | F: `6e6dc621cd`; version header: `6800bdb696` | PASS: the connection reuses the same Supervisor in starting, waits for ready and connects |
| `conversation-session-ssh-remote-install-killed` | Install shell killed: `02f8241f0c` | PASS |
| `conversation-session-remote-restart-stale-daemon-ssh` | B and snapshot reuse: `e9c1bc2e8b` | PASS: takes over the residual lock, and the process occupying the old PID is unaffected |
| `conversation-session-remote-restart-stale-lock-docker`           | B（Docker transport）：`e9c1bc2e8b`   | PASS                                                                                                                                                                                                                                                                                                                              |
| `conversation-session-remote-workspace-folder-unresponsive-ssh` | Remote directory unresponsive: `a91d52e62d` | PASS |
| `conversation-session-r3-docker-transport` (only R3A-TRN-01-UID run) | User with no passwd: `54a7e21c49` | PASS |
| 0.25 CPU container cold start (CLI level, fallback) | Wait budget: `46b6a998f2` | Official 3.16.2 package: once it reported a timeout at 13.2s with the daemon ready only at 15.1s, once it succeeded in 12.6s. This branch succeeded both times (16.2s, 14.7s) |

Not verified: SSH in systemd service mode, real WSL, macOS remote, x64 remote (local amd64 emulation is unavailable).

## Pending Decisions and Evidence

- [02 Whether service registration failure falls back to fallback](02-service-registration-failure-fallback.md) (decided and fixed 2026-10-23)
- [03 Recovery after release corruption](03-corrupted-release-recovery.md) (fixed; the source of corruption still needs on-site material)
- [04 Multiple hosts sharing a home](04-shared-home-across-hosts.md) (needs a product decision, insufficient evidence)
- [05 Unknown causes of SSH timeouts and ingress-token read failures](05-unexplained-ssh-timeouts-and-token-read.md) (needs more material)
- [06 Residue of PID reuse for the old-format 3.16.2 lock after upgrade](06-legacy-lock-pid-reuse-after-upgrade.md) (need to confirm whether to change the existing tradeoff)
