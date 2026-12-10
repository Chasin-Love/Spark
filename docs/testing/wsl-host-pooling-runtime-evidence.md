# WSL Host Pooling Runtime Verification Evidence

## Verification Scope

- Date: 2026-07-20 (Asia/Shanghai)
- Branch: `fix/wsl-remote-process-cleanup`
- Commit under test: `8a9f553abfcdc53ddb514fce372b118428a2a84b`
- Platform: Windows + WSL2 `Ubuntu`, Linux user `dev`
- App version: `3.4.0`
- Electron：`41.0.3`
- remote resource: intranet CDN `http://intranet.example.invalid:12345/forge/@electron/release/v3.4.0/`
- Startup variables: `SPARK_DEV_REMOTE_ASSET_USE_CDN=1`, with
  `SPARK_REMOTE_ASSET_CDN_BASE_URL` pointing at the intranet root above.

This verification used `packages/desktop/out` rebuilt from the current branch, and the renderer Chromium parameters include
`--app-path="E:\GitProject\z-code\z-code\packages\desktop"`. The already-installed old Spark was not used.

## Automated Verification

Calling the repo-local binary directly, avoiding the pnpm wrapper triggering install in the offline environment:

```text
vitest desktop affected: 6 files, 54 tests passed
vitest server affected: 5 files, 46 tests passed
vitest services affected: 1 file, 79 tests passed
vitest shared validation: 1 file, 25 tests passed
tsc -b ...: exit 0
oxlint: 0 errors, 52 existing warnings
```

It covered release during connection establishment, Host shutdown phase, window-level pool, 60-second fake timer, running task
blocking release, mobile attachment owner, Docker dedicated, WSL discovery cache, remote asset installer,
WSL backend and stdio lifecycle.

## How It Ran

The desktop app started from the current branch, calling the preload bridge through CDP on the dev fixed port `9229`:

```js
window.forge.connectRemote(
  { kind: "wsl", distro: "Ubuntu" },
  requestId,
  { workspacePath, workspaceIdentity },
);
```

Process sampling used:

```powershell
Get-CimInstance Win32_Process
wsl.exe -d Ubuntu -- bash -lc "ps -eo pid,ppid,rss,lstart,args"
```

## Shared Results

### One Workspace

The first connection succeeded; the logical session is
`80b8b530-d2ca-447a-9966-9d3472f76dae`：

| Layer | PID | RSS | Start time | Note |
| --- | ---: | ---: | --- | --- |
| Windows remote UtilityProcess Host | 24868 | not sampled separately | 17:26:13 | first WSL workspace created |
| WSL `forge-server` | 1083 | 192188 KiB | 17:26:24 | the only server |

### Two Workspaces

The second logical session is `ba41c70a-8a04-46dc-a193-aeaa9062d8f0`. After connecting, the Windows remote
Host is still PID `24868`, the WSL `forge-server` is still PID `1083`, and the server count is `1`.

### Five Concurrent Workspaces

After cleaning up the previous round, the App restarted and ran five concurrent connections with the same distro/user and different workspace identities:

```text
elapsedMs=9985
success=5/5
remoteSessionId:
  6de57d48-38ea-4c13-b1cc-2ec5c8d0b180
  9987c0cf-6aa2-4462-9fa0-a66cd96a5616
  e386ab31-8ca7-4db7-ab05-693e42ea9bde
  60557e34-c818-4d4c-943b-a324b4a0d83a
  0e03e8c0-213f-4966-a119-0a4ebfcf6808
```

| Layer | PID | PPID | RSS | Count |
| --- | ---: | ---: | ---: | ---: |
| Windows remote UtilityProcess Host | 24708 | 3596 | not sampled separately | 1 |
| Windows `wsl.exe` launcher | 26684 | 24708 | not sampled separately | 1 launcher chain |
| WSL `forge-server` | 1106 | 1105 | 198232 KiB | 1 |

After releasing the 4th and 5th logical sessions and keeping three workspaces, the Host PID is still `24708`, the server PID
is still `1106`, and the server count is still `1`; RSS was `167216 KiB` at the time.

Conclusion: 1, 3 or 5 logical workspaces in the same window, same distro and same user all reuse one Windows Host and
one WSL `forge-server`. Later attaches created no more servers.

## Reclaim Timing

### Single-Workspace Detach

After closing the first logical session, the second session still holds ownership: Host PID `24868` and server PID
`1083` both stay, and the shared connection is not killed by mistake.

### Last Owner and Idle TTL

After closing the last logical session:

```text
T+2s: Host PID 24868 present; server PID 1083 present
约 60s 边界后: Host PID 24868 absent; forge-server-count=0
```

Command sampling and WSL startup itself have several seconds of scheduling overhead, so runtime only records the "about 60 seconds boundary"; the exact
`60_000ms` is asserted by the fake timer in `remoteWslHostPool.test.ts`.

### App Exit Overrides TTL

After reconnecting one workspace:

| Resource | PID before exit | About 4.0s after normal close |
| --- | ---: | --- |
| Windows remote Host | 25468 | absent |
| WSL `forge-server` | 1122 | count 0 |

After the main window called `CloseMainWindow()`, the main process exited in `741ms`; from initiating close to the final PID check was
`4024ms`. In the second round, closing again with three workspace owners remaining, main exited in `396ms`, and at the `3641ms`
check Host PID `24708` and server PID `1106` had also already disappeared.

Conclusion: really closing the whole App skips the 60-second idle TTL and enters bounded reclaim immediately.

## Uncovered and Boundaries

- This run started no actual task, so no workspace Agent/MCP PID was produced; running-task draining is verified by unit tests.
- No update installation was actually executed; only the app/window shutdown manager path shared with updates and the App-exit runtime state were verified.
- No real device connection of mobile replayable was run; the mobile attachment owner boundary is covered by desktop manager tests.
- Docker was not in this WSL PID measurement; code and tests confirm it still goes through dedicated `InitRemoteWorkspace`, and this change adds
  no shared pool for Docker.
- `wsl --terminate` and `wsl --shutdown` are not called; after verification the distro keeps running, and only Spark-owned servers
  are reclaimed.
