# Preview Pane

## Goal

The right-side Preview Pane previews tool calls, file links and workspace files in a side pane tab. It is responsible only for display and does not parse business semantics directly; preview data is built into a `CodeViewerSource` by `packages/ui/src/lib/codeViewer.ts` and the caller, then passed in.

## Supported preview types

- `file`: reads the real file content by path; a text file of no more than `256KB` is read completely at once, and above the limit a localized large-file hint is shown; binary files are dispatched by file type to dedicated preview adapters (currently images, media, PDF, PPTX), and unadapted types still show a not-previewable hint
- `text`: renders in-memory text content directly, with code highlighting by `language`
- `patch`: renders a unified diff / patch, keeping add/delete line semantics
- `image`: reads the media preview and shows the image; currently recognizes `apng`, `avif`, `bmp`, `gif`, `ico`, `jpeg`, `jpg`, `png`, `svg`, `webp`
- `media`: previews MP4, MOV, WebM, M4V, MP3, WAV, M4A, OGG, Opus, FLAC and WEBA with native `video` / `audio` controls; Desktop local files go through an authorized `zcode-media://` URL, Desktop SSH/WSL/Docker files go through the Host loopback HTTP Range Proxy, and mobile `/remote` uses only workspace-scoped small-file inline reads
- `pdf`: renders a read-only PDF preview; currently recognizes `pdf`, and provides only preview capability, no editing. All entries uniformly create a `file` source, which PreviewPane's `resolvePreviewPanePdfSource` lazily upgrades to `pdf` (consistent with the image upgrade pattern), ensuring all tab keys are deduplicated via `file:{path}`. Data loading uses `fileService` segmented reads (`stat` gets the size; below `2MB` it loops `readFileRange` to fetch the whole file, above that it is handed to pdf.js range for on-demand segmented loading), with no whole-file size cap; old remotes (`stat` does not return `size`) fall back to the old whole-file base64 `readMediaPreview` channel, keeping its 8MB cap
- `office`: previews `.xlsx`, `.xlsm`, `.xls`, `.docx` and `.doc` in read-only mode; for Excel `.xlsx` is the fully supported path, `.xlsm` / `.xls` show only data the rendering library can parse, and `.docx` / `.doc` are uniformly handed to the Word renderer. When the plugin panel is available `.xlsx` is routed first to the built-in `spreadsheets` viewer panel, and the Preview Pane takes only `.xlsm` / `.xls` and fallback paths; see the entry routing chapter of [office-file-preview](office-file-preview.md) for the routing rules
- `pptx`: renders a read-only PPTX preview; currently recognizes `.pptx`, shown as a left vertical thumbnail list and a right single-page preview, with a bottom toolbar providing page turning, page number jump and zoom. All entries still create a `file` source, which PreviewPane lazily upgrades to `pptx`, ensuring tab keys continue to be deduplicated via `file:{path}`. The first phase implements only `PresentationPreviewEngine`; editing, export and write-back keep only layered interfaces. The new Host uses a `64MB` cap; when an old remote lacks `stat.size/readFileRange` it keeps an `8MB` base64 compatibility cap, and shows a separate localized hint instead of misreporting `64MB` or exposing the remote path. See `docs/ui/pptx-preview.md` for details

## File and text rendering rules

### Native media control theme

- `video[controls]` / `audio[controls]` uniformly set `color-scheme` following the app's existing `.dark` theme class: `light` for light, `dark` for dark. It reuses `applyTheme`'s resolution of Zai, legacy preferences and System, and does not read the system preference separately.
- The rule is loaded by the UI shared style entry, covering the Preview Pane, chat attachment dialog, shared media preview and cloud media Hero; thumbnails without `controls` are out of scope.
- The style is defined in `packages/ui/src/nativeMediaControls.css` and imported by `packages/ui/src/styles.css`; theme resolution is still handled by `applyTheme` in `packages/ui/src/useTheme.ts`.
- Desktop and mobile Web share the style. It changes only the appearance of the browser's native menus and controls, keeping playback, speed selection, media loading and the remote-control data path.
- The macOS video menu localization depends on keeping `en.lproj` / `zh_CN.lproj` when packaging; theme styles cannot replace a language pack fix.
- Verification requirements: unit tests read the actual media styles, covering light/dark themes and System, Desktop/Web surfaces and thumbnails without controls; real Electron verifies the Chinese and English overflow menus and the speed submenu, and checks light/dark theme switching on desktop/narrow screens.

### General rendering rules

- `.md` / `.markdown` files and markdown text sources enter preview mode by default, and can switch to source in the more menu
- `.svg` files and text sources with an `.svg` path enter SVG preview by default and can switch to code; after switching to code mode the word-wrap toggle can still be used
- Image preview uses a 4px mosaic background, and the content area keeps `p-10`; bitmaps display at natural size by default, and when the file name carries a scale like `@2x`, `@3x`, `@1.5x`, it is converted by that scale to the corresponding CSS display size and still bounded by the container's maximum width and height; SVG as a vector image fits the container with `contain` and does not take part in bitmap scale conversion
- Office files are read as complete binary content through the workspace-scoped `fileService`, with a cross-RPC transfer cap of 25 MB; the renderer and WASM assets are lazily loaded by file type, avoiding extra first-screen burden for ordinary text and image previews
- Excel preview uses the current Zai Light / Dark theme; DOCX pages keep white-paper semantics, and both desktop and mobile Web can scroll within the preview container to reach the full content
- Ordinary code files use Shiki-token-based syntax highlighting, and the more menu provides a word-wrap toggle
- Code source is rendered as a line-by-line structure: each line contains a non-selectable `line` number area and a selectable `code` content area
- On horizontal scrolling the `line` number area stays sticky; after word wrap is enabled, only the `code` content area wraps
- Ordinary text/code files have a `256KB` preview cap: within the cap they are read once and rendered as a single complete document, keeping UTF-8 decoding, line numbers and scroll context continuous; above the cap no partial content is rendered and a localized hint is shown, guiding the user to open it in another editor
- The `256KB` cap constrains only ordinary text/code preview; PDF, PPTX and Office files keep using their own binary reads, size limits and rendering chains
- `.pdf` files enter the read-only PDF preview, rendered page by page with scroll browsing; no source view toggle is provided, and the current version provides no editing or annotation
- A `border-border` horizontal divider must be shown below the general top title bar of Word, Excel, PPTX and PDF document previews; ordinary code, image, Markdown and similar previews keep the original title bar without a divider.
- `.pptx` files enter the read-only PPTX preview, with the main area mounting only the selected page; no source view, built-in editing, export or save is provided,
  but the top bar keeps the same generic "在外部编辑器打开" (Open in external editor) button as XLSX and DOCX, and this action is not Preview Pane internal editing or write-back

## Path handling

- The Preview Pane normalizes `CodeViewerSource` at the entry, restoring URI escapes in local paths, for example `Auto%20Snake` is displayed and read as `Auto Snake`
- The side pane also performs the same normalization before generating the tab key, to avoid the same file being opened as two tabs because of the `%20` and space spellings
- The path is used only in path semantics such as file read/write and opening editors; workspace isolation still follows `workspaceIdentity?.trim() || workspacePath`

## File links with line numbers

A local file link in a chat message body can carry a line number, a line range or multiple segments. Clicking opens the file in the Preview Pane, locating and highlighting those lines.

Syntax:

- Single line, three spellings with the same effect: `a.ts:42`, `a.ts#L42`, `a.ts:42:5`. The column is only parsed and not used for locating.
- Continuous range, three spellings with the same effect: `a.ts:30-35`, `a.ts#L30-L35`, `a.ts#L30-35`. Lines 30 to 35 are highlighted as a whole.
- Multiple segments: `a.ts:30,40`, `a.ts:30-35,40-42`, with segments separated by English commas, each a single line or a range. All segments are highlighted, locating to the first segment. The `#L` spelling does not support multiple segments.
- The line suffix is parsed as line numbers only when it is at the end of the path and consists entirely of digits, `-`, `,`; Windows drive letters (`C:/a.ts`) and other file names containing colons are handled as paths as before.

Validation and truncation (by the file's actual line count, done on the preview side):

- End line less than start line (such as `:35-30`): handled as a single line at the start line, highlighting only line 35, without swapping.
- End line beyond the end of the file: cut to the last line. For example for a 150-line file, `:140-999` highlights lines 140 to 150.
- Start line less than 1 or beyond the file's line count: that segment is discarded. When all segments are invalid, display from the start of the file, with no highlight and no error.

Locating rules:

- Locating span: from the first segment's start line to the largest end line among the valid segments.
- When the span height does not exceed the scroll container's visible area, the whole span is centered; when it exceeds the visible area, the start line is put at the top. A single line is the case where the span is one line, so a single line is still centered.
- Only the locating of file links is changed. Code review (`code-review` source) still centers the start line, unaffected by this rule.

Highlight rules:

- The first segment uses the CodeViewer's selected-line style (`selectedLines` of `@pierre/diffs`, which supports only one continuous range).
- The other segments inject, via `unsafeCSS`, the same style variables as the selected lines, naming lines by `data-line` / `data-column-number`. The code background, line number background and line number text color are all consistent with the first segment, and light/dark themes follow `light-dark()` of `@pierre/diffs`.
- When the user drags to select new lines in the preview (starting to write a comment), the selected style yields to the comment draft, and the injected highlights of the other segments are removed together, to avoid only some segments remaining highlighted.
- The injected highlights of the other segments cover at most 2000 lines (accumulated in the segment order in the link, counted after deduplication). Lines beyond the cap get no extra injected highlight and still take part in the locating span; the first segment's native selected style is not affected by the cap. Code lines and line numbers are each merged into one `:is(...)` rule (the selection variables of the two differ), regenerated only when the line number segment content changes.

One click locates only once:

- Each click on a link locates once. After CodeViewer locates successfully it reports this time's `focusRequestId`, and the side panel state records it on that preview tab (`appliedFocusRequestId`), after which this request no longer triggers scrolling.
- After that, when CodeViewer remounts (switching the preview tab and back, the side panel collapsing and expanding, window resize) or the file content refreshes, the preview no longer auto-scrolls to the link line, keeping the user's current position or the preview's existing scroll restore logic. The highlight is kept following `lineRanges`, regardless of whether it has been located.
- Clicking the link again generates a new `focusRequestId`, different from the one recorded on the tab, so it locates again; clicking the same line number once more also locates again.
- The located mark exists only in the side panel's in-memory state (same lifecycle as the tab), is not persisted, and the locating is not replayed after restart. It is recorded on the tab rather than rewriting the tab's source: rewriting the source would make the preview re-read the file and reset the Markdown/SVG view mode.
- When Markdown and SVG are in rendered preview mode CodeViewer does not render and the request stays unexecuted; it locates this one time only when the user switches to the code view.
- Code review (`code-review` source) does not use this mark, and behavior is unchanged.

Other:

- When the preview tab of the same file is already open, clicking another line number link of the same file reuses that tab and locates and highlights again. Clicking the same link again also locates once more.
- A link without a line number still displays from the start of the file, highlighting no line.
- Effective only for the code view. No locating when Markdown, SVG and the like are in rendered preview mode; non-text previews such as images, PDF and Office ignore line numbers.
- Data chain (the only source is `lineRanges`): `resolveMarkdownFileLink` parses out `lineRanges` (keeping the start and end lines of the spelling as is; `lineNumber` is the first segment's start line, for callers that care only about a single line) → `MessageFileLinkTarget.lineRanges` → `buildFileLinkLineFocus` drops segments whose start line is less than 1, turns segments whose end line is less than the start line into single lines, and produces `FileCodeViewerSource.lineRanges` and a freshly generated `focusRequestId` per click → `previewPaneContent` truncates by the file's line count, discards invalid segments, and passes `CodeViewer` `focusedLineRanges` (highlight) and a not-yet-executed `focusRequestId` (locating). `focusRequestId` differs on every click, so it also triggers re-locating on tab reuse; executed requests are filtered out by `appliedFocusRequestId` on the tab; no timer is used.
- Before message rendering the file link href is normalized once (`formatMarkdownFileLinkTargetHref`), and ranges and multiple segments are uniformly rewritten into the colon spelling (`#L30-L35` → `:30-35`), without dropping segments.
- Out of scope: locating when tool cards (Read, Edit etc.) open the preview, and external editor line jumping.

## Breadcrumb behavior

- The top breadcrumb is shown preferentially by the current workspace as `workspace -> directory -> file`
- Long paths use horizontal scrolling and do not compress the file name area
- On first open or after switching source, the breadcrumb scrolls to the far right by default, preferring to show the trailing directory and file name
- Edge masks are shown only when there is scrollable content; when positioned at the left, middle and right, the right, both-side and left fades are shown respectively

## Related files

- `packages/ui/src/PreviewPane.tsx`: pane shell, breadcrumb, view switching and file read lifecycle
- `packages/ui/src/components/ui/code-viewer.tsx`: the general `CodeViewer` Shiki code viewing component, responsible for line-by-line rendering, sticky line numbers and wrap strategy; the side pane and later markdown code blocks reuse the same entry
- `packages/ui/src/components/ui/pdf-viewer.tsx`: the general `PdfViewer` read-only PDF preview component, responsible for page rendering and scroll browsing; used via the preview pane's `pdf` source dispatch, with no editing capability, see `docs/ui/pdf-viewer.md` for details
- `packages/ui/src/previewPanePdfContent.tsx`: thin wrapper for the pdf body, lazily loading `PdfViewer` (react-pdf is large and enters the bundle only when a PDF preview is first opened)
- `packages/ui/src/previewPanePptxContent.tsx`: thin wrapper for the pptx body, lazily loading the PPTX preview component and `@aiden0z/pptx-renderer`
- `packages/ui/src/lib/shikiHighlighter.ts`: general Shiki highlight cache and async tokenization entry, avoiding `components/ui` depending on implementation details of `ai-elements`
- `packages/ui/src/previewPaneContent.tsx`: dispatches body rendering by `CodeViewerSource` type
- `packages/ui/src/previewPaneOfficeContent.tsx`: Office binary decoding, lazy loading and the unified error boundary
- `packages/ui/src/previewPaneOfficeXlsxContent.tsx`: Excel read-only rendering and theme adaptation
- `packages/ui/src/previewPaneOfficeDocxContent.tsx`: DOCX parsing, white-paper theme and responsive container
- `packages/ui/src/lib/officeFilePreview.ts`: Office extension recognition and base64 decoding
- `packages/ui/src/lib/codeViewer.ts`: preview source types, tool call preview extraction, language and image type recognition
- `packages/ui/src/lib/codeViewerSource.ts`: Code Viewer source path normalization
- `packages/ui/src/lib/workspaceSidePane.ts`: Code Viewer tab key generation and reuse
- `packages/ui/src/plugin-ui/officeViewerOpen.ts`: routing table, capability gate and document-driven flow for opening `.xlsx` files into the built-in spreadsheets viewer panel
- `docs/ui/office-file-preview.md`: boundaries, state combinations and verification contract of Office file preview
