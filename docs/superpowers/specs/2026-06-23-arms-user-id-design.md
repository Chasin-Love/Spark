# ARMS RUM user.id injecting the login account userId - design

Date: 2026-06-23
Branch: feat/launch-to-input-telemetry

## Background and problem

The desktop app currently has two telemetry systems with completely different user dimensions:

1. **ARMS RUM (`@arms/rum-electron`, init in the electron main process)**: `armsRum.init(...)` (`appARMSBootstrap.ts`) **passes no `user`**, and neither does the renderer's `buildArmsBrowserInitConfig()` (`armsRumShared.ts`). So the "user" ARMS sees in the backend is only the SDK's auto-generated **anonymous session**. The only identity-related dimension is three places of `armsRum.setConfig("properties", { device_mid, ... })`, where `device_mid = sha256(app.getPath("userData")).slice(0, 32)` (`index.ts:353`) -- **one value per device, unrelated to the login account**.

2. **In-house telemetry core (`createTelemetryCore` from `@spark/shared` / `packages/services`, running in the forked host child process)**: uses the real account `userId`, sourced from `createTelemetryUserIdLoader` (`node.ts:453`), i.e. OAuth `loadUserProfile(activeProvider).id`.

**Conclusion**: ARMS monitoring currently has no account-level userId, only anonymous sessions plus the device-level `device_mid`. The goal is to inject the real account `userId` from system 2 into ARMS RUM's `user.id`.

## Key architecture facts

- The ARMS SDK initializes in the **electron main process**; the OAuth logout hook (`oauthService.onProviderLogout`) lives in the **forked host child process** (`utilityProcess`), so the main process's `armsRum` cannot reach the child process's logout event.
- But the **main process itself holds `appTelemetryCredentialService`** (`index.ts:220`) and can read the userId directly (`createTelemetryUserIdLoader` is built on it), with no cross-process call needed.
- The ARMS Electron SDK supports dynamic runtime updates: `armsRum.setConfig("user", { id })` (README L243-246; `IConfiguration.user?: { id?, name?, tags? }`, from `types/client.d.ts` in `@arms/rum-core`).
- At main-process init, autoInject passes `user:{ id: getUserId() }` into the renderer's browser SDK as well, so **changing only the one main-process spot covers both main-process and renderer reporting**, with no renderer/web change needed.

## Design decisions (aligned with the user)

- **Sync strategy: dynamic sync**. Set once best-effort at init; refresh when the login callback completes and on window focus, so login/logout/account switching all reflect into ARMS.
- **Logged-out fallback: backfill device_mid**. When `userId` is empty, use `device_mid` as `user.id`, guaranteeing every report carries a non-empty user dimension (device granularity); overwrite with the real account id after login.

## Plan

### New module: `packages/desktop/src/main/armsUserIdentity.ts`

Single responsibility: resolve "the ARMS user.id to report right now" and write it into the SDK, with dedup.

- `createArmsUserIdentitySync(deps)`, with dependency injection:
  - `loadUserId: () => Promise<string>` (reusing the main process's existing `createTelemetryUserIdLoader(appTelemetryCredentialService)`)
  - `deviceMid: string`
  - `setUser: (user: { id: string }) => void` (wraps `armsRum.setConfig("user", ...)` by default; tests can inject a stub)
- Exposes `refresh(): Promise<void>`:
  1. `const userId = (await loadUserId()) || deviceMid;` (backfills device_mid on an empty string)
  2. Compare with the last written id and **skip if unchanged** (avoiding a setConfig on every focus)
  3. On change, call `setUser({ id: userId })` and cache it
  - Internally serialize/ignore overlapping concurrent refreshes so a race cannot write back an old value (simple approach: in-flight flag + one final rerun).
- Fail-safe: when `loadUserId()` throws, treat as logged out (backfill device_mid), never rethrow, never affect startup.

### Wiring (`packages/desktop/src/main/index.ts`)

The main process already configures the three desktop telemetry spots after `await armsInitPromise` (L1221). Construct `armsUserIdentitySync` there (`loadUserId` reusing the existing L229 loader, `deviceMid` reusing L353):

1. **First set**: after `await armsInitPromise`, run `void armsUserIdentitySync.refresh()` (usually logged out at this point → lands device_mid).
2. **Immediate on login**: trigger `refresh()` next to the `OAuthCallbackHandled` listener of `desktopMainIpcRemote` (`desktopMainIpcRemote.ts:155`, the existing IPC signal that the login callback finished). Chosen over changing `appTelemetryRuntime` to shrink the public interface surface; concretely, inject an optional `onOAuthCallbackHandled` side callback into that module's options or pass the sync handle in directly, and append `void armsUserIdentitySync.refresh()` inside the existing handler.
3. **Logout/account-switch backstop**: piggyback on the existing `app.on("browser-window-focus", syncAppTelemetryInteractiveState)` (`index.ts:249`) -- append `void armsUserIdentitySync.refresh()` inside that handler. This covers the gap where the main process gets no immediate signal after a host-side logout (the refresh fires as soon as the user returns to the window).

### Not changed

- The host child process and the in-house telemetry core (their userId chain is unchanged).
- The three `setConfig("properties", { device_mid })` spots (kept as the device dimension, coexisting with user.id).
- The renderer `armsBrowserInit.ts` / `web` side (user.id is passed down automatically via autoInject).

## Tests

Unit tests for `armsUserIdentity` (vitest, stubbed dependencies, no real SDK):

- Logged out (`loadUserId` returns an empty string) → `setUser` receives `{ id: deviceMid }`.
- Logged in (`loadUserId` returns `"acc-123"`) → `setUser` receives `{ id: "acc-123" }`.
- Two refreshes in a row with the id unchanged → `setUser` is called only once (dedup).
- Login then logout (id: account → empty) → the second refresh backfills device_mid and triggers setConfig.
- `loadUserId` throws → treated as logged out (lands device_mid), nothing thrown.

- The wiring layer needs no new tests (it follows the existing telemetry integration path).

## Verification

- Root `pnpm typecheck` does not cover desktop main; per convention verify `packages/desktop` with a standalone `tsc -p` (see memory: typecheck coverage blind spots).
- `pnpm vitest run packages/desktop/test/armsUserIdentity.test.ts`。
