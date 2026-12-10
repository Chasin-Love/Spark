# Remote main-chain reading entry

The current specs cover SSH / WSL / Docker Source Server. Pick fact docs by the change at hand; never treat historical plans as the current contract.
For runtime owner, workspace identity, single-Window Host, and the continuous/replayable boundary, see
[runtime boundaries](../agents/runtime-boundaries.md).

```text
R3 master spec (identity / connection / migration)
  ├─ connection UX (wizard / five states / device management)
  ├─ project navigation (folder intent / disconnect experience / navigation recovery)
  └─ specific contracts (Provisioning / Renderer reattach / persistence compatibility)
scenario catalog → coverage matrix → run evidence saved against the baseline
open questions → issue ledger; old process prose → historical snapshot entry
```

## Support scope

The remote side only supports Linux and macOS on x64 and arm64; Linux requires glibc 2.28 or above (musl systems like CentOS 7, Ubuntu 18.04, and Alpine are not yet supported); on Windows, connect through WSL. The pre-connection probe gives dedicated prompts for native Windows hosts and unsupported architectures; too-low glibc or musl only warns in the connection log and continues installing or connecting. Rules are in [R3 master spec §5.1](../architecture/r3-source-server-remote-architecture.md)。

## Current contracts

The "master spec" in the table below always means [R3 Source Server architecture](../architecture/r3-source-server-remote-architecture.md).

| Change                                                   | Source of truth                                                                                                                                                                                                 |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Source/Profile/three-layer workspace identity, task addressing | master spec §3                                                                                                                                                 |
| Processes, Transport, install and upgrade, remote daemon/archive | master spec §4-5; [Server CLI/daemon](../architecture/r2-server-cli-and-daemon.md)                                                                                   |
| Handshake, authentication, compatibility gate, and update | master spec §6                                                                                                                                                         |
| Physical connection, silent startup connection, retry and recovery generations | master spec §7                                                                                                                                 |
| RPC service ownership, device management, and migration | master spec §8-9                                                                                                                                                        |
| Renderer reload, project reattach after Source comes online | [Renderer reattach](desktop-remote-session-renderer-reattach.md)                                                                                                 |
| Projection, open set, strict schema, R4 items pending migration | [Projection and persistence compatibility](../architecture/remote-domain-simplification-and-conversation-workspace-spec.md)                                            |
| Three-screen wizard, unified five states, error logs, device card, install preview, and task list | [Connection UX](../architecture/remote-device-connection-ux-spec.md)                                                                                |
| Flat projects, in-place reconnect, folder permissions, restoring the original project and session | [Project navigation](project-first-remote-navigation-spec.md); the remote no-project chat UI is retired, data kept                                   |
| Provider automatic provisioning and local model settings | [Provisioning](provider-provisioning.md); [App config ownership](../ssh-remote-app-global-state-authority.md)                                                            |
| Phone existing Host attachment and replayable recovery | [Remote control architecture](../web-remote-control/web-remote-control-architecture.md), [Task realtime sync](../web-remote-control/task-realtime-sync.md), [Phone workspace reconnect](../web-remote-control/mobile-remote-workspace-reconnect.md) |
| WSL                                                      | [Realtime boundary](wsl-remote-realtime-boundary.md), [Provider headers](wsl-provider-runtime-headers.md), [WSL design](../wsl-remote-workspace-design.md)              |
| Windows asset cache                                      | [Cache rename](windows-remote-asset-cache-rename-hardening.md)                                                                                                  |
| Desktop descriptor/archive network policy                | [Remote asset network policy](zcode-agent-remote-deployment.md)                                                                                                 |
| dev-only Server direct connection                        | [Server workspace](server-remote-workspace-connection.md); old process descriptions defer to the master spec                                                              |
| Release artifacts and CI                                 | [CI/CD](../desktop-ci-cd.md), [Artifact layout](../desktop-ci-artifact-layout.md)                                                                                 |

## Issues and verification

- [Per-device workspace memory settings](memory-settings.md): the memory page reuses the device Scope, reading and writing local and remote toggles separately; file viewing stays local-only.

- [Data sync: push local config to remote devices](data-sync.md): `Status: ready-for-agent`. The settings page adds per-device push of User-level skills, MCP, plugins, subagents, commands, and hooks; model providers are read-only with failure retry; old sync entries unify into the new dialog; the Scope menu groups by device. Pull, sessions, and memory are out of scope this round.

- [Separating project creation from remote connection management](../issues/remote-connection-ux/15-project-device-selection-and-connection-management.md): covers the three entries, device selection, categorized adding, back-to-draft, and acceptance scenarios; implementation and verification scope are in sub-tickets #16-#22's completion records, and the parent ticket's status and unverified platforms defer to each ticket's records.

- [Chat must pick a remote folder after connecting and enter the project](../issues/remote-connection-ux/21-chat-settings-round-trip.md): implemented per #23-#26 on 2026-10-14; every connection explicitly picks a folder, entering the project by unique / multiple / zero matches, canceling restores the original target, and sending is blocked until the project is ready. Current verification evidence and unrun platforms are in the spec; candidates keep the manual review boundary.

- [Stop and restart the remote service from the device card](../issues/remote-daemon-lifecycle/01-stop-restart-remote-service.md): `Status: ready-for-agent`. The device card's "More" gains restart and stop-remote-service; the CLI `stop --wait` and whole-process-tree `restart` own the timing; the Host disconnects before stopping, and a disconnect during restart is expected. Desktop only.

- [R3 issue ledger](../architecture/r3-source-server-remote-open-issues.md): keeps unfixed, pending-verification, and product-pending items; closed items are no longer scheduled for fixes.
- [3.16.2 remote session lag](../issues/remote-performance-3-16/01-remote-session-lag-analysis.md): root-cause evidence and optimization for the pre-send remote query and the sidebar's frequent full remote reads; three product decisions pending confirmation.
- [UX subtask index](../issues/remote-connection-ux/01-remote-connection-ux-optimization.md): completed implementation and the unresolved ssh-agent evaluation.
- [Test plan](../testing/r3-remote-automation-plan.md), [R3A matrix](../testing/r3-remote-automation-case-matrix.md): full acceptance goals and coverage gaps.
- [Case catalog](../conversation-session-case-catalog.md), [Coverage matrix](../testing/conversation-session-e2e-coverage-matrix.md): stable IDs, test files, pending/formal status, and evidence.
- [SSH P0](../testing/ssh-remote-p0-e2e-plan.md): dedicated assertions and project entry; [harness](../../harness/remote/README.md): run commands and environment isolation.
- [2026-10 desktop SSH guide regression](../testing/desktop-ssh-guide-regression.md): 100 scheduled scenarios from the original batch plus later targeted fixes; phone/WSL/Docker cannot be claimed all-green from this.
- [2026-09-10 historical rerun](../testing/r3-remote-full-rerun-2026-09-10.md): the original baseline results; the [historical archive index](../archive/remote-r3/README.md) locates earlier evidence.

A PASS in these records only applies to the listed source, build, scenario, and environment. Doc compression never reruns tests, never changes status, and never deletes original artifacts.
