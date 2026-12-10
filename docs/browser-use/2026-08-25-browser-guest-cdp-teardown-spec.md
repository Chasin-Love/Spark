# Browser Use guest CDP teardown and destruction-order spec

> Status: implementing
> Scope: the Browser / Browser Use `<webview>` guest of Desktop `desktop-continuous`.
> Out of scope: the standalone recovery semantics of mobile `web-remote-replayable`, and session/stream business state in relay/main.

## 1. Background and Root Cause

In the `v3.9.1` build from ticket `ZCT-2092076135526567936`, during continuous Playwright/CDP automation the
Spark main process hit a native access violation. The pre-crash logs showed both:

```text
detachGuest cdp message cleanup failed ... Object has been destroyed
detachGuest cdp still attached on destroyed guest ...
```

This shows the guest WebContents was already destroyed while the native DevTools session had not yet actively detached; in-flight CDP notifications then
accessed the destructed `client_`, triggering a UAF on the Electron/Chromium side. Once the `destroyed` event has arrived, calling
`debugger.detach()` is already too late and cannot serve as a safe fallback.

## 2. Goals and Non-Goals

### 2.1 Goals

- Every destroy, replace and generation-change path of a guest must first go through main's CDP teardown handshake.
- After teardown starts, new CDP dispatch is rejected, and old guest commands cannot be sent to the replacement guest.
- The renderer may unmount or replace the `<webview>` only after main confirms CDP is disconnected.
- On teardown failure, fail closed: keep the old guest or enter an explicit error state; do not keep opening the known native UAF window.
- Record `tabId`, `guestId`, `guestGeneration`, teardown reason, pending CDP count and result, for correlation with minidumps.

### 2.2 Non-Goals

- Do not bring the snapshot/queue recovery semantics of mobile `web-remote-replayable` into the desktop continuous main chain.
- Do not mask the native lifecycle problem by lowering Playwright frequency, increasing timeouts or trimming model return values.
- Do not attempt to "remedy" native detach after `destroyed`; that event is only used for cleanup and anomaly logging.

## 3. Lifecycle State Machine

```text
attached(generation=N)
        |
        | acquire CDP lease / pendingCommands++
        v
  command dispatch
        |
        +-----------------------------+
        |                             |
        v                             v
 beginGuestTeardown(reason)      command settled
        |
        ├─ state = detaching
        ├─ reject new command dispatch
        ├─ abort tab-scoped running requests
        ├─ wait pending commands to settle (bounded)
        ├─ debugger.detach() and confirm detached
        └─ resolve detached ACK
                        |
                        v
             renderer replaces/unmounts <webview>
                        |
                        v
                 destroyed → cleanup only
```

Teardown of the same tab must be single-flight; the old guest's generation and the new guest's generation must not be reused.

## 4. Implementation Contract

### 4.1 Main-side guest teardown

`BrowserGuestManager` adds teardown state, generation, teardown promise and pending CDP count for each `ManagedTab`.
All the following entry points uniformly call `beginGuestTeardown`:

- `render-process-gone`
- explicit ACK before the renderer replaces the `<webview>`
- close tab / close window / close session
- residency eviction / suspend
- scope mismatch / guest rebind
- guest recovery

`detachGuest` only handles state cleanup; if it observes `destroyed + cdpAttached`, it must keep a severe-anomaly record and must not
treat it as a successful native detach.

### 4.2 CDP command lease

`toControlledView().cdp.send()` must not call `guest.debugger.sendCommand()` directly. It must:

1. validate the current guest, generation and lifecycle state;
2. increment the pending CDP count and register a finally close-out;
3. reject new commands after teardown;
4. old commands may only act on the original guest and must not be sent across generations.

### 4.3 Renderer handshake

Any state change of `UnifiedBrowserView` that could make the `<webview>` disappear must wait for:

```text
renderer request replacement
        → main beginGuestTeardown
        → main confirms debugger.detach
        → detached=true ACK
        → setWebviewGeneration / unmount
```

On ACK failure, `webviewGeneration` must not be incremented and the old node must not be unmounted directly.

### 4.4 Scope/rebind

Follow `2026-08-23-browser-guest-scope-recovery-spec.md`: tabs freeze the owner scope, attach returns a typed result,
scope mismatch uses single-flight, bounded rebind; a rejected incoming guest must be cleaned up, avoiding orphan WebContents participating in the later
CDP lifecycle.

## 5. Acceptance Criteria

### 5.1 Unit Tests

- After teardown starts, new commands return `stale_guest` or `backend_unavailable` without calling debugger.
- Concurrent teardown executes `debugger.detach()` only once.
- Teardown during a pending CDP command can cancel or wait bounded, and eventually closes out the count.
- After guest A is replaced by guest B, old commands are not dispatched to B.
- `destroyed + cdpAttached` is marked as an anomaly, not recorded as a normal detach.

### 5.2 Electron Windows Regression

- All three paths - forceful crash / replacement / direct webview unmount - detach before destroyed.
- 1000 consecutive Playwright locators, DOM snapshots and tab switches produce no new native dump.
- The logs no longer show `cdp still attached on destroyed guest`.
- On teardown failure the UI fails closed, with no main-process crash.
- The desktop continuous chain does not change the mobile replayable chain's recovery boundary.

## 6. Implementation Order

1. First add `BrowserGuestManager` lifecycle/lease/teardown unit tests.
2. Implement main-side single-flight teardown and the CDP send wrapper.
3. Wire the renderer replacement and other destroy entry points into the ACK.
4. Add the Electron Windows real guest replacement regression.
5. Enter release verification only after the affected tests, `pnpm typecheck` and `pnpm lint` pass.
