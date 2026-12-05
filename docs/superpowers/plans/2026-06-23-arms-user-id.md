# ARMS RUM user.id: implementation plan for injecting the logged-in account userId

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Inject the desktop logged-in account `userId` into ARMS RUM's `user.id`, backfill `device_mid` when logged out, and sync dynamically on login/logout/account switch.

**Architecture:** Add a single-responsibility main-process module `armsUserIdentity.ts` that resolves "the user.id to report right now" through dependency injection (`loadUserId`, `deviceMid`, `setUser`) and writes it with dedup via `armsRum.setConfig("user", { id })`. Wire three trigger points in the `index.ts` main process: first time after ARMS init, a bypass next to the login IPC callback, and a window-focus fallback. Changing only the main process covers main + renderer (autoInject propagates user.id down).

**Tech Stack:** TypeScript, Electron main process, `@arms/rum-electron`, vitest.

## Global Constraints

- The ARMS SDK is initialized only in the electron main process; the OAuth logout hook runs in the forked host subprocess, whose events the main process cannot receive - dynamic sync can only rely on main-process-reachable signals (after init, login IPC, window focus).
- `armsRum.setConfig("user", { id })` is the runtime update entry; `user.id` is automatically propagated to the renderer via autoInject, **no renderer/web changes**.
- Do not change the host subprocess, the in-house telemetry core, or the three `setConfig("properties", { device_mid })` call sites.
- Root `pnpm typecheck` does not cover desktop main; `packages/desktop` needs its own tsc verification.
- In unit tests `@arms/rum-electron` is already aliased to `armsRumElectronStub` by `vitest.config.ts`; but this module is tested through the injected `setUser` dependency and does not rely on the SDK mock directly.
- Reuse existing variables: `createTelemetryUserIdLoader(appTelemetryCredentialService)` at `index.ts:229`, and `deviceMid` at `index.ts:353`.

---

### Task 1: armsUserIdentity module + unit tests

**Files:**
- Create: `packages/desktop/src/main/armsUserIdentity.ts`
- Test: `packages/desktop/test/armsUserIdentity.test.ts`

**Interfaces:**
- Consumes: none (pure dependency injection).
- Produces:
  - `interface ArmsUserIdentitySyncDeps { loadUserId: () => Promise<string>; deviceMid: string; setUser: (user: { id: string }) => void; }`
  - `interface ArmsUserIdentitySync { refresh: () => Promise<void>; }`
  - `function createArmsUserIdentitySync(deps: ArmsUserIdentitySyncDeps): ArmsUserIdentitySync`

- [ ] **Step 1: Write the failing test**

Create `packages/desktop/test/armsUserIdentity.test.ts`:

```typescript
import { describe, expect, it, vi } from "vitest";
import { createArmsUserIdentitySync } from "../src/main/armsUserIdentity.js";

const DEVICE_MID = "device-mid-abc";

describe("armsUserIdentity", () => {
  it("未登录时回填 device_mid 作为 user.id", async () => {
    const setUser = vi.fn();
    const sync = createArmsUserIdentitySync({
      loadUserId: async () => "",
      deviceMid: DEVICE_MID,
      setUser,
    });
    await sync.refresh();
    expect(setUser).toHaveBeenCalledTimes(1);
    expect(setUser).toHaveBeenCalledWith({ id: DEVICE_MID });
  });

  it("已登录时用账号 id 作为 user.id", async () => {
    const setUser = vi.fn();
    const sync = createArmsUserIdentitySync({
      loadUserId: async () => "acc-123",
      deviceMid: DEVICE_MID,
      setUser,
    });
    await sync.refresh();
    expect(setUser).toHaveBeenCalledWith({ id: "acc-123" });
  });

  it("id 未变化时去重，不重复 setUser", async () => {
    const setUser = vi.fn();
    const sync = createArmsUserIdentitySync({
      loadUserId: async () => "acc-123",
      deviceMid: DEVICE_MID,
      setUser,
    });
    await sync.refresh();
    await sync.refresh();
    expect(setUser).toHaveBeenCalledTimes(1);
  });

  it("登录后登出，回填 device_mid 并再次写入", async () => {
    const setUser = vi.fn();
    let current = "acc-123";
    const sync = createArmsUserIdentitySync({
      loadUserId: async () => current,
      deviceMid: DEVICE_MID,
      setUser,
    });
    await sync.refresh();
    current = "";
    await sync.refresh();
    expect(setUser).toHaveBeenCalledTimes(2);
    expect(setUser).toHaveBeenLastCalledWith({ id: DEVICE_MID });
  });

  it("loadUserId 抛错时按未登录处理，落 device_mid 且不抛", async () => {
    const setUser = vi.fn();
    const sync = createArmsUserIdentitySync({
      loadUserId: async () => {
        throw new Error("cred read failed");
      },
      deviceMid: DEVICE_MID,
      setUser,
    });
    await expect(sync.refresh()).resolves.toBeUndefined();
    expect(setUser).toHaveBeenCalledWith({ id: DEVICE_MID });
  });

  it("并发 refresh 不把旧值写回（末次值生效）", async () => {
    const setUser = vi.fn();
    const values = ["acc-1", "acc-2"];
    let i = 0;
    const sync = createArmsUserIdentitySync({
      loadUserId: async () => {
        const v = values[i] ?? "acc-2";
        i += 1;
        await new Promise((r) => setTimeout(r, v === "acc-1" ? 20 : 0));
        return v;
      },
      deviceMid: DEVICE_MID,
      setUser,
    });
    await Promise.all([sync.refresh(), sync.refresh()]);
    // 最终写入的 user.id 必须是 acc-2（末次），不能被慢的 acc-1 覆盖
    const lastCall = setUser.mock.calls.at(-1);
    expect(lastCall?.[0]).toEqual({ id: "acc-2" });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run packages/desktop/test/armsUserIdentity.test.ts`
Expected: FAIL - cannot resolve `../src/main/armsUserIdentity.js` / `createArmsUserIdentitySync is not a function`.

- [ ] **Step 3: Write minimal implementation**

Create `packages/desktop/src/main/armsUserIdentity.ts`:

```typescript
export interface ArmsUserIdentitySyncDeps {
  /** 读当前登录账号 id；未登录返回空串 */
  loadUserId: () => Promise<string>;
  /** 未登录兜底用的设备维度 id */
  deviceMid: string;
  /** 写入 ARMS user 配置（默认包装 armsRum.setConfig("user", ...)） */
  setUser: (user: { id: string }) => void;
}

export interface ArmsUserIdentitySync {
  /** 解析当前应上报的 user.id 并在变化时写入 ARMS（带去重、并发末次生效） */
  refresh: () => Promise<void>;
}

/**
 * 主进程 ARMS RUM 用户身份同步：登录账号 id 优先，未登录回填 device_mid。
 * 注入式依赖，便于单测；并发 refresh 以「末次解析值」为准，避免慢请求把旧值写回。
 */
export function createArmsUserIdentitySync(
  deps: ArmsUserIdentitySyncDeps,
): ArmsUserIdentitySync {
  let lastWrittenId: string | null = null;
  // 并发序号：refresh 解析完成后只有「最新一次」允许写入
  let latestTicket = 0;

  async function refresh(): Promise<void> {
    const ticket = ++latestTicket;
    let resolvedId: string;
    try {
      resolvedId = (await deps.loadUserId()) || deps.deviceMid;
    } catch {
      // 读凭据失败按未登录处理，保证 user.id 始终非空
      resolvedId = deps.deviceMid;
    }

    // 有更晚的 refresh 已发起，放弃本次写入，避免旧值覆盖新值
    if (ticket !== latestTicket) {
      return;
    }
    if (resolvedId === lastWrittenId) {
      return;
    }
    lastWrittenId = resolvedId;
    deps.setUser({ id: resolvedId });
  }

  return { refresh };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run packages/desktop/test/armsUserIdentity.test.ts`
Expected: PASS (all 6 cases pass).

- [ ] **Step 5: Commit**

```bash
git add packages/desktop/src/main/armsUserIdentity.ts packages/desktop/test/armsUserIdentity.test.ts
git commit -m "feat(desktop): armsUserIdentity 解析并去重写入 ARMS user.id"
```

---

### Task 2: index.ts wiring (first time + focus fallback)

**Files:**
- Modify: `packages/desktop/src/main/index.ts` (import area; construct sync after the `deviceMid` definition; append refresh inside `syncAppTelemetryInteractiveState`; first refresh after `await armsInitPromise`)

**Interfaces:**
- Consumes: Task 1's `createArmsUserIdentitySync`; the existing `createTelemetryUserIdLoader(appTelemetryCredentialService)`, `deviceMid`, `armsRum` (`appARMSBootstrap` uses the `@arms/rum-electron` default export).
- Produces: module-level `armsUserIdentitySync` (for Task 3 to call in the IPC callback bypass).

- [ ] **Step 1: confirm armsRum availability in index.ts**

Run: `grep -nE "^import armsRum|from \"@arms/rum-electron\"" packages/desktop/src/main/index.ts`
Expected: if there is no output, index.ts does not import armsRum directly yet, and Step 2 needs to add `import armsRum from "@arms/rum-electron";` (default export, consistent with `appARMSBootstrap.ts:1`).

- [ ] **Step 2: add the import and construct sync**

Add to the top import area of `packages/desktop/src/main/index.ts` (skip this line if Step 1 shows the armsRum import already exists):

```typescript
import armsRum from "@arms/rum-electron";
import { createArmsUserIdentitySync } from "./armsUserIdentity.js";
```

Add after `const deviceMid = createHash(...).slice(0, 32);` (around `index.ts:353-356`):

```typescript
const armsUserIdentitySync = createArmsUserIdentitySync({
  loadUserId: createTelemetryUserIdLoader(appTelemetryCredentialService),
  deviceMid,
  setUser: (user) => armsRum.setConfig("user", user),
});
```

- [ ] **Step 3: append a fallback refresh inside the focus handler**

Change `syncAppTelemetryInteractiveState` (`index.ts:241-247`) to:

```typescript
function syncAppTelemetryInteractiveState(): void {
  appTelemetryRuntime.setInteractive(
    BrowserWindow.getAllWindows().some(
      (win) => !win.isDestroyed() && win.isVisible() && win.isFocused(),
    ),
  );
  // 登出/切号发生在 host 子进程，主进程无即时信号；窗口聚焦时兜底刷新 ARMS user.id
  void armsUserIdentitySync.refresh();
}
```

- [ ] **Step 4: first refresh after ARMS init**

Add after `await armsInitPromise;` (`index.ts:1221`) and before `configureDesktopStabilityTelemetry({`:

```typescript
  // ARMS init 完成后首次写入 user.id（通常未登录 → 落 device_mid）
  void armsUserIdentitySync.refresh();
```

- [ ] **Step 5: typecheck**

Run: `cd packages/desktop && pnpm exec tsc -p tsconfig.main.json --noEmit`
(If that tsconfig name does not exist, first `ls packages/desktop/tsconfig*.json` and pick the one covering `src/main`; desktop main uses the node-side tsconfig.)
Expected: no errors.

- [ ] **Step 6: Commit**

```bash
git add packages/desktop/src/main/index.ts
git commit -m "feat(desktop): ARMS init 后与窗口聚焦时同步 user.id"
```

---

### Task 3: immediate refresh on login callback (IPC bypass)

**Files:**
- Modify: `packages/desktop/src/main/desktopMainIpcRemote.ts` (add an optional callback to `registerRemoteIpcHandlers` options; trigger inside the `OAuthCallbackHandled` listener)
- Modify: `packages/desktop/src/main/index.ts` (pass the callback at the call site)

**Interfaces:**
- Consumes: Task 2's `armsUserIdentitySync.refresh`.
- Produces: `registerRemoteIpcHandlers` options gain `onOAuthCallbackHandledSideEffect?: () => void`.

- [ ] **Step 1: add the optional callback to the options type**

In the `registerRemoteIpcHandlers(options: { ... })` type in `desktopMainIpcRemote.ts`, add one line after the `appTelemetryRuntime` field:

```typescript
  /** OAuth 回调处理完成后的额外副作用（如刷新 ARMS user.id）；不影响既有 runtime 流程 */
  onOAuthCallbackHandledSideEffect?: () => void;
```

- [ ] **Step 2: trigger the side effect inside the listener**

Change the `OAuthCallbackHandled` listener (`desktopMainIpcRemote.ts:157-159`) to:

```typescript
  ipcMain.on(PlatformChannels.OAuthCallbackHandled, (event) => {
    options.appTelemetryRuntime.onOAuthCallbackHandled({ rendererId: event.sender.id });
    options.onOAuthCallbackHandledSideEffect?.();
  });
```

- [ ] **Step 3: pass the callback at the call site**

In the `registerRemoteIpcHandlers({ ... })` call in `index.ts` (`index.ts:1199`), add one line after `appTelemetryRuntime,`:

```typescript
    onOAuthCallbackHandledSideEffect: () => {
      void armsUserIdentitySync.refresh();
    },
```

- [ ] **Step 4: typecheck**

Run: `cd packages/desktop && pnpm exec tsc -p tsconfig.main.json --noEmit`
Expected: no errors.

- [ ] **Step 5: run existing IPC/telemetry tests to confirm no regression**

Run: `pnpm vitest run packages/desktop/test/armsUserIdentity.test.ts packages/desktop/test/desktopNetworkTelemetry.test.ts`
Expected: PASS。

- [ ] **Step 6: Commit**

```bash
git add packages/desktop/src/main/desktopMainIpcRemote.ts packages/desktop/src/main/index.ts
git commit -m "feat(desktop): 登录回调完成后即时刷新 ARMS user.id"
```

---

### Task 4: full verification

**Files:** no changes (verification only).

- [ ] **Step 1: run the new module's unit tests**

Run: `pnpm vitest run packages/desktop/test/armsUserIdentity.test.ts`
Expected: PASS。

- [ ] **Step 2: desktop main typecheck**

Run: `cd packages/desktop && pnpm exec tsc -p tsconfig.main.json --noEmit`
Expected: no errors.

- [ ] **Step 3: root typecheck (confirm shared types are not broken)**

Run: `pnpm typecheck`
Expected: no errors.

- [ ] **Step 4: (optional) smoke note**

After dev startup, the ARMS console should show `user.id` = the account id for a logged-in session, and `device_mid` for a logged-out session. No automated assertion; record it as a manual verification item.

---

## Self-Review

**1. Spec coverage：**
- New module `armsUserIdentity.ts` + dedup → Task 1 done
- Three trigger points (after init / focus fallback / login IPC bypass) → Task 2 (init+focus), Task 3 (IPC) done
- Logged-out device_mid backfill, exception fallback → Task 1 tests and implementation done
- Only main process changed, no host/property/renderer/web changes → changed files are only `armsUserIdentity.ts`/`index.ts`/`desktopMainIpcRemote.ts` done
- 5 unit test scenarios → covered by Task 1 (including last-write-wins on concurrency, beyond the spec but consistent with the implementation's concurrency constraint) done
- Verification (desktop standalone tsc + vitest) → Task 4 done

**2. Placeholder scan:** no TBD/TODO; the tsconfig name has an `ls` fallback confirmation step (Task 2 Step 5), which is an explicit branch, not a placeholder. Whether to add the armsRum import is decided by the Step 1 grep, not a placeholder.

**3. Type consistency:** `createArmsUserIdentitySync` / `ArmsUserIdentitySyncDeps` (`loadUserId`/`deviceMid`/`setUser`) / `ArmsUserIdentitySync.refresh` are defined in Task 1 and referenced consistently in Task 2/3; `onOAuthCallbackHandledSideEffect` is defined in Task 3 Step 1 and used in Step 3, with a consistent name.
