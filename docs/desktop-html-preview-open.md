# Local HTML Preview External Open

## Goal

The desktop local HTML preview card's "在浏览器中打开" ("Open in browser") must hand the file path straight to the OS default app, and on failure report to the user and log to the main process. Plain `http`/`https` links keep opening via the system browser URL; Web and remote workspaces keep existing behavior. The built-in browser toolbar's "在默认浏览器中打开" ("Open in default browser") follows the same constraint for local pages.

## Behavior Constraints

- Local desktop HTML cards keep the absolute file path; the menu action calls the path-open API, never handing a `file://` URL to `shell.openExternal`.
- The main-process `openExternal` IPC uniformly routes `file:` URLs: after `fileURLToPath` decoding (including percent-encoded Chinese and spaces, with hash/query stripped) it calls `shell.openPath`; this covers entries like the built-in browser toolbar that take a percent-encoded file URL from `webview.getURL()`. When conversion fails, log to the main process; do not fall back to `shell.openExternal`。
- The path-open result returns `{ success, error? }`; when `success=false` the UI shows a localized toast.
- The main process logs local file open success or failure, the path and the error, so exported logs can pinpoint Windows ShellExecute errors.
- Plain external URLs still go through `shell.openExternal`, but rejected Promises must be caught and logged, so other entries stop failing silently.

## Acceptance

1. Windows absolute paths and paths with Chinese characters and spaces call `shell.openPath`, return an empty error on success and never trigger `shell.openExternal`.
2. When `shell.openPath` returns an error or throws, the main-process log contains the error and the HTML card shows a failure toast.
3. `http`/`https` links and remote HTML cards keep their original open paths.
4. After the built-in browser opens a local HTML whose path contains Chinese and spaces, the menu "在默认浏览器中打开" ("Open in default browser") opens it via `shell.openPath` with the decoded local path, not triggering `shell.openExternal` (ZCT-202610-8F404D97).
