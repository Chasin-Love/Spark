# Sidebar Zoom Menu

## Background

Desktop already supports page zoom through the View menu and `Cmd/Ctrl + +/-/0`, with internal levels `[-3, 5]` and a per-level factor of `1.1 ^ level`. The sidebar avatar menu previously removed the old `forge-zoom-level` localStorage preference; the lightweight menu later restored only reuses the current window system zoom commands, so after the user adjusts through the menu or shortcuts, the next restart goes back to the default size.

## Goals

- Show an `Interface zoom` submenu in the desktop sidebar avatar menu, expanding to the three commands `Zoom In`, `Zoom Out`, `Actual Size`.
- The menu items run the existing `DesktopCommandIds.ZoomIn` / `ZoomOut` / `ResetZoom`, saving the resulting desktop zoom level as `AppSettings.desktopZoomLevel` on success.
- When the main window is created, the main process reads the saved level and applies it to `BrowserWindow.webContents` first, so the first screen, the macOS traffic-light position and the Windows title bar control area all use the same zoom source of truth.
- The menu disabled states match the View menu: the max `+5` level disables `Zoom In`, the min `-3` level disables `Zoom Out`, and the default level disables `Actual Size`.
- The renderer reads and subscribes to the current desktop zoom level through the platform capability, so the sidebar menu state stays in sync after shortcuts or the top menu trigger it.

## Non-goals

- No changes to the Web / phone browsers' own zoom capabilities.
- No changes to the Web remote-control replayable restore chain, and no zoom state added to the remote-control chain.
- The old settings page Interface zoom preference and `forge-zoom-level` localStorage reads/writes are not restored.
- The phone Web remote-control replayable restore semantics do not spread into the desktop continuous main chain; the zoom preference only affects the desktop BrowserWindow.

## Implementation

- `packages/shared/src/platform.ts` defines `DesktopZoomState` and `IPlatformService`'s desktop zoom read/subscribe capability.
- `packages/shared/src/channels.ts` adds the `GetDesktopZoomLevel` and `DesktopZoomLevelChanged` platform channels.
- `packages/shared/src/protocol.ts` and `packages/shared/src/validationAppSettings.ts` add `desktopZoomLevel`, tolerating old configs that lack it and accepting persisted levels within `[-3, 5]`.
- desktop main sends the latest level to the corresponding window after a zoom command succeeds, writes it to `setting.json`, and keeps refreshing the native View menu disabled states.
- desktop main reads `AppSettings.desktopZoomLevel` at startup, passing it into the window creation flow as `initialDesktopZoomLevel` when creating a window.
- desktop preload caches the latest level, providing `getDesktopZoomLevel` / `onDesktopZoomLevelChanged`.
- `WorkspaceSidebarFooter` shows the `Interface zoom` submenu only when `isDesktop`, reusing the existing View menu command copy; the avatar menu restores the original display preference order: `Language`, `App theme`, `Interface zoom`.
- The desktop system View menu's visible zoom item order matches the sidebar submenu: `Zoom In`, `Zoom Out`, `Actual Size`.

## Verification

- Unit tests cover writing `desktopZoomLevel` after a zoom command succeeds, and applying the persisted zoom first when a window is created.
- `pnpm typecheck`
- `pnpm lint`
