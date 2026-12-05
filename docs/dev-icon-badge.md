# Dev build app icon badge

## Background

When the dev build (`pnpm dev:desktop`) and the release Spark run locally at the same time, their two Dock icons are identical and cannot be told apart.

## Plan

When running unpackaged (`!app.isPackaged`), the main process overlays a blue diagonal "DEV" ribbon at the top-left of the app icon during startup:

- Rendering: `renderDevBadgeIcon()` in `packages/desktop/src/main/devIconBadge.ts`
  - reads `build/icon.png` (`icon_windows.png` on Windows)
  - composites directly with `sharp`: `buildDevRibbonSvg(size)` generates a blue-background white-text "DEV" ribbon SVG rotated -45°, with geometry scaled proportionally to the icon size
  - the ribbon thickness uses `19.9%` of the icon size and the text `15.2%`, about `20%` larger overall than the previous version
  - the rotation center sits at `24%` of the icon size; after the ribbon is enlarged it shifts down-right in sync, keeping a more visible black area of the original image at the top-left corner
  - the ribbon is first `composite`d onto the original, then the original itself is used as a `dest-in` mask, so the ribbon is clipped along the icon's rounded-corner outline without overflowing into the transparent corners
  - the resulting PNG is converted to `nativeImage`, all in memory, never written to disk
  - any step failing logs a warn and returns `null`, falling back to the original icon without affecting startup
  - the early implementation used a hidden offscreen `BrowserWindow` + canvas rendering (dependent on window lifecycle/polling/timeouts, slower and fragile); desktop already depends on `sharp` directly, and pure image compositing is leaner and more reliable
- Application points (`packages/desktop/src/main/index.ts`):
  - macOS Dock: `applyAppIcon(devBadgeIcon ?? iconPath)` (`applyAppIcon` already supports passing a `NativeImage` directly)
  - Windows/Linux window icon: the main window is created via `createWindowInstance()` → `createWindow()` → `createBrowserWindow()`; the `iconPath` parameter has been widened to `string | NativeImage`, and dev passes `devBadgeIcon ?? iconPath`, so the taskbar/title bar show the DEV badge; the update status window uses the badged icon too
- Packaged builds never take this path; the icon is unchanged.

## Tests

- `packages/desktop/test/devIconBadge.test.ts`: the ribbon SVG contract (diagonal rotation, blue background, proportional sizing, top-left positioning); `renderDevBadgeIcon` success, read failure and empty-image fallback paths
- `packages/desktop/test/desktopWindowChrome.test.ts`: `applyAppIcon` uses the passed `NativeImage` directly; `createBrowserWindow` passes the `NativeImage` icon through to `BrowserWindow.icon` (regression guard for the Windows/Linux main window badge)
