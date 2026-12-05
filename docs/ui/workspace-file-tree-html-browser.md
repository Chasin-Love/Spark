# Open File Tree HTML in the Built-in Browser

## Goal

The file tree context menu offers an "用内置浏览器打开" ("Open in built-in browser") action for local `.html` / `.htm` files. The action builds a `file://` URL from the file's absolute path and hands it to the existing right-side Browser side pane; the browser loads it after main converts it into a [controlled HTML preview address](../browser-use/local-html-preview.md).

## Behavior boundaries

- The action shows only in the local desktop file tree; remote workspaces do not show it, so a remote path cannot be mistaken for a local `file://` file.
- It shows only when the file type is `file` with a `.html` / `.htm` extension; directories and Git-deleted virtual files do not show it.
- URL generation reuses the UI-layer path helper `toFileUrl()`, so both macOS/Linux `file:///...` and Windows `file:///C:/...` are accepted by the built-in browser.
- Opening the browser still goes through `handleOpenBrowserUrl()`; the existing Browser side pane creates the tab, validates the URL and navigates, and the file tree never touches the webview directly.

## Verification

- Browser security and resource loading are verified by `packages/desktop/test/e2e/browser/files/browser-local-html-preview.test.ts`; the file tree entry keeps the existing HTML type check.
- This change does not modify Spark session/task realtime, snapshot, queue or replayable/continuous semantics.
