# No fallback after SSH service registration fails

Status: done

Belongs to: [01 分诊记录](01-source-server-startup-failure-triage.md) (01 triage record), category C.

## Symptoms

The SSH connection reports `Failed to register service com.zhipu.forge.server.<hash> (...)` after `Starting Source Server`, and every retry fails.
5 tickets from 4 users:

| Subclass                                                  | Ticket                                                                       | Root cause |
| --------------------------------------------------------- | ---------------------------------------------------------------------------- | ---------- |
| `enable --now` → `Failed to enable unit: Access denied`   | ZCT-2112890300914847744                                                      | Confirmed  |
| `enable --now` → `Unit file … does not exist.`            | ZCT-2112493484545282048, ZCT-2112467993947463680 (same device)               | Confirmed  |
| `systemctl --user daemon-reload failed (1):`, empty stderr | ZCT-2112838145302466560, ZCT-2112472098199756800 (both root, different devices) | Insufficient evidence |

## Confirmed mechanism (before the fix)

```text
探测 systemctl --user show --property=Version ── 成功（只证明 user manager 连得上）
  └─ 写 unit 到 server root ── daemon-reload 成功 ── enable --now
        └─ user manager 读 unit 文件失败（EACCES / ENOENT）── 抛错，不回退 fallback ── 每次重试都失败
```

- Probe: `packages/spark-server-cli/src/platform/serviceManager.ts:176`. It does not prove the manager can read the server root.
- No fallback: `packages/spark-server-cli/src/cli.ts:324-326` explicitly states "once the probe passes, a registration failure must return the root cause and must not be masked by the detached fallback again".
- Reproduction (arm64 ubuntu 22.04 + systemd 249 + sshd, real 3.16.2 CLI):
  - `~/.spark` points to a directory only a certain group can enter, with the user added to that group only after the user manager started: output matches the ticket's `Access denied` verbatim.
  - The user manager uses a private `/tmp` and `~/.spark` points into `/tmp`: output matches the ticket's `Unit file … does not exist.`.
- Which environment the user actually has (group changes, home directory on a network filesystem, a different mount view for the manager) is unknown.
- In both environments, even if the unit is written to `~/.config/systemd/user`, `ExecStart` still points at a server root the manager cannot read, so the service still cannot start. There is no local fix that preserves semantics.

## Product decision (2026-10-23)

Switch to automatically falling back to the detached fallback, decided by which registration step was reached, not by stderr copy. This changes the original "no fallback after the probe passes" convention. Spec: see [R3 §5.2 daemon 启动能力判定](../../architecture/r3-source-server-remote-architecture.md) (R3 §5.2 daemon startup capability detection) and [R2 平台服务注册](../../architecture/r2-server-cli-and-daemon.md) (R2 platform service registration).

```text
serve --daemon
  ├─ 已有存活 daemon（ready / starting）── 一律复用（同 root 旧 identity service 迁移除外）
  └─ 冷启动
       探测 Version ── 失败 ──► fallback（不变）
       └ 成功
          daemon-reload ─┬─ 失败 ──► fallback，连接日志带原始错误（新）
          enable <路径> ─┘
          start <unit 名> ── 失败 ──► 返回错误，不回退（不变）
```

1. On cold start, the startup method is chosen fresh each time; the fallback choice is not persisted. Once the environment is fixed, it automatically returns to systemd.
2. A live daemon is always reused. Remove "migrate to the OS service after an idle fallback stops"; keep the migration of an old identity service on the same root.
3. systemd registration splits into `daemon-reload` → `enable <path>` → `start <unit name>`. When the load phase (the first two steps) fails, no unit was started this time, so fall back directly; when the start phase fails, the unit is already enabled, so keep it and return the error.
4. Not done: persistent policy files, new locks, systemd state queries, retry commands, cleaning up units before fallback. One root has only one Core, guaranteed by the existing `server.lock`.

All three ticket classes fail in the load phase (two `enable`, one `daemon-reload`), and after the fix all fall back and connect. The empty-stderr subclass's root cause is still unconfirmed; the original error goes into the connection log.

Only Linux systemd changes; the explicit registration skips of macOS launchd, Windows Task Scheduler, and WSL/Docker stay unchanged.

## Evidence to collect (empty-stderr subclass)

Ask the user to run on the remote and send back: `id`, `type systemctl`, `systemctl --user status`, `journalctl --user -u 'com.zhipu.forge.server.*' -n 50`.

## Comments

- 2026-10-22: ZCT-2112890300914847744 was rechecked against the exact `v3.16.2` version. The probe, registration, no-fallback rule, and error-text code match this document (the v3.16.2 no-fallback rule is at `cli.ts:322-324`; this document's line numbers follow the hotfix line); the text from a sanitized replay matches the ticket verbatim. The user's environment is still unknown. See [2026-10-22 批次分诊](../remote-tickets-3-16-2-1022/01-ticket-triage.md) (2026-10-22 batch triage).
- 2026-10-23: Implemented per the decision above. systemd registration is split into three steps with the failing phase marked; `serve --daemon` falls back to the detached fallback and outputs `serviceFallbackReason` when the load phase fails, and the fallback line in the connection log carries the reason; a live daemon is always reused, and idle-fallback migration is removed. Unit tests cover the three-step calls, phase marking, fallback, no fallback for start-phase and phase-less errors, and reuse of a live fallback (including running tasks and starting). The desktop E2E with real systemd 249 + SSH (R3A-BLD-08) passes all three subscenarios: stale group list and manager-private `/tmp` both connect with the reason in the log, and reconnect plus direct `serve --daemon` reuse the same Supervisor/Core; after refreshing the group list and stopping, reconnect auto-registers as an OS service; a normal environment still registers as an OS service. The empty-stderr subclass was not reproduced live; its root cause is still unconfirmed.
