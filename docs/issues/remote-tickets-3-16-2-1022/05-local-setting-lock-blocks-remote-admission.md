# Local settings lock cannot be reclaimed, remote connection admission fails and is misreported as "connection timeout"

Status: needs-info

Belongs to: [01 triage record](01-ticket-triage.md). Ticket: ZCT-2113066013935316992. Line numbers follow `v3.16.2`.

## Symptom

A Windows user connecting to an SSH device got `Timed out after 8018ms waiting for the Forge file lock` 4 times at about 8s each, with the UI showing "connection timeout" and the stage label stuck at probe. In the same session `setting.update` also timed out on the lock at 8s, and `getSnapshot` took about 8s twice. The previous session connected on the same path in 136ms.

## Confirmed failure mechanism

```text
SSH new connection → connectSourceServerTarget (host/index.ts:1970)
 └─ manager.connect，membershipIntent ?? "add"（sourceServerConnectionManager.ts:348）
     └─ admitConnection（:826-831）→ intent=add → service.saveHost（remote-projects/connection-membership.ts）
         └─ SQLite writes hosts → await changed() (remote-projects/index.ts:162-181)
             └─ publishProjectChange → settingService.update({})（services/src/node.ts:2162-2166）
                 └─ withAtomicFileLock(~/.spark/v2/setting.json)（setting/settingService.ts:228）
                     └─ acquireFileLock waits up to 8s (fs/atomicFileUtils.ts:10) → owner PID judged "alive" → timeout
 └─ message contains "Timed out" → remote-connection-timeout → UI "connection timeout"; the stage label stays at the default probe
```

- The lock is the local Windows `%USERPROFILE%\.spark\v2\setting.json.lock` (a directory lock). It is not a remote lock; the remote device plays no part.
- The liveness check only looks at the PID: `shared/src/node/atomicFileLock.ts:55-62` (only `ESRCH` counts as exited), `:72-88` (lock age only applies to locks without a PID). On Windows, a reused PID or a process that cannot be opened (`EPERM`) is treated as alive, so the lock is never reclaimed.
- Release failures are silently swallowed (`atomicFileLock.ts:218-224`).
- Probe (real v3.16.2 `acquireFileLock`): owner PID exited → reclaimed in 2ms; owner PID alive or `EPERM` → 8002ms timeout, with message and cause `EEXIST` matching the user's. Limitation: `EPERM` was simulated on macOS, never run on Windows.

## Unknown

The lock holder (the current materials cannot distinguish):

- H1: a leftover lock from the previous session, whose PID was reused or cannot be opened on Windows.
- H2: the current Main/Host acquired the lock and failed to release it (e.g. an antivirus or indexer holding it makes `rmdir` fail, and the failure is swallowed).

## Design defects (confirm before changing)

1. Lock liveness relies on the PID alone, with no process identity or lease (the remote `7c9139f8b0` already solved the same class of problem with boot_id + starttime; Windows could use process creation time), or set an age cap on PID-bearing locks too.
2. Release failures are not logged.
3. Connection admission depends on the "legacy-field settings projection" write: SQLite already committed, yet a projection failure fails the whole connection. SQLite is the single source of truth; whether a projection failure should degrade to a warning with retry needs confirmation.
4. A local lock timeout should not be classified as `remote-connection-timeout`, and the stage label should not stay at probe.

## 3.16.3 status

Not fixed. `v3.16.2..HEAD` did not touch `atomicFileLock.ts`, `settingService.ts`, `atomicFileUtils.ts`, `remote-projects` or `connectionErrors`; `e69dc8d551` and `7c9139f8b0` fixed the remote server-cli locks.

## To collect (do not delete the lock yet)

```powershell
Get-ChildItem -Force "$env:USERPROFILE\.spark\v2\setting.json.lock"
Get-Content "$env:USERPROFILE\.spark\v2\setting.json.lock\owner-*.json"   # pid、createdAt
Get-Process -Id <pid>; tasklist /FI "PID eq <pid>" /V; Get-Process Spark
echo $env:HOME
```

If the PID is not the current Spark or started later than createdAt → H1; if the PID equals the current Main/Host and createdAt is later than this launch → H2. Also ask whether restarting Spark recovers it.

Temporary workaround: fully quit Spark from the tray, confirm no Forge.exe remains, delete the `setting.json.lock` directory, then start again. <!-- spark-brand-keep: incident record: machine ran the old build -->
