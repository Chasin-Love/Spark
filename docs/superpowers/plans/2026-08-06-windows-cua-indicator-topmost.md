# Windows CUA Indicator Bar Persistent Topmost Implementation Plan

## Goal

Fix the Windows CUA top indicator bar losing system-level topmost after being hidden once and reused, getting covered by foreground normal windows, while keeping no-focus-stealing, mouse pass-through and screenshot exclusion.

## Implementation Scope

- `packages/desktop/test/windowsCuaOperationIndicator.test.ts`
- `packages/desktop/src/main/windowsCuaOperationIndicator.ts`
- Do not modify the CUA lifecycle protocol, Host tracker, Renderer or `zcode-cua` helper.

## Implementation Steps

1. Add `setAlwaysOnTop` and `moveTop` to the window test double, asserting first show and reuse-after-hide both strictly execute `showInactive -> setAlwaysOnTop(true, "screen-saver") -> moveTop`.
2. Run the Windows CUA indicator unit tests first, confirming the new assertions fail because the current implementation does not call the topmost API.
3. Extract a unified show function that re-declares the `screen-saver` level and calls `moveTop()` after every `showInactive()`; record in a comment the root cause that Windows hidden transparent windows lose their native topmost state.
4. Re-run the target unit tests, confirming first show, reuse show and the existing show/hide/exception paths all pass.
5. Run `pnpm typecheck`, `pnpm lint` and `git diff --check`, then commit the implementation.
6. Set `SPARK_CUA_DEV_ROOT=C:\Users\dev\zcode-cua`, restart desktop dev, and hand it to the user for real foreground-window occlusion verification.

## Verification Focus

- The foreground app keeps focus and the indicator bar receives no mouse events.
- The second CUA turn reusing the same BrowserWindow still restores the highest app level.
- Normal windows, the taskbar and common fullscreen windows cannot cover the indicator bar.
- The UAC secure desktop, lock screen and exclusive fullscreen still follow Windows system limits.
