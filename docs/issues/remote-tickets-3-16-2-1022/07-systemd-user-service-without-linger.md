# systemd user service without linger: Core, Agent and tasks are all stopped after disconnect

Status: ready-for-human

Belongs to: [01 分诊记录 (triage record)](01-ticket-triage.md). Ticket: ZCT-2112831808419442688 (no logs; the mechanism is reproduced, but not proven for this ticket). Line numbers follow `v3.16.2`.

## Symptom

The user reports SSH drops easily and tasks never resume after each auto-reconnect. The screenshot banner says "Tasks already running on the device will continue" while `nohup ./gradlew …` was running.

## Mechanism (reproduced)

```text
remote (systemd host, SSH in service mode)
sshd → logind session → user@UID.service
  └─ com.zhipu.forge.server.<hash>.service（Restart=on-failure，WantedBy=default.target）
       └─ Supervisor → Core → Agent CLI → bash → nohup gradle (same cgroup)
disconnect: Spark's SSH session is that user's only session → session ends
  └─ linger not enabled: 10s later systemd stops the user manager → the whole service cgroup is killed (nohup cannot save it)
reconnect: new SSH session → user manager started again → a brand-new Core (new port) → the original turn is already interrupted and can only be continued manually
```

- Unit definition: `packages/spark-server-cli/src/platform/serviceManager.ts:66-71`; probe and registration: `:166-196`, `:212-214`. Product code does not handle linger; the only `enable-linger` call is in the verification script `packages/spark-server-cli/scripts/verify-remote-ssh.mjs:164`.
- Reproduction (Docker: Ubuntu 22.04 + systemd 249 + sshd, real 3.16.2 package): 10.07s after the session ends, `Stopping User Manager`, then `Stopped Forge Server`; the `nohup sleep` injected into the service cgroup was also killed; after the stop, status.json still says ready with the dead pid/port.

| Experiment              | Disconnect gap | Result                  |
| ----------------------- | -------- | --------------------------- |
| no linger, only one session | 15s  | killed; reconnect gets a new Core |
| no linger               | 5s       | survives                    |
| linger enabled          | 15s      | survives                    |
| no linger, one extra session | 15s | survives; killed 10s after that session closes |

- When only Desktop disconnects, tasks are not aborted (Core's WS close only releases subscriptions, `server-core/http.ts:189-194`); the problem is that the session ending stops the whole service.
- Contradicts spec and copy: the R3 main spec REMOTE-03 assumes the daemon does not depend on a login session; the banner's third line `remote.conversation.tasksContinue` shows unconditionally (`RemoteConversationDisconnected.tsx:59`).
- Incidental finding: on reconnect, `serve --daemon` races systemd's auto-start; 1 of 3 runs returned `starting, port:null` (fixed by `76edccb16a`), and 1 took 9.75s (close to 3.16.2's 10s cap, relaxed by `46b6a998f2`).

## The disconnect itself (insufficient evidence)

Keepalive is 15s x 3 (`packages/server/src/remote/sshAuth.ts:4-6`), so about 60s without a reply before death is declared; replies are handled by sshd, unrelated to Core/gradle load, so detection is not oversensitive. Same-version samples with logs all show `read ECONNRESET` first, then `connect ETIMEDOUT`; this ticket's feedback log upload also reports `read ECONNRESET`. A network link break is most likely; remote OOM (gradle build) is the secondary candidate.

## Product decision needed

Pick one of three (after deciding, update the R3 spec and E2E accordingly):

1. Automatically enable linger when registering the service (requires confirming permissions and impact on the remote system).
2. Fall back to the detached fallback when linger is unavailable.
3. Keep the current behavior, but make the UI honest, showing "tasks will continue" only when it actually holds.

## 3.16.3 status

Not fixed. No commit handles linger; `3f0aa63628` only changes the keepalive disconnect copy; existing E2E containers have no systemd and cannot cover this.

## To collect

Export the logs from the day of the disconnect; on the remote: `loginctl show-user $USER -p Linger -p Sessions`, `journalctl --user -u 'com.zhipu.forge.server.*'`, `sudo journalctl | grep -E 'Removed session|Stopping User Manager|Out of memory'`, `free -h`; whether other SSH/tmux sessions were still open. Decisive experiment: after `sudo loginctl enable-linger $USER`, rerun the long task and drop the network for over 30s; task survival proves it.

## Verification requirement

SSH E2E with systemd: after a disconnect longer than 10s, assert Core's `startedAt` is unchanged and the turn continues.

## Comments

- The banner disables Reconnect while busy, yet the body still says "Reconnect to continue working."; the copy needs unifying (same kind: ZCT-2112908912096673792).
