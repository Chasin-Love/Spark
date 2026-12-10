# QSpace Open With Support

Date: 2026-07-07

## Background

Spark's "打开方式" ("Open with") menu does not directly enumerate the macOS system Open With list; the desktop main process maintains a cross-platform external App candidate list, exposed to the UI via `platform.getInstalledEditors()`. Installed QSpace / QSpace Pro on macOS are not in the candidate list, so they never appear in the workspace header, file tree, message file links or preview open menus.

## Scope

- Add QSpace and QSpace Pro to the macOS external App candidates.
- As third-party file-manager Apps, QSpace / QSpace Pro sort near the front like Finder.
- The open action keeps reusing the existing `platform.openInEditor(editorId, path)` protocol; no new protocol fields.

## Non-goals

- Does not change the macOS default file manager, nor replace the existing "在 Finder 中打开" ("Open in Finder") copy and default semantics.
- Adds no local-App open capability on Web, mobile remote control or remote workspaces; a remote file tree still cannot hand remote paths to local QSpace.
- Does not change the `desktop-continuous` / `web-remote-replayable` realtime/session semantics.

## Implementation Constraints

- `QSpace.app` defaults to `/Applications/QSpace.app` and `QSpace Pro.app` to `/Applications/QSpace Pro.app`; opening uses the existing macOS `open -a <appPath> <path>` fallback chain.
- Icons keep reusing `getAppIconDataUrl()`, resolved from the app bundle's `Info.plist` and `.icns` resources.
- If the user has not installed a given QSpace version, `existsSync` filtering hides that entry; with both installed, two separate entries show.
