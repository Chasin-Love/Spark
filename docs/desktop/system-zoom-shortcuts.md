# System Zoom Shortcuts

## Background

The desktop app previously removed the Spark custom UI zoom setting to stop a historical `localStorage` zoom factor from affecting the first screen. After the removal, the app menu no longer contains the Electron native page zoom roles either, so the usual system shortcuts `Cmd/Ctrl + +/-/0` cannot zoom the current window's content.

## Goals

- Restore the system-level page zoom shortcuts on desktop.
- Handle `Cmd/Ctrl + 0/+/-` through desktop commands, and limit the current window's page zoom level between `-3` (zoomed out) and `+5` (zoomed in).
- On macOS, after each zoom, synchronously adjust the vertical position of the native red/yellow/green buttons at the top left, and notify the renderer to inversely adjust the top overlay's left safe area; the traffic-light width itself does not change with page zoom, and the horizontal position keeps the system initial value for now.
- Only affects the current desktop window's page zoom; does not reintroduce a UI settings page, an account menu entry, a persisted zoom level or a dedicated platform API.

## Non-goals

- Does not restore the old three-level UI zoom preference.
- Does not read or write the historical `forge-zoom-level`.
- Does not change the Web / phone remote-control chain; the phone side still uses the browser's own zoom capability and the existing replayable restore boundary.

## Implementation

- `packages/shared/src/desktopMenu.ts` adds the Actual Size, Zoom In and Zoom Out desktop menu copy for the View menu.
- `packages/desktop/src/main/desktopApplicationMenu.ts` adds `CmdOrCtrl+0`, `CmdOrCtrl+Plus`, `CmdOrCtrl+-` accelerators to the View menu, and keeps a hidden `CmdOrCtrl+=` zoom-in fallback for keyboard layout compatibility.
- The View menu's Actual Size, Zoom In and Zoom Out set their disabled state by the currently focused window's zoom level: Actual Size is disabled at default size, Zoom In at the max `+5` level, Zoom Out at the min `-3` level; the hidden `CmdOrCtrl+=` fallback shares Zoom In's disabled state.
- `packages/desktop/src/main/desktopCommandHandlers.ts` uniformly handles `ResetZoom`, `ZoomIn`, `ZoomOut`, reading the current `zoomFactor` to compute the internal level, calling `webContents.setZoomFactor(1.1 ^ level)` and clamping the zoom level to `[-3, 5]`.
- Refresh the app menu after each zoom command; also refresh it when the main window regains focus, so the system menu does not keep a stale disabled state.
- `packages/desktop/src/main/desktopWindowButtonPosition.ts` reuses the macOS initial traffic-light position `{ x: 24, y: 25 }`; the horizontal `x` stays at `24` for now, while the vertical `y` computes its offset from the unified zoom factor `1.1 ^ level` times a `1.5` visual-follow gain, then sets `setWindowButtonPosition`; the top overlay receives `leftPaddingPx` as `96 / zoomFactor`. Windows does not adjust native button coordinates, but syncs `titleBarOverlay.height` to the current zoom level as `48 * zoomFactor`, keeping the minimize/maximize/close buttons at the top right following the zoom; the renderer uses the Window Controls Overlay `titlebar-area-*` CSS geometry as the source of truth for the right safe area, keeping `136 / zoomFactor` as the fallback when the environment variable is unavailable. The self-drawn caption button width is derived from the real safe area divided by the three native buttons, so zoom or DPI differences cannot push the dropdown button into the minimize button area. Linux does not compensate the native button area for now.
- `packages/desktop/src/main/desktopWindowChrome.ts` reads the current `zoomFactor` right after window creation and syncs the macOS traffic-light position; `packages/desktop/src/preload/index.ts` synchronously reads `webFrame.getZoomFactor()` before React takes over root, caching the top overlay safe area for `RootStartupLoading`'s first render while notifying main via `WindowControlsOverlayReady` to reset the traffic-light position early, avoiding waiting until the App page loads.
- `packages/desktop/test/desktopApplicationMenu.test.ts` verifies the View menu forwards the shortcuts to the controlled desktop commands; `packages/desktop/test/desktopCommandHandlers.test.ts` verifies the zoom upper and lower bounds.
