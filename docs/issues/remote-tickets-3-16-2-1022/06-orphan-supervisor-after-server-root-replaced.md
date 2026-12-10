# After the server root is replaced, an orphan Supervisor writes out ready and Desktop cannot read the ingress-token

Status: done

Belongs to: [01 分诊记录 (triage record)](01-ticket-triage.md). Ticket: ZCT-2112854001415753728; merged sample: ZCT-2112503947329736704 of category G in [启动分诊 05 (startup triage 05)](../remote-startup-failures-3-16/05-unexplained-ssh-timeouts-and-token-read.md). Line numbers follow `v3.16.2`.

## Symptom

In the SSH connection log, `Source Server registered with the remote OS user service manager` appears right after the probe (with **no** preceding `Starting Source Server`), and within 1s it reports `Command failed (code 1): cat: [redacted-path]`, identically on every retry.

## Mechanism (high probability, reproduced)

```text
external: ~/.spark/server is deleted/replaced while the daemon runs (inferred trigger)
  │  the old Supervisor(S) and old Core(C) keep running; the old run/ token/lock/control.sock vanish with the directory
old S: every Core message (heartbeat 10s) → writes a new run/status.json (ready, pid=C, port=P) by path rename
Desktop connects
  ├─ this ticket: probe reads status.json, kill -0 C succeeds → observedReady → skips serve --daemon
  └─ G sample: reinstall → serve --daemon → enable --now (unit already active, a no-op) → waits for the old S's ready
ensureDaemon prints "registered…" → readFile run/ingress-token → file does not exist → failure
```

- Desktop: `packages/server/src/source-server/transportAdapter.ts:376-378` (observedReady), `:379-380` (only a non-reuse prints Starting and runs serve), `:398-408` (the reuse path also prints registered), `:409-412` (readFile token).
- probe: `sourceServerProbe.ts:53` judges the Core pid in status only with `kill -0`.
- Writes: `runtime/statusSnapshot.ts:33-50` writes only by path; `supervisor.ts:463-493` persists on every Core message; the token is written once at Core startup (`server-core/core.ts:58`, `ingressToken.ts:5-17`); on the server only uninstall deletes the token, and uninstall stops the service first; Desktop never calls uninstall.
- CLI: `cli.ts:279-288` reuses only when the control socket answers; `serviceManager.ts:39` hashes the unit name by path (unchanged after reinstall), `:214` `enable --now` does not restart an active unit; `cli.ts:629-650` only looks at status.json.
- Reproduction (Ubuntu 22.04 + systemd 249, official 3.16.2 linux-arm64 package, 3/3): after `rm -rf ~/.spark/server` and reinstall, `serve --daemon` returns the pre-deletion old Core's pid; `cat run/ingress-token` does not exist; `run/` contains only status.json; `/proc/<pid>/exe` shows `(deleted)`. It recovers after `systemctl --user restart`.
- The errno is wiped by sanitization: v3.16.2 `sanitizeRemoteConnectionLog` outputs `cat: [redacted-path]` for ENOENT/EACCES/EISDIR/ENOTDIR/EIO/ESTALE alike (`shared/src/source-server/connectionLog.ts:44`, `:54`).

## Unproven

Whether the user deleted or moved `~/.spark` / `~/.spark/server`. The G sample "daemon ready 1h18m earlier → later `bin/zcode` gone, requiring reinstall" is strong circumstantial evidence; this ticket has no earlier connection records and no app logs (the day's main log did not make the package, inferred over 8 MiB).

Ruled out: ready before the token finished writing, stale status + PID reuse (the token is still there and the symptom is a handshake failure), different HOME/ZCODE\_\* in the unit (ExecStart explicitly carries `--server-root`), HOME polluted by startup output (sanitized replay would leave residue). EACCES is very unlikely.

## Design flaw and decision needed

Port and token come from two files with no generational binding; the Supervisor never confirms it still owns the current server root; `serve --daemon` in service mode only looks at status.json. Candidate directions:

1. Port and token from the same source with a generation (token carries a generation, or `{port, token, generation}` is fetched in one shot via the control socket).
2. Before persisting, the Supervisor confirms it still holds `run/server.lock` and the control socket is still there; otherwise it exits non-zero (triggering `Restart=on-failure`).
3. CLI: in service mode, when status is ready but control is unreachable, use restart instead of `enable --now`, or fail loudly.
4. Diagnostics: when readFile fails, keep the errno class and `status.pid`/`updatedAt` in the connection log.

## 3.16.3 status

Fixed, taking direction 2, checking only the lock and not additionally the control socket (the lock is the sole source of truth for ownership). The rule is in [R2](../../architecture/r2-server-cli-and-daemon.md): "a running Supervisor writes `status.json` only while it still holds the lock".

- `557280ab05`: before each `status.json` write, reads the lock at the path; when the lock is missing or has a new owner it stops writing, stops Core and exits. E2E: `conversation-session-remote-server-root-replaced-ssh` (`--systemd`).
- Follow-up fix: when the lock has a new owner, exit with 0 so the service manager does not restart; only a missing lock exits with 1. The reason: two hosts sharing a home take over from each other ([启动分诊 04 (startup triage 04)](../remote-startup-failures-3-16/04-shared-home-across-hosts.md)), and exiting 1 makes both sides restart in turn. E2E: `conversation-session-remote-shared-root-peer-host-ssh` (`--systemd`).
- Still uncovered: an orphan Supervisor started by an old version does not exit by itself and needs a manual unit restart (see "temporary recovery" below); states without Core messages such as `crash-loop-stopped` write no snapshot, so losing root goes unnoticed. Directions 1, 3, 4 were not adopted.

Earlier commits: `62ba0eecd3` only changed the reuse copy to `Reusing running Source Server`; `7c9139f8b0` only falls back on handshake failure, while `cat` throws before the handshake, so the fallback still gets the orphan's ready; `76edccb16a`, `e450176615`, `46b6a998f2` are not involved.

## To collect and temporary recovery

```sh
ls -la --time-style=full-iso ~/.spark/server/run
P=$(sed -n 's/^[[:space:]]*"pid"[[:space:]]*:[[:space:]]*\([0-9][0-9]*\).*/\1/p' ~/.spark/server/run/status.json | head -n1)
readlink /proc/$P/exe; ps -o pid,ppid,lstart,args -p "$P"
systemctl --user show -p ActiveEnterTimestamp,MainPID 'com.zhipu.zcode.server.*'
```

`run/` containing only status.json, exe showing `(deleted)`, and the unit starting before `run/` was created → this mechanism holds. Temporary recovery: `systemctl --user restart 'com.zhipu.zcode.server.*'`, then reconnect.
