# After startup reconnect is cancelled, the SSH flight hangs forever and the device stays "connecting"

Status: done

Belongs to: [01 分诊记录](01-ticket-triage.md) (01 triage record). Ticket: ZCT-2112827425880723456. Line numbers follow `v3.16.2`.

## Symptoms

All 4 projects under one of a Windows user's SSH devices showed "connecting", with the detail card stuck at "Connect device · step 1/4 · elapsed 25 min 54 s". The user restarted 7 times that day (including reinstalling into a different directory) and it stuck every time. Manual connect and cancel both did nothing; only restarting the App helped.

## Confirmed mechanism

```text
启动重连 runStartupReconnectBatch（host/index.ts:4112-4128）
 └─ Promise.race([connect({signal}), 10s timer])（sourceServerConnectionManager.ts:434,451）
     └─ 10s 到：reject 外层 + abort（:462-465）            ← 只结束外层等待
         └─ abort → adapter.cancel → backend.dispose → client.end()（transportAdapter.ts:473-487；ssh-backend.ts:612-626）
             └─ ssh2 1.17.0：已收 banner（sawHeader=true）后 socket 关闭
                 ├─ 不 emit error（client.js:745-756 只在 !sawHeader 时报 “Connection lost before handshake”）
                 └─ 清掉 60s readyTimeout（client.js:806-818）
                     └─ ensureConnected 只监听 ready/error（ssh-backend.ts:198-199）→ 永不结束
 └─ flight 留在 connectFlights，只在 settle 后删除（:386-410）
     └─ 后续向导/项目行连接都 join：await existingFlight.promise（:371-372），无截止、不响应自己的取消
 └─ 设备状态停在 bootstrapping → 所有项目行“连接中”；计时从这次操作第一条日志起算
```

- Logs: 16:18:12 (+08:00) `startup reconnect timeout … transport=ssh phase=probe elapsedMs=10002` is the device's last related log entry; no state change ever followed (every state change produces a batch of `getSnapshot`, and none appeared after); the wizard connection at 16:18:31 joined in, and the 16:18:53 cancel only released the waiter. Not one `[ssh] client error` all afternoon (errors after dispose are swallowed, `ssh-backend.ts:106-110`).
- Reproduction (real v3.16.2 modules + ssh2 1.17.0 Server): auth delayed 30s, dispose at 2s → `probeSourceServer()` still hung after 75s; no cancel → the 60s handshake timeout fires normally; cancel after auth completes → ends normally.
- Spec: the r3 main spec §7.1 sets startup reconnect at 10s per node, one try only, entering `failed` after timeout with manual retry available to the user; the `transportAdapter.ts:478-479` comment also says "a later manual retry may create a new transport". The implementation matches neither.

## Unknown

- Why remote SSH auth exceeded 10s every time in the afternoon (morning manual connects succeeded at 8.3s and 16.9s). Needs the user's per-phase timings from `ssh -vvv`.

## Fix direction

1. `SSHBackend.ensureConnected`: reject when `close`/`end` arrives before auth completes; `dispose()` fails the pending connection immediately. This is the first failure point.
2. Manager: after startup timeout, wait for the flight to actually finish or remove it from `connectFlights`; joiners must honor their own signal and have a deadline.
3. The probe command itself has no deadline (a hung remote command after auth passes also waits forever); add a deadline.
4. UI: an info-level `canceled` tail must also count as a terminal state (`connectionLog.ts:63-69`, `RemoteConnectionConnectingStep.tsx:132-133`), otherwise the timer keeps running.
5. The 10s startup budget is short for slow-auth hosts; whether to adjust it is a product decision, out of scope for this fix.

## 3.16.3 status

At triage time (2026-10-22) the fix line was unfixed: `617231508b`, `b7d49b4904`, `9c555e6784` (requires the device already online), `b7d7ddd3c8` (never reached handshake), and `3f0aa63628` (copy only) all do not cover it; origin/staging and origin/main have the same code in this area. It has since been fixed on this branch; see the implementation record below.

## Verification requirements

- Unit tests: `ensureConnected` rejects on close after banner; after startup timeout the flight is removed and later connects create a new flight.
- E2E: a real sshd container delaying auth beyond 10s, covering "startup timeout → device failed → manual connect succeeds", checking the sidebar project rows and the detail card.

## Temporary workaround

Settings → Remote devices → turn off "auto-reconnect on startup" → restart Spark → connect manually (manual connect has a 60s readyTimeout).

## Implementation record (2026-10-22)

- Fix (`packages/server/src/remote/ssh-backend.ts`): `ensureConnected` registers a failure exit for the in-flight connection, and `dispose()` fails it immediately (reusing "SSH backend 已释放，无法重新建立连接" (SSH backend disposed, cannot re-establish the connection)) and detaches the ready/error listeners. The manager's existing catch/finally then writes back `failed` and removes the flight, and later manual connects start new attempts. The "ready arriving late after dispose" branch in the original `handleReady` became unreachable and was deleted too.
- Scope narrowed: ssh2's `close` event is not used to detect "disconnected by the server before auth completes". When the same ssh2 Client reconnects, the old connection's `close` can arrive late and cannot be told apart from the current attempt (the "same backend reconnects after disconnect" unit test regressed in practice). This path has no ticket evidence and stays as residual risk.
- Not done: whether to adjust the 10-second startup budget (product decision); a deadline for the probe command itself; UI timing for info-level `canceled`. All are unrelated to this ticket's trigger conditions.
- Verification:
  - Unit test `packages/server/test/sshBackend.test.ts` "when the backend is disposed mid-auth, the in-flight connection fails immediately": a real local ssh2 Server, disposed while auth hangs; before the fix it still hung after 3 seconds, after the fix it fails immediately.
  - E2E `conversation-session-ssh-remote-startup-reconnect-slow-auth` (pending, local Docker SSH linux/arm64, remote PAM delayed 50 seconds): with the fix, the device enters failed about 9.5 seconds after restart and clicking "retry" brings it online in about 1 second; with the fix reverted, it stays "connecting" for 25 seconds. Evidence run: see coverage matrix R3A-STARTUP-SLOW-AUTH.
