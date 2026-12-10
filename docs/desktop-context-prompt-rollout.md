# Desktop Context Prompt rollout decision chain and first-Host gate

> spec / trace document: how the server-side rollout (Desktop Context Prompt, short for Desktop SP / DSP) decides whether the Agent
> outputs the `::code-comment` directive; and the CR-01 fix for the "no effective path for the rollout decision at first Host creation" problem.

## 1. Background: what is the Desktop Context Prompt

The server delivers a single-feature rollout via `/api/v1/client/configs`: `data.configs.desktopContextPrompt.enabled`.
- `enabled: true`: the Agent starts with the **desktop surface**, and the system prompt injects the `::code-comment{...}` directive section
  (`apps/spark-cli/packages/core/src/context/sections/desktop.ts`); the assistant outputs inline code-comments.
- `enabled: false` or not delivered: the Agent starts with the **terminal surface**, skips that section, and outputs the ordinary terminal prompt.

## 2. Frozen chain (core facts)

Once the decision leaves desktop main, it is frozen by multiple process boundaries. The whole chain is as follows:

```
desktop main 进程
  └ createDesktopContextPromptRollout          ← 拉取 + 缓存裁决（TTL 1h，请求超时 3s）
        │  getSnapshot().enabled（live，随成功 refresh 更新）
        ▼
  └ resolveDesktopContextPromptEnabledForHost()  ← Host fork 时同步读快照
        ▼
  └ spawnHostProcess(env: SPARK_DESKTOP_CONTEXT_PROMPT_ENABLED="0"|"1")  ← 烤进子进程 env
        │  （desktopHostProcess.ts:291）
        ▼
Host 子进程（Local Host / Remote Host）
  └ services/node.ts:614-621 顶层 const 只读一次 env → desktopContextPromptEnabled
        ▼
  └ resolveZCodeAgentPresentationSurface({...})  ← 只在 Host 启动时算一次
        ▼
  └ SparkAgentProcessManager.presentationSurface（Host 生命周期内冻结）
        ▼
  └ spawn CLI: --surface desktop | （缺省）--surface terminal
        ▼
Agent 子进程（CLI）
  └ run.ts:192 normalizePresentationSurface → "zcode_desktop" | "terminal"
  └ zcode-protocol-entrypoint.ts:31 runtimeConfig.presentationSurface（进程内冻结）
  └ context/builder.ts:114 仅当 "zcode_desktop" 注入 desktop context section
```

**Two freeze points** determine that a running Host / Agent does not re-evaluate the rollout. Only a **newly forked Host** reads the
latest snapshot. So the decision's "reachability" depends entirely on: whether `getSnapshot()` is already the server truth when the Host forks.

## 3. The CR-01 problem: no effective path for the decision at first Host creation

### Root cause (design tension)

- Bypass constraint: the `index.ts` comment states clearly, "network requests must not block the Local/Remote Host". The bootstrap's
  `void rollout.refresh()` and the `void rollout.refresh()` inside `resolveDesktopContextPromptEnabledForHost()`
  are both **fire-and-forget**.
- Freeze constraint: the surface is frozen at Host/Agent startup (see section 2).

Combined, **an async success result has no reachable effective path for the already-created first Host/Agent**:

```
t=0      app.whenReady → void refresh()（发请求，≤3s，不 await）
t≈500ms  首个 Local Host dom-ready → resolveDesktopContextPromptEnabledForHost()
           ├ void refresh()（命中 inFlight，复用 t=0 的请求）
           └ return snapshot.enabled  ← 同步读 → false（请求尚未 resolve）
         spawnHostProcess(env="0")  ← 烤死
t≈1.8s   网络成功 enabled=true → snapshot 更新（但首 Host 已带 "0" 跑起来）
         → Host/Agent 冻结 → 整个应用会话继续用 terminal prompt，不产生 ::code-comment
```

Only when "the request resolves before the first Host fork" (fast network / cache hit) is the rollout hit; on a slow network the first session is sure to miss it,
and usually a new window or restart is needed to recover. A remote workspace that reuses that Local Host also inherits the wrong decision.

### 4. Fix: a bounded decision gate before first Host creation

Give the "success result" a **bounded effective path**: await one decision before the first Host fork, with failure/timeout still fail-open.

```
app.whenReady
  ├ void rollout.refresh()                  ← 预热（最早发请求，复用 inFlight）
  └ ensurePrimaryWindow → createWindow
        └ dom-ready handler（async）:
              … 同步 setup（cancel/gen/win32 show/oldChild 处理）不变 …
              if (awaitFirstHostSpawnDecision)            ← 新增：有界门
                  await awaitFirstHostSpawnDecision()     ≤2s，first-only 永久 latch
              spawnLocalHost()                            ← 此刻快照已是服务端裁决
```

### Key design points

1. **`rollout.awaitFirstDecision(timeoutMs)`**（`desktopContextPromptRollout.ts`）
   - `Promise.race([refresh(), setTimeout(timeoutMs)→snapshot])`。
   - Reuse `refresh()`'s TTL/inFlight dedup + internal 3s request timeout; both branches resolve (refresh already catches internally,
     timeout falls back to the current snapshot), never rejecting.
   - **Stateless**: the first-only latch is held by the caller (desktop main).

2. **`firstHostSpawnDecisionPromise` + `awaitFirstHostSpawnDecision()`**（`index.ts`）
   - A module-level permanent latch (not cleared after first creation). All forks after the first Host await an already-resolved promise, nearly 0ms.
   - Timeout `DESKTOP_FIRST_HOST_SPAWN_DECISION_TIMEOUT_MS = 2_000` (< the internal 3s request timeout, leaving a buffer).
   - Even if the first Host times out and falls back to `false`, once the background request finally succeeds `getSnapshot()` becomes true; a **later Host fork**
     (new window/reload) reads the live snapshot synchronously and hits it, with no need to re-arm the latch.

3. **Local path** (`desktopWindowLifecycle.ts`)
   - The dom-ready handler becomes `async`; inserted after the reattach early-return path and before `spawnLocalHost`
     `if (options.awaitFirstHostSpawnDecision) { await options.awaitFirstHostSpawnDecision(); }`。
   - **Use an `if` guard rather than `await cb?.()`**: when cb is absent **no await is triggered at all**, and the async handler runs to completion synchronously;
     existing callers and tests that inject no gate see zero regression.
   - The `spawnHostProcess` signature/return type is **unchanged**, and `spawnLocalHost` stays synchronous.

4. **Remote path** (`desktopRemoteSessions.ts`)
   - `createRemoteWorkspaceSession` (covering the three fork points SSH/WSL/Dedicated) and
     `createBotRemoteWorkspaceRuntimePort` (the 4th fork point, not via createRemoteWorkspaceSession)
     await the gate after the `appShutdownStarted` check.
   - **teardown re-check**: following the existing guard at `:1841`, "the window/app may tear down across an await", after the await point
     `appShutdownStarted` and `win.isDestroyed()` must be re-validated, throwing on a hit; forking outside the exit barrier is forbidden.
   - The `spawnHostProcess` signature/type is **unchanged**; the 4 fork points need no async conversion and no pool knock-on changes.

### Timeout / latency semantics

| Scenario | First Host latency |
|---|---|
| Fast network / cache hit (request < 500ms) | ~0ms (the gate already resolved before dom-ready) |
| Slow network (request > 2s) | at most +2s (fail-open continues with `false`) |
| All forks after the first Host | ~0ms (latch already resolved; reads the live snapshot) |

On a slow network the +2s is added before "first opening the workspace", not before the window shows. Confirmed as an acceptable trade-off.

## 5. Multi-end / boundary compatibility

- **Desktop**: the gate lives only in the desktop main process; Local and Remote(SSH/WSL/Docker) share the same first-only latch.
- **Web / mobile**: no host fork, unaffected. Mobile `/remote` connects through shared-host attachment to the Local/Remote Host that already exists on desktop,
  inheriting the decision made at that Host's creation; this is exactly the value of the gate guaranteeing "the first Host's decision is correct".
- **Web remote-control protection**: the gate pushes no session/task/stream state down into relay/main; it is only a one-time await inside the main process.
  It does not affect the `continuous` (desktop) and `replayable` (mobile) link boundaries.

## 6. Test coverage index

| File | Coverage |
|---|---|
| `packages/desktop/test/desktopContextPromptRollout.test.ts` | rollout parsing, TTL, inFlight dedup, 3s timeout; `awaitFirstDecision` slow response/timeout fallback/concurrency; **CR-01 integration-style** (slow response `enabled=true` + bounded await → synchronous snapshot read is the true value) |
| `packages/desktop/test/desktopWindowLifecycle.test.ts` | Local dom-ready → spawn flow; **no spawn before the gate resolves, spawn after it resolves** |
| `packages/desktop/test/desktopRemoteSessions.test.ts` | Remote fork points; **the gate blocks spawn, session completes after resolve**; **teardown during the gate await → re-check intercepts, no spawn** |

## 7. Related constants / environment variables

| Name | Location | Description |
|---|---|---|
| `SPARK_DESKTOP_CONTEXT_PROMPT_ENABLED_ENV` | `packages/shared/src/runtimeEnv.ts` | The Main→Host env name (`"0"`/`"1"`) |
| `DESKTOP_CONTEXT_PROMPT_REQUEST_TIMEOUT_MS` | `desktopContextPromptRollout.ts:9` | Single request timeout 3s |
| `DESKTOP_CONTEXT_PROMPT_CACHE_TTL_MS` | `desktopContextPromptRollout.ts:10` | Success cache TTL 1h |
| `DESKTOP_FIRST_HOST_SPAWN_DECISION_TIMEOUT_MS` | `packages/desktop/src/main/index.ts` | First-Host gate timeout 2s |
