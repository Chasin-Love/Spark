# Built-in Browser: Design-Mode Element Screenshots, Local Page Auto-Reload, Single-Click HTML Open

Date: 2026-11-03
Status: Implemented

This document covers three increments to the built-in browser; for the prerequisite semantics see
[Free-Size Viewport](2026-07-15-responsive-browser-viewport-spec.md) and
[Device Presets and Export](2026-10-16-browser-device-presets-and-export-spec.md). All three only serve the human user's browser display,
adding no Agent tool and changing no Browser Use protocol.

## 1. Design-Mode Elements Carry Screenshots

After picking an element on a design page ([Design Tool](2026-11-03-browser-design-mode-spec.md) section 4), an element token appears in the input box body; at the same time a screenshot of that element is added to the input box as a
hidden image attachment, sent along with the message without a thumbnail (on upload failure it falls back to showing in the attachment row). On ordinary web pages, 「选择元素」 (Select Element) stays as before: it only produces an element card, no screenshot (11-05 feedback).

- **Frame capture**: calling `<webview>.capturePage()` on the renderer side crashes the renderer natively, so it uses the same
  `CaptureBrowserGuestPage` channel as 「导出为 PNG」 (Export as PNG): main captures the guest's current full frame, then crops it by the `clip` in the request.
- **Coordinate conversion**: `clip` is the element's `getBoundingClientRect()` in guest CSS px, carrying the `innerWidth/innerHeight` at that moment.
  main uses "actual frame width/height / CSS viewport width/height" as the ratio, never reading the host DPR: it holds under Retina, Windows 125% / 150% fractional scaling, free size
  (DPR=1 but the native surface is allocated at the host backing scale) and Desktop zoom compensation. Bounds round outward, never missing edges;
  parts beyond the viewport are cropped; a fully invisible element returns `clip_out_of_view`.
- **Highlight layer**: the selection script has already removed the highlight layer before returning its result; the renderer waits two frames before reading the viewport size, guaranteeing no highlight box in the screenshot.
- **Attachment**: the chip's payload carries an optional `screenshot` (in memory only, never entering prompt text). The composer uses
  `useContextImageAttachments` (the plugin-ui public entry, the same implementation as plugin context images) to pre-upload it as an image attachment when the chip is added, the same path as a pasted screenshot; the N in the filename
  `element-N.png` matches the `## Element N` in the prompt: both use the stable number assigned when the chip is added (current maximum + 1, same id keeps its original value on overwrite), still corresponding one-to-one after earlier chips are deleted, and numbers may be non-contiguous. When a same-id chip is overwritten or deleted, the old attachment is withdrawn;
  on switching sessions the chips are cleared, and the undo function attached at the time deletes the old session scope's attachments, leaving no old screenshot without a chip.
  While a send is in flight (the attachment is already frozen into this send, ACK not yet arrived), the user deleting the chip or switching away still withdraws as usual: the screenshot finishes uploading as a session attachment as soon as it is selected,
  bypassing cross-machine staging; `useComposerAttachments.removeAttachment` only calls cancel for staged / uploading attachments, the withdrawal only removes the input-box entry,
  and already-sent references and remote files are unaffected (verified on local and SSH remote, see coverage matrix BU-E2E-021). Withdrawal after sending is a no-op.
- **Limit**: screenshots count toward the existing 8-attachment limit. When full, no screenshot is added, only the text chip, and the attachment area shows its usual limit notice.
- **Failure**: when frame capture fails or the host does not support it (the Web side has no `<webview>`), only the text chip is added, without affecting the selection itself.

## 2. Local Page Auto-Reload

When a human-user tab opens a `file://` page, the page reloads automatically after local files it actually loaded change, keeping the scroll position.

- **Page resources only**: the main HTML plus the `file://` resources the page references (read once after each `dom-ready`, waiting for `load`, at most 200).
  file:// does not enter Resource Timing, so it scans the DOM (link / script / img / source / video / audio / iframe / object) and
  readable stylesheets (including `@import`, `url(...)`), then unions `performance.getEntriesByType("resource")` (fetch / XHR etc.). A reload happens only when a changed path is in the manifest; other files in the same directory (build output of another repo on the desktop, etc.) do not trigger.
  When a path outside the manifest changes, the current manifest is read again to catch resources requested after page load. Changes under `node_modules` and `.git` do not trigger.
- **Watch scope**: the directories the resources live in, non-recursive, at most 16 directories (the main HTML's directory first). When the watcher merges multiple paths in the same debounce window,
  or gives no concrete path, it re-stats that directory's resources and reloads only when `mtime`/`size` differ from load time.
  file:// is always the local disk, so watching and stat go through the local base host, independent of whether the current workspace is remote.
- **Reload**: `reload()` after a 300 ms change debounce. Before reloading it reads `scrollX/scrollY`, injects a restore script on the new page's `dom-ready`,
  waits for `load` (images stretch the height) and then `scrollTo`. A pending restore is voided when the webview is rebuilt (`webviewGeneration` changes).
- **Visibility**: a hidden tab only records "has changes" and reloads once when visible again, without repeated background reloads.
- **Scope**: only tabs opened by the human user; the Agent's browser-use tabs do not auto-reload, to avoid interrupting the Agent's page operations.
  http(s) pages are not handled (dev servers have their own hot reload). Watch failure only logs; the page stays usable and manually reloadable.

## 3. Single-Click HTML in the File Tree Opens the Built-in Browser

Settings → Browser → Open With gains a switch 「单击 HTML 文件时在内置浏览器中打开」 (Open HTML files in the built-in browser on click) (`fileTreeHtmlClickOpensBrowser`).

- **Off by default**: keep the current behavior, where a single click on `.html` opens the source preview; changing the default open method is a product decision and does not switch with this feature.
- **When on**: a single click on a local `.html` / `.htm` file in the file tree opens the built-in browser through the same entry as the right-click 「在浏览器中打开」 (Open in Browser).
  The conditions also match that menu item: files in a remote workspace are not on the local disk, so the source preview still opens; virtual rows deleted in Git do not open.
- **Source entry unchanged**: the right-click menu's 「打开」 (Open) is always the source preview; double-click behavior is unchanged.
- **Storage**: a local UI preference, always read from and written to the local base host's settings; the settings page does not write remotely even when rendered under a remote workspace.
  The new field is optional, default false; old versions ignore unknown fields when reading (the settings schema is not strict; a validation failure resets the whole file to defaults, so it cannot be made strict). E2E: BU-E2E-025.

## Acceptance

- After picking an element on a design page, an element token appears in the input box with a hidden `element-1.png` (the attachment is present in the sent message); the screenshot contains only that element, no highlight box; 2x pixels on Retina.
- After deleting the token the screenshot is withdrawn as well; switching to another session and back leaves no leftover screenshot attachment.
- Picking an element with 8 attachments already present: only the token appears, with a notice.
- 「选择元素」 (Select Element) on an ordinary web page: only the element card appears, no screenshot attachment in the input box.
- Open a workspace HTML file and scroll to the middle, modify a CSS file it references: within 2 seconds the page reloads, the style takes effect and the scroll position is unchanged.
- Changing a file while the tab is hidden does not reload; switching back to that tab reloads once. Changing a file in an Agent-opened tab does not reload.
- By default, clicking `landing.html` opens the source preview; with the switch on, a click enters the built-in browser, and the right-click 「打开」 (Open) is still the source preview; the switch persists across restarts.
