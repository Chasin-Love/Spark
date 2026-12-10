# Interface Zoom Removal

## Background

Spark once offered three UI zoom levels: small, normal, large. Entries included desktop View menu shortcuts, the settings page and the sidebar account menu, persisting the current window zoom through `localStorage` and Electron `webFrame` / `webContents`.

## Goal

- Remove the user-visible UI zoom feature.
- Remove the logic restoring `forge-zoom-level` at startup, so historical zoom factors stop affecting first paint.
- Remove Actual Size / Zoom In / Zoom Out and their shortcuts from the desktop View menu.
- Remove the UI zoom entries from the UI settings page and account menu.
- Remove the APIs in platform/preload/web fallback dedicated to UI zoom.

## Non-Goals

- Do not remove the macOS window green button's zoom/maximize/fullscreen behavior.
- Do not remove zoom with its own semantics in business canvases, graphs, PDF, documents or animation components.
- Do not actively migrate or clean the historical `forge-zoom-level` key in users' `localStorage`; it lapses naturally once code stops reading it.

## Impact Surface

- Desktop: the app menu no longer registers UI zoom shortcuts, and the main process no longer handles the `resetZoom` / `zoomIn` / `zoomOut` desktop commands.
- Web/mobile: these were only no-op fallbacks, so removal does not change the remote-control links.
- UI layer: the settings page and sidebar account menu no longer show UI zoom.

## Follow-up Addition

- `docs/desktop/system-zoom-shortcuts.md` restores controlled system page-zoom shortcuts. It only provides `Cmd/Ctrl + +/-/0` current-window zoom, limited to 5 steps above and below the default size, without restoring the old persisted UI zoom setting or UI entries.
