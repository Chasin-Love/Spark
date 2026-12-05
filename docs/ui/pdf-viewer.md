# PDF Viewer

`packages/ui/src/components/ui/pdf-viewer.tsx` is the generic `PdfViewer` read-only PDF preview component, wrapping the `react-pdf` dependency. The component only handles rendering and browsing interaction; it does not provide editing or annotation. PDF data is passed in by the caller.

## Rendering

- The pdf.js worker imports `pdfjs-dist/build/pdf.worker.min.mjs` via Vite `?url` and sets `GlobalWorkerOptions.workerSrc` once at module load; the `?url` type declaration is provided by `packages/ui/src/assets.d.ts`
- Desktop uses the default pdf.js build. The Web build aliases the `pdfjs-dist` main entry and the Worker path above to the same-version `pdfjs-dist/legacy/build/` in `packages/web/vite.config.ts`, so older browsers get the runtime APIs pdf.js needs on both the main thread and the Worker; the component source is unaware of the switch. Rationale and scope: `docs/web-remote-control/web-browser-support.md`
- Both Desktop and Web Vite builds must publish `pdfjs-dist/cmaps` to `pdfjs/cmaps/` under the current build base. `PdfViewer` uses one module-level stable options set for all sources (whole-file and range), passing `cMapUrl` and `cMapPacked: true`; otherwise CJK PDFs that use predefined CMaps like `UniGB-UCS2-H` without embedded character mappings lose non-Latin text in pdf.js. CMap requests only read the app's own static assets and never enter the workspace file service, Host/relay, or task continuous/replayable message path
- The `source` prop accepts `string` (URL / data URL), `Blob`, `ArrayBuffer`, `Uint8Array`, and a range variant `{ totalBytes, initialData?, requestRange(offset, length) }` for on-demand segmented loading of large files; internally it is memoized and normalized into react-pdf's `file` input so reference changes do not retrigger document loading. Binary input is copied once before being handed to pdf.js, preventing worker transfer from detaching the caller-held buffer
- The range variant internally constructs a pdf.js `PDFDataRangeTransport` (`requestDataRange` → `requestRange` → `onDataRange`) and enables `disableAutoFetch` / `disableStream` plus `rangeChunkSize = 256KB` via module-level constant options (aligned with the service layer's default `readFileRange` segment size), fetching only the byte segments the current page needs; on segment request failure it shows the load-failure copy and calls back `onLoadError`, and `abort()`s the transport on document switch/unmount
- Single-page mode: only the current page renders at a time; when the page exceeds the container the content area scrolls itself, and when smaller it centers horizontally
- The text layer stays on to support select-and-copy; the annotation/link layer is off, so links inside a PDF cannot trigger whole-window navigation on desktop
- Loading, load-failure, and empty-document states each render copy; the copy is injected via the `labels` prop (default English), so the component does not depend on intl directly
- Switching `source` resets to page 1 at 100% zoom
- The component is lazily wired into the preview pane by `packages/ui/src/previewPanePdfContent.tsx`; react-pdf stays out of the main bundle

## Bottom action bar

- Layout: separated by `border-t`, controls centered: previous-page button, page-number input + `/ total pages`, next-page button, divider, zoom-out button, zoom percentage, zoom-in button
- Zoom: default `100%`, button step `25%`, range `25%`–`400%`; the corresponding button is disabled at either bound
- Page buttons: previous is disabled on page 1, next on the last page
- Page-number input: controlled draft value, committed on Enter or blur; parse failure restores the current page, out-of-range values clamp to the valid range
- The action bar's controls are entirely disabled until the document finishes loading

## Paging interaction

- Keyboard: the component container has `tabIndex=0`; once focused, `ArrowLeft` / `ArrowRight` page backward/forward; when focus is inside the page-number input, arrow keys are not intercepted, preserving input caret semantics
- The wheel only scrolls the current page's content and never turns pages
- After paging (button, keyboard, or page-number jump) the scroll position returns to the top of the page

## Zoom interaction

- Modifier + wheel continuous zoom: bound to `command` on macOS and `ctrl` elsewhere (Windows/Linux); platform detection reuses `isAppleKeyboardPlatform`
- Zoom varies continuously as `exp(-deltaY * 0.002)` (compatible with high-frequency small trackpad deltas and one-notch mouse-wheel deltas), sharing the `25%`–`400%` range with the buttons
- Modifier + wheel is reserved as the zoom gesture with `preventDefault`, no longer scrolling page content; React's delegated `onWheel` is a passive listener that cannot `preventDefault`, so a non-passive native wheel listener is attached on the scroll container
- The zoom listener is not registered until the document finishes loading, matching the action bar's disabled state
- **Preview-then-commit two-stage rendering (anti-flicker)**: when `scale` changes, react-pdf hides and clears the canvas until async rendering completes, so continuous commits cause constant flicker. The scale is therefore split into `displayScale` (the target value the user sees, updated live by wheel/buttons) and `renderScale` (the value actually passed to `<Page>`): during the gesture the page layout box first reserves the final width/height per `displayScale`, while the already-rendered canvas previews instantly via `transform: scale(displayScale / renderScale)` with `transform-origin: top left`; after a `200ms` pause `displayScale` is committed to `renderScale` in one shot. The target layout box keeps the same size before and after commit, avoiding jitter from a layout-basis switch when the page crosses from centered to horizontally scrollable. The zoom percentage display binds `displayScale`.
- **Commit-phase double buffering**: `<Page>`'s scale key unmounts the old canvas while the new canvas stays hidden until its async draw completes. Before committing, the currently drawn canvas is copied into an overlay sized directly from the target layout box; the overlay is removed only after the new canvas's `onRenderSuccess` arrives. The old-bitmap overlay and the new canvas share the same top-left corner and target size, so button zoom, continuous wheel zoom, and rapid target-scale changes show no blank frames or visible misalignment.
- **Pointer scroll anchoring**: before modifier + wheel zoom, record the normalized coordinates of the PDF content point under the pointer; after `displayScale` updates and the target layout box reflows, correct `scrollLeft` / `scrollTop` in `useLayoutEffect` so the same content point stays under the pointer as much as possible. Zoom buttons, which have no pointer coordinates, use the viewport center. Real-canvas commits no longer compensate after the fact with half the `scrollWidth` delta, because the layout box stays stable across the commit.

## Related files

- `packages/ui/src/components/ui/pdf-viewer.tsx`: component implementation (including `PdfViewerRangeSource` and `PDFDataRangeTransport` adaptation)
- `packages/ui/src/components/ui/usePdfZoomOverlay.ts`: zoom layout, pointer anchoring, and the commit-phase canvas double-buffer overlay
- `packages/ui/src/previewPanePdfContent.tsx`: the preview pane's lazy-loading integration layer
- `packages/ui/src/assets.d.ts`: type declarations for Vite `?url` asset imports
- `packages/services/src/file/fileService.ts`: `readFileRange` segmented reads and `stat`'s `size` field (the data source for range loading)
- `docs/ui/preview-pane.md`: the preview pane's `pdf` source dispatch and data-loading strategy contract
