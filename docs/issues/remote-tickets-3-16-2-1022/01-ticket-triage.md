# 3.16.2 Remote Connection Ticket Triage (2026-10-22 Batch)

Status: ready-for-human

Analysis of this batch of 12 tickets is complete. The problems in "Decisions Pending and Evidence To Add" below are still unfixed, awaiting product decisions, design confirmation or additional user material.

## Scope

- Tickets: ZCT-2112827425880723456, ZCT-2112831808419442688, ZCT-2112858863014739968, ZCT-2112962014687047680, ZCT-2112975518018420736, ZCT-2112854001415753728, ZCT-2112890300914847744, ZCT-2113066013935316992, ZCT-2112871370522476544, ZCT-2112917815194779648, ZCT-2113021923315200000, ZCT-2112984371086536704.
- Incident version: all `v3.16.2` (`2469e25346`); the about.txt of the 7 log bundles matches the tickets. Line numbers in this doc are per `v3.16.2`.
- Fix line: `hotfix/3.16.3` (`v3.16.2..HEAD`, 84 commits). "Fixed" only means that commit is on the fix line, not that it is released.
- Evidence: connection logs in ticket descriptions, 7 ZIP log bundles, screenshots; exact v3.16.2 source; real module boundary probes and local Docker reproductions. Raw material and per-ticket reports are kept in a local forensics directory, not checked in.
- Relationship to the [3.16.2 Source Server Startup-Stage Failure Triage](../remote-startup-failures-3-16/01-source-server-startup-failure-triage.md) (the "startup triage" below): 3 tickets in this batch fall in the startup triage's A/C/G classes, with conclusions added to that directory's 05 Comments; the rest are new problems.

## Failure Point Overview

```text
User action (startup auto-reconnect / sidebar project / wizard / settings page)
 └─ renderer: project handoff, wizard, banner ───────────────────────────────▶ [04] WSL stale failure reclassified as “Connection failed”
 │                                                               ▶ [03] install-confirm handoff loses SSH password → "SSH auth failed"
 │                                                               ▶ [09] remote devices settings page font too small
 └─ host: connection admission → settings projection write ──────────────────────────────────▶ [05] local setting lock cannot be reclaimed → "connection timeout"
     └─ SourceServerConnectionManager：startup reconnect 10s timeout → cancel ─────▶ [02] SSH flight hangs permanently → stuck "Connecting"
         └─ transport：SSH auth ────────────────────────────────────▶ auth failures (3 tickets, insufficient evidence)
             └─ probe → ensureDaemon → read ingress-token ─────────────▶ [06] orphan Supervisor writes ready, token lost
                 └─ serve --daemon → systemd user service ───────────▶ startup triage class C (Access denied)
                     │                                               ▶ persistent after remote reboot “Timed out waiting for Server ready”
                     └─ no linger: user manager stops 10s after session ends ▶ [07] after disconnect Core/Agent/tasks killed together
 └─ main: first Provider Provisioning barrier → renderer attachment ──────▶ [08] project cannot open for a long time on slow remotes
```

## Per-Ticket Conclusions

| Ticket                  | Platform     | Symptom                                       | Root-cause status                  | Conclusion       | 3.16.3                                    | Record                                                                                     |
| ----------------------- | ------------ | --------------------------------------------- | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------ |
| ZCT-2112827425880723456 | Win → SSH    | 4 projects "Connecting", step 1/4 for 25 minutes | Client mechanism confirmed      | Startup reconnect 10s timeout cancels the SSH handshake; after the banner is received, ssh2 is `end()`ed without emitting error, `ensureConnected` never finishes; later connections all join that flight | Fixed on this branch (02)                 | [02](02-startup-reconnect-cancel-hangs-ssh-flight.md)                                      |
| ZCT-2112831808419442688 | Win → SSH    | Disconnects easily, tasks not restored after reconnect | Insufficient evidence (no logs); R1 mechanism reproduced | Disconnect: corroborated by network interruption; task loss prefers R1: the systemd user service has no linger, and 10s after the session ends the whole service cgroup is killed | Not fixed                                 | [07](07-systemd-user-service-without-linger.md)                                            |
| ZCT-2112858863014739968 | Win          | Remote devices settings page text small       | Confirmed (code)                   | This page's row title is 12px, row description 10px; the shared `SettingsRow` is 14px for both; deviates from the DESIGN.md roles | Not fixed                                 | [09](09-remote-devices-settings-typography.md)                                             |
| ZCT-2112962014687047680 | mac → SSH    | Remote directory cannot be opened after update | High probability                 | Remote extremely slow, first Provisioning 80-250s+; 3.16.2 immediately rejects repeated opens during this (32 times) | Immediate reject fixed `f47988d70e`; barrier without deadline not fixed | [08](08-first-provisioning-barrier-on-slow-remote.md)                                      |
| ZCT-2112975518018420736 | mac → SSH    | `Timed out waiting for Server ready` ×19      | Insufficient evidence (candidates narrowed) | Remote TCP unreachable twice (inferred whole-machine reboot) then never ready again; H1 lock PID reuse after reboot (leaning) / H2 Core crash-loop; slow machine ruled out | Partially covered                         | This doc §Class A New Sample                                                               |
| ZCT-2112854001415753728 | mac → Ubuntu | `cat` ingress-token fails after reusing ready | High probability (mechanism reproduced) | The server root was deleted/replaced while the daemon was running; the old Supervisor wrote ready by path, the token disappeared with the old directory | Fixed on this branch (06)                 | [06](06-orphan-supervisor-after-server-root-replaced.md)                                   |
| ZCT-2112890300914847744 | Win → SSH    | `systemctl --user enable --now` Access denied | Mechanism confirmed                | Startup triage class C; this time the code and redacted text were re-checked at the exact v3.16.2 version | Unchanged (design tradeoff)               | [Startup triage 02](../remote-startup-failures-3-16/02-service-registration-failure-fallback.md) |
| ZCT-2113066013935316992 | Win → SSH    | Probe stage file lock wait 8s timeout         | Failure mechanism confirmed; cause of lock residue insufficient evidence | Local `~/.spark/v2/setting.json.lock` cannot be reclaimed (liveness judged by PID only); connection admission writing the settings projection fails → misreported as "connection timeout" | Not fixed                                 | [05](05-local-setting-lock-blocks-remote-admission.md)                                     |
| ZCT-2112871370522476544 | Win → SSH    | SSH auth failed (about 5s)                    | Insufficient evidence              | Leaning to server rejecting the real password (the same device on 3.15.1 has the same 4s-level failure); defect A unlikely | —                                         | This doc §Auth Failures                                                                    |
| ZCT-2112917815194779648 | Win → SSH    | SSH auth failed (about 9s)                    | Insufficient evidence              | Leaning to real credentials rejected + server-side failure delay (wrong password, 2FA, slow PAM) | —                                         | This doc §Auth Failures                                                                    |
| ZCT-2113021923315200000 | Win → SSH    | SSH auth failed (about 1s)                    | Insufficient evidence              | Top candidate defect A (install-confirm handoff drops the password); "server immediately rejects" is equally consistent | Defect A fixed on this branch (03)        | [03](03-install-confirm-drops-ssh-password.md)                                             |
| ZCT-2112984371086536704 | Win → WSL    | Only "install needs confirmation" yet shows "Connection failed" | Presentation layer confirmed; Profile split high probability | A code-less stale failure about 22 hours old was reclassified as unknown; the migrated user-less WSL Profile splits from the new Profile | B1/B2 fixed on this branch; D1 pending decision | [04](04-wsl-stale-failure-handoff-and-profile-split.md)                                    |

## Class A New Sample: ZCT-2112975518018420736

- This is the first SSH sample with an app log in startup triage class A. Its shape differs from a "slow machine":
  - The remote had been running for days and connected normally that day; TCP unreachable twice, 01:36-01:49 and 02:08-02:11 (+08:00), while another remote was normal in the same period, so the problem is on the remote side.
  - After the second recovery `serve --daemon` timed out 19 times in a row, 13.8-15.9s each; the first took only 6.8s yet reported "10s timeout" (the CLI times with the remote clock), inferring NTP stepping forward after boot, supporting "whole-machine reboot".
- Ruled out: slow-machine cold start (in service mode the Supervisor does not exit with the CLI timeout and is reused after ready), no passwd, first migration, fallback mode (would report `exited before ready`), local network.
- Candidates:
  - H1 (leaning, bug): a residual `run/server.lock` after reboot, the old PID occupied by another process. 3.16.2's `runtime/lock.ts:135-143` counts `kill` success, `EPERM` and `pid === process.pid` all as alive. Probe: all three cases conflict on 3.16.2; the fix line only has the "same-user live process" conflict left (startup triage 06 residual).
  - H2 (design gap): Core crashes repeatedly, the Supervisor enters `crash-loop-stopped` (alive, holding the lock, writing no status); `cli.ts:279-307` only reuses ready/starting, `enable --now` is ineffective, 10s timeout. The spec does not define `serve --daemon` behavior at this point.
- 3.16.3: `76edccb16a` fixed the 01:50 class-F instance; `7c9139f8b0` partially covers H1 (remote must upgrade first); `46b6a998f2`, `e450176615` are ineffective for H1/H2 (in both cases this startup writes no status).
- Triage advice: the platform treats it as representative of 687 "SSH connection failed" tickets. Re-checked by shape: before the first timeout there was keepalive-declared-dead/handshake timeout (remote unreachable), afterwards persistent failure of about 14-15s each → classify as "cannot come up after remote reboot", not lengthening the wait as for a "slow machine".
- To add: remote `uptime -s`, `last -x reboot`, `ls -la ~/.spark/server/run/`, `cat status.json server.lock`, `ps` of the lock pid, `systemctl --user show 'com.zhipu.zcode.server.*' -p ActiveState,SubState,Result,NRestarts`, `journalctl --user -b -u 'com.zhipu.zcode.server.*' -n 80`. `Another ZCode Server instance is already running` in the journal → H1; `crash budget exhausted` → H2.

## Auth Failures (3 Tickets, No Logs)

- The message has a single source: ssh2 `level=client-authentication` (`packages/server/src/remote/sshAuth.ts:72-80`), i.e. the server rejected all authentication methods offered this time. It does not distinguish "wrong password" from "client sent no password".
- Scale: of all 2118 tickets of 3.16.2 only 4 carry this message (all Windows; 74% of 3.16.2 tickets overall are Windows, not a platform signal); of the 5000 pulled for 3.15.3, 5. The "similar cluster of 678" is the whole-module clustering, not the count of this error.
- The similar log-carrying sample ZCT-2113085028132474880 is **confirmed** as defect A, see [03](03-install-confirm-drops-ssh-password.md).
- Duration partly distinguishes: defect A only tries `none`, duration about the handshake; a wrong password tries `none`→`password`→`keyboard-interactive`, duration including the server-side failure delay. ≥4s basically indicates the client submitted credentials; ≤1s cannot distinguish defect A from "server immediately rejects".
- 3.16.3: `57b1af9e1d`, `54bfa36560`, `4d2039642d` only changed 2FA to report "server requires additional verification"; `70cb10602b`, `1e58d74c03` only handle credentials that cannot be decrypted (not producing this message). None covers defect A.
- To add (generic for all three): reproduce on the day with diagnostic logs; whether "Install and continue" was clicked before the error, from which entry, password or private key; the `Authentications that can continue:` line of `ssh -v`; remote `journalctl -u ssh -u sshd -n 50` (only `[preauth]`, no `Failed password` → the client brought no credentials).
- Diagnostic advice: on auth failure write the methods ssh2 actually tried and `confirmSourceServerInstall` into the connection log (without secrets).
- Side finding: with a wrong passphrase for an encrypted private key, ssh2 synchronously throws `Cannot parse privateKey` inside `connect()`, and `ssh-backend.ts:200` directly rejects the raw error, bypassing the passphrase message normalization of `sshAuth.ts:97-102`.

## Cross-Cutting Findings

- Diagnostic information loss is the common cause of most "insufficient evidence": connection log redaction swallows the `cat` errno and ` failed (1)` together (`packages/shared/src/source-server/connectionLog.ts:44`, `:54`); Desktop does not log the probe summary and startup mode; hung RPCs leave no log; the renderer does not log wizard entry and main-button clicks.
- Several problems come from "the same fact parsed in two places": Renderer and Host each parse Profile/credentials ([03](03-install-confirm-drops-ssh-password.md), [04](04-wsl-stale-failure-handoff-and-profile-split.md)); port and token come from two files with no generation binding ([06](06-orphan-supervisor-after-server-root-replaced.md)).
- The problem of lock liveness judged only by PID appears both in the local setting lock ([05](05-local-setting-lock-blocks-remote-admission.md)) and the remote server lock (Class A new sample).

## Decisions Pending and Evidence To Add

- [02 SSH flight hangs permanently after startup reconnect cancel](02-startup-reconnect-cancel-hangs-ssh-flight.md) (fixed, see implementation record)
- [03 Install confirmation handoff drops the SSH password](03-install-confirm-drops-ssh-password.md) (fixed with the minimal fix; Host-unified credential parsing is still design debt)
- [04 WSL stale failure handoff and Profile split](04-wsl-stale-failure-handoff-and-profile-split.md) (B1/B2 fixed; D1 Profile split needs a product decision)
- [05 Local setting lock cannot be reclaimed, causing remote connection failure](05-local-setting-lock-blocks-remote-admission.md) (needs user material + design confirmation)
- [06 Orphan Supervisor writes ready after the server root is replaced](06-orphan-supervisor-after-server-root-replaced.md) (design defect, needs a product decision)
- [07 systemd user service without linger](07-systemd-user-service-without-linger.md) (design defect, needs a product decision)
- [08 First Provisioning barrier without deadline on slow remotes](08-first-provisioning-barrier-on-slow-remote.md) (design, needs a product decision)
- [09 Remote devices settings page font size](09-remote-devices-settings-typography.md) (needs design confirmation)
- Class A new sample (this doc §Class A New Sample) and the 3 auth failures (this doc §Auth Failures): need user material.

## Comments

- 2026-10-22: 02, 03, 04 (B1/B2) fixed on this branch; unit tests and the local Docker SSH E2E before/after comparison are in each ticket's implementation record and coverage matrix R3A-STARTUP-SLOW-AUTH, R3A-LEGACY-INSTALL-HANDOFF.
- 2026-10-22: new observation (unhandled). After the first install of a migrated legacy project goes online, the wizard opening the original project reports `project.not-found`. The E2E new container has no session for that legacy workspace, a fixture difference; but the shape matches ZCT-2112984371086536704 at 03:06 "session released, original directory not bound", needing confirmation in an environment with real 3.15 remote data whether it is a product problem.
- 2026-10-22: B1's first version ignored all failure records when the route was unrecognized, causing silent redial on every click after an ordinary failure (violating project navigation spec §2.2). Revised so failure records keep the error code and distinguish ordinary failure from wait points by code, see [04 implementation record (B1 revision)](04-wsl-stale-failure-handoff-and-profile-split.md).
