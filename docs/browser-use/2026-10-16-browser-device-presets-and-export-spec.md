# Built-in Browser Device Presets and Export

Date: 2026-10-16
Status: implemented

This document only describes the delta on top of [Built-in Browser Free-Size Viewport](2026-07-15-responsive-browser-viewport-spec.md);
Existing semantics such as coordinates, zoom, metrics replay, the screenshot surface, and Agent Browser Use isolation all carry over from that document and are not repeated here.

## Background

Design drafts are often delivered as HTML files in the workspace, and users view them in the built-in Browser sidebar after clicking the preview card.
The two most common actions when viewing a design draft both lack a manual entry today:

- **View at a device size**: you can only type width and height manually in free-size mode.
- **Send the draft to someone else**: the Browser sidebar has no screenshot or print outlet, so you have to ask the Agent to export it.

Both only serve the human user's browser display; no Agent tools are added and the Browser Use protocol is unchanged.

## 1. Device Presets

Add a preset dropdown to the left of the width/height inputs in the free-size toolbar (`BrowserViewportToolbar`):

| Preset | W × H |
| ------ | ----------- |
| Phone | 390 × 844 |
| Tablet | 834 × 1112 |
| Desktop | 1440 × 900 |
| Slides | 1920 × 1080 |

- Selecting a preset is equivalent to the user submitting that width/height in the inputs: it calls the existing `onViewportSizeChange` and goes through the same `updateResponsiveViewportSize`
  path, writing to the human user's browser display preference the same way. No new IPC, no new viewport state.
- All preset values are within `BROWSER_VIEWPORT_LIMITS` (320–3840 × 320–2160); the preset table lives in shared, defined alongside the limits.
- The dropdown shows the preset name matched by the current width/height; when nothing matches it shows "Custom". The width/height inputs keep their original behavior; after a manual change the dropdown switches to "Custom".
- Selecting a preset does not change the current preview zoom tier (Fit / percentage); it follows the free-size mode rule of "reset zoom only when the mode is enabled".
- No automatic tier selection by filename or slide marker: the choice is left to the user, avoiding mutual overwrite with the result of Agent `setViewportSize`.

## 2. Export PNG / PDF

Add two items to the Browser toolbar "More" menu (`BrowserToolbarMoreMenu`): "Export as PNG" and "Export as PDF".

- **Where it runs**: PDF calls the current `<webview>`'s `printToPDF()` directly from the renderer; PNG has the renderer pass the guest's
  `webContentsId` to main (`CaptureBrowserGuestPage` channel), and main calls `capturePage()` on that guest and returns the bytes.
  Reason: real-machine verification shows renderer-side `<webview>.capturePage()` natively crashes the renderer (`render-process-gone`
  `exitCode=5`), the same pitfall Agent screenshots avoid in main ("V8 FATAL"); PDF's `printToPDF()` works fine in the renderer.
  main only accepts requests from the window embedding that guest (`hostWebContents` is the sender); the same guest is serialized and frame waits are bounded (15 s); a timeout only ends that wait, and new requests for that guest before the underlying capture settles return `capture_in_progress` without stacking captures; whichever comes first of underlying settlement, guest destruction, or more than 2× deadline since initiation (30 s, since capturePage stays pending while the window is minimized) releases it, and a forced release logs a warn (E2E: BU-E2E-027).
  The result goes through the existing `saveFile({ data, suggestedName })` for the user to choose the save location, subject to its 50 MB cap.
- **PNG**: exports the rendered result of the currently visible viewport. In free-size mode this is the page viewport at the set width/height, without the sidebar frame or toolbar;
  no full-page long screenshots.
- **PDF**: `printBackground: true`; page size prefers the page's own `@page` declaration (`preferCSSPageSize`), falling back to the default paper when undeclared;
  the HTML slide-deck template already provides print pagination styles and paginates accordingly.
- **Filename**: defaults to the page title, with filesystem-illegal characters stripped, plus `.png` / `.pdf`; uses `page` when the title is empty.
- **Availability**: same as "Open externally" - the guest is ready and the current URL is a Web URL or file URL; inline-protocol pages like about/data disable both items.
- **Mutual exclusion**: both items are disabled while an export is in progress on the same tab, preventing double-triggering the print pipeline; export does not change page layout, DPR, viewport, or preview zoom,
  and does not enter the Agent screenshot critical section. Failures are shown as a toast, not thrown to the page.

## Not Doing

- A separate design canvas sidebar: it would form a second HTML preview alongside the Browser sidebar.
- Element style editing, design token adjustment, slide-deck paging: owned by the later design mode inside the Browser sidebar, outside this document's scope.
- Auto-opening the HTML preview card: evaluated separately.
- Agent-side export capability: the Agent keeps using browser-use screenshots and the pdf plugin's HTML-to-PDF.

## Acceptance

- Presets: after selecting each of the four presets, the width/height inputs match the actual guest viewport; after a manual change the dropdown shows "Custom";
  the last chosen width/height is restored after restart; selecting a preset does not change the zoom tier; after Agent `setViewportSize`, the dropdown reflects the new width/height.
- Export: PNG / PDF export works and saves for local HTML and http pages; pages like about:blank are disabled; clicking again during an export has no effect;
  page viewport, preview zoom, and scroll position are unchanged across export; a PNG exported at free-size 390 × 844 has the same aspect ratio as the viewport.
- Regression: existing free-size behavior (out-of-bounds prompt, Fit, Desktop zoom compensation, Agent viewport isolation) is unchanged.
- Windows: saving works normally when the save dialog's default filename contains a Chinese title; export works for pages at file:// Chinese paths.
