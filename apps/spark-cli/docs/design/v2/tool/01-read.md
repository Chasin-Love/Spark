# Read Tool

## Positioning

`Read` reads files in the local file system, covering text, images, video and PDF; Jupyter Notebook is a later implementation item.

## Input contract

The `Read` input is a strict object:

| Field       | Type     | Required | Description                                                                           |
| ----------- | -------- | ---- | ------------------------------------------------------------------------------------- |
| `file_path` | `string` | Yes      | The path to read; a relative path is resolved against the session cwd, and an absolute path is normalized and passed straight to the file system adapter |
| `offset`    | `number` | No       | Which line to start reading from, a non-negative integer. Defaults to starting at `1` |
| `limit`     | `number` | No       | How many lines to read, a positive integer                                            |
| `pages`     | `string` | No       | PDF page range, for example `1-5`, `3`, `10-20`; at most 20 pages per call            |

Design requirements:

- The prompt to the model must state that `file_path` may be an absolute path or a path relative to the session cwd; the runtime normalizes it to an absolute path. The model side should prefer an absolute path the user provided or one already resolved, to avoid path ambiguity.
- `offset` and `limit` are only for large files or a known target range. `offset` uses model-visible line number semantics: both `0` and `1` mean start from line 1; the adapter then converts it to a zero-based line offset internally.
- When `limit` is not passed explicitly, at most the first `2000` lines are read by default; when `limit` is passed explicitly, `limit` lines are read.
- Only when the current turn's model explicitly has `supportsPdf=true` do the provider-visible schema and the executor schema both include `pages`; `false` / `undefined` keep the existing Read shape and do not accept that field.
- PDF `pages` supports a single page `N`, a closed range `N-M` and the open-ended range syntax `N-`. Page numbers start at 1; at most 20 pages per call, so an open-ended range is rejected as "more than 20 pages" and is not expanded locally to some arbitrary limit.
- The prompt to the model must state that when the user provides an image, a screenshot or a supported image path, `Read` must be used first, and the model must not use `Bash` to read base64, call `file`/`identify` or write a temporary script in place of visual reading. `Bash` is only for listing directories, finding paths or handling file types that `Read` does not currently support.
- The current implementation supports text, common images (`.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`), video (`.mp4`, `.m4v`, `.mov`, `.webm`, `.mkv`, `.avi`) and PDF, which is opened conditionally by model capability. Jupyter Notebook, SVG and device paths are still later implementation items; a capability that is not implemented must not be written into the provider-visible prompt.
- Provider-visible description: the range-read line is written as "When you already know which part of the file you need, only read that part…"; when PDF is supported, the PDF sentence is appended at the end of the image line (on the same line). Jupyter Notebook is not mentioned (not implemented); video is on its own line, placed after the image line.

### Input correction

The model often writes `offset` / `limit` as an array, a string, a negative number or `0`, or uses `length` in place of `limit`. The `Read` runtime schema, before validation,
corrects the input in the order below, and the result then goes into field validation:

1. When `offset` or `limit` is an array with only one element, it is replaced by that element.
2. When `offset`, `limit` or `length` is a string that, after trimming leading and trailing whitespace, looks like `^[-+]?\d+(\.\d+)?$`, it is replaced by the corresponding number (for example `"50"`, `" -1 "`).
3. When `offset` is a finite number less than `0`, `offset` is deleted.
4. When `limit` is a finite number less than or equal to `0`, `limit` is deleted.
5. When `length` is present: if there is no `limit` (including the case just deleted by rule 4) and `length` is a finite number greater than `0`, it is written to `limit`; `length` is always deleted.

No other fields are rewritten, and values of other types are handed to field validation as is (for example `limit: "abc"` is still returned as a type error, and `limit: "1.5"` fails integer validation).
The corrected input is used for JSON Schema validation, hooks, permissions and the handler alike; the provider-visible schema is unchanged. After `offset` is deleted, reading starts from line 1,
and after `limit` is deleted, the default number of lines is read.

Reason for the fix: `limit: -1` and `limit: 0` used to pass JSON Schema (which does not check `exclusiveMinimum`) and were then
rejected inside the handler by the runtime schema, so the model received a raw ZodError JSON; `offset: -5`, `limit: [50]` and `limit: "50"` received a parameter error; `length` was silently dropped. The intent of
all these inputs is clear, so after correction they are read directly and the model does not spend an extra round retrying.

## Output contract

The output is a union distinguished by `type` (`notebook` is a later implementation item):

| `type`           | Content                                                      |
| ---------------- | ------------------------------------------------------------ |
| `text`           | `filePath`、`content`、`numLines`、`startLine`、`totalLines` |
| `image`          | base64 image, MIME type, original size, optional dimension info |
| `video`          | base64 video, MIME type, original size                       |
| `notebook`       | notebook path and cells                                      |
| `pdf`            | PDF path, base64, original size                              |
| `parts`          | PDF page extraction result, output directory, page count, original size |
| `file_unchanged` | The file path. Means the same range was read before and has not changed |

The model-visible result is not plain JSON:

- Text content must go through a dedicated model-visible serialization, not the generic `JSON.stringify(output)`.
- Text content gets line numbers, in a format like `cat -n`; the current provider-visible format is `<lineNumber>\t<fileContentLine>`.
- The line number and the first tab are the Read view's prefix and are not part of the file content; every character after the first tab, including extra tabs and space indentation, is the real content that a later `Edit.old_string` should copy.
- A text read result is the Unicode logical text decoded by the filesystem adapter. The adapter must automatically recognize UTF-8, UTF-16LE and common Chinese legacy encodings (GB2312 / GBK / GB18030), and save the original encoding in metadata so that later mutation tools write it back faithfully; the model does not need to, and should not, transcode through a shell or script before editing.
- For compatibility with historical sessions, log replay and the model cache, the `Edit` line-number prefix stripping must accept both `<lineNumber>\t<fileContentLine>` and `<lineNumber>: <fileContentLine>`; the current `Read` output uses the former to keep the provider-visible baseline consistent.
- After a successful read of non-empty text, the provider-visible tool result contains only the conditionally generated freshness / truncation reminder and the numbered body, and does not append historical suffixes such as a malware reminder.
- A text file attachment submitted by the user is synthesized into `Called the Read tool...` and `Result of calling the Read tool...` reminders. The reminder body of the same attachment is joined with a single newline; different attachments in the same mid-conversation system turn are still joined with a double newline. When an attachment exceeds the default line limit, the prompt must state clearly that it is truncated to the first `2000` lines, and tell the model to keep reading that file as needed.
- When the body is empty, the result is distinguished by the read result (the content is a warning wrapped in a system reminder):
  - Empty file (`totalLines` is 0, or only 1 line and it is empty): `Warning: the file exists but the contents are empty.`
  - File has several lines and offset points to an empty line: returns the numbered empty line (for example `3\t`), with no warning.
  - offset is beyond the file's line count (`numLines = 0` and `totalLines > 0`): `Warning: the file exists but is shorter than the provided offset (<offset>). The file has <totalLines> lines.`
- The structured text output should carry metadata such as the original file size, the actual number of bytes read and whether it was truncated, for UI / Spark app-server / debug display; the model-visible text still shows only numbered content or an actionable error.
- An image is converted into a provider-visible image content block. For the Anthropic wire format,
  a `Read` image result must land in the `content` array of the corresponding tool result, for example
  `{ type: "image", source: { type: "base64", data, media_type } }`, and not
  a JSON string `{ type: "image", base64, mimeType }` stuffed into `tool_result.content`.
  At the AI SDK boundary, the equivalent internal shape is
  `output: { type: "content", value: [{ type: "image-data", data, mediaType }] }`。
- The provider-visible `content` of an image tool result contains only the media block. Even when the image is resized, the original size, the display size and the coordinate conversion ratio are kept only in the structured output, and no extra text block is inserted, so that the shape of an image result does not drift with whether it was resized.
- For OpenAI-like chat providers (`openai`, `openai-compatible`, `gateway`),
  the AI SDK serializes the structured `content` JSON of a tool result into text; therefore
  a `Read` image result must be split at the provider adapter boundary into a short text tool result placeholder
  followed by one synthetic user media message. The synthetic user message must appear after the consecutive
  tool-result messages, so it does not break the OpenAI tool call / tool result pairing.
- The image payload is structured media content at model request time; session events, DB tool output and
  TUI/debug display should keep only a short text summary or an artifact reference, and must not persist base64 image text.
- A video result is not transcoded or compressed and is projected as a provider-neutral video block; the provider adapter then converts it to `video_url` or a video source by endpoint. When a tool result has no native video part, it stays a short text tool result, and a synthetic user media message is appended after the consecutive tool-result blocks.
- When the successful result of Read consists entirely of data-backed image/video/file blocks, the full media snapshot must be written to the
  artifact store and recorded in the original order in the corresponding `ToolStateCompleted.attachments`; `completed.output` still keeps only a
  short text summary. Cold recovery and an in-session model switch both rebuild the provider-neutral blocks from the attachment artifacts,
  and the current provider then projects them to the base64 wire; a single request payload must not be treated as the DB source of truth.
- A notebook is converted into a notebook cell tool result.
- When a PDF has no `pages`, it is injected as a native `application/pdf` file block; when `pages` is passed, a fixed summary and JPEG page images in ascending page order are returned.
- Re-reading an unchanged file returns a fixed stub, so that the model refers to the earlier read result in its context.

Spark needs to keep the internal structured output separate from the model-visible serialization, so that the UI, the SDK and the provider are not coupled.

## PDF execution and result contract

PDF execution does not bundle Poppler and does not introduce Python, PDFium, Pillow, PDF.js or any extra fallback. The provider-visible wording is verbatim from the fixed wording listed in this section. `PdfDocumentPort` is responsible only for external command I/O; core is responsible for capability checks, page number semantics, the file budget and assembling the model result.

```text
Read(file_path=.pdf)
        |
        +-- current turn supportsPdf !== true --> original Read schema / original text branch
        |
        +-- supportsPdf === true
              |
              +-- pages omitted
              |     +-- pdfinfo best effort (10s)
              |     +-- known pages > 10 --> require pages
              |     +-- <= 20MiB + %PDF- magic --> native PDF block
              |
              +-- pages present
                    +-- supportsImages === false --> <tool_use_error>
                    +-- validate N / N-M / N- and <= 20 pages
                    +-- pdftoppm -jpeg -r 100 (120s, PATH)
                    +-- existing image preparation per page
                    +-- summary text + ordered page images
```

### Dependencies and process boundary

- `pdfinfo` and `pdftoppm` are started directly through `ExecutionPort` as executable + argv, and joining a shell string is forbidden.
- Poppler is resolved only from the runtime environment `PATH`. Spark does not download, compile or bundle Poppler with Desktop / SEA / the remote runtime.
- `pdfinfo` makes a best-effort probe of the total page count only when `pages` is not passed, with a 10-second timeout; an ordinary execution or parse failure does not block the following native PDF read, but a `cancelled` produced by runtime shutdown or user cancellation must bubble up along the tool executor cancellation path.
- `pdftoppm` first does a 5-second availability check with `-v`, then renders with `-jpeg -r 100`; the probe counts as available when `exitCode=0`, or when `exitCode!=127` and stderr is non-empty. When the command is missing it returns verbatim `pdftoppm is not installed. Install poppler-utils (e.g. \`brew install poppler\` or \`apt-get install poppler-utils\`) to enable PDF page rendering.`. The child process render timeout is 120 seconds. Only the PDF `pages` branch uses the 150-second outer budget of the Read executor, leaving room for the availability check, page image normalization and temporary directory cleanup; other Read calls stay at 30 seconds. Only a successful availability check is cached, so that the process need not be restarted after Poppler is installed.
- Page rendering uses a unique temporary directory, which is cleaned up uniformly after success, failure, cancellation and timeout. A failure to create or enumerate the temporary directory or to read a page is mapped uniformly to `io_error`; a cleanup failure must not overwrite an existing primary Poppler error. At most 20 pages per call, so the page files can be read in parallel after rendering finishes, without introducing a 600-page streaming protocol.

### File and page number boundaries

- A native PDF without `pages` is at most `20MiB`; first verify it is a regular file, non-empty and has the `%PDF-` magic.
- The input for page extraction with `pages` is at most `100MiB`; `offset` / `limit` have no effect on a PDF.
- When the known total page count exceeds 10 and `pages` is not passed, a clear error is returned that tells the model to use `pages`; at most 20 pages per request.
- The syntax and the 20-page limit of PDF `pages` must be checked in the Read `validateInput` stage, before the PreToolUse Hook and the permission check. Illegal syntax uses `errorCode=7` and fixed wording; more than 20 pages uses `errorCode=8` and fixed wording; the executor projects both uniformly as `<tool_use_error>`, and the handler does not assemble the error envelope itself.
- The following file errors use fixed wording and are kept verbatim: a non-regular file uses `Path is not a regular file: <path>`; a native PDF over 20MiB uses `PDF file exceeds maximum allowed size of 20MB.`; page extraction input over 100MiB uses `PDF file exceeds maximum allowed size for text extraction (100MB).`; a missing `%PDF-` magic uses `File is not a valid PDF (missing %PDF- header): <path>`. Capability combination, dependency injection, cancellation and temporary directory I/O use local stable errors.
- `Wrong page range given` from `pdftoppm` must be mapped to a clear error containing the document's total page count and the legal range; `last page (0)` among them is mapped to `corrupted` with a clear message for an empty page tree. On the input side only Poppler's explicit `I/O Error:` / `Permission Error:` are recognized; password protection is recognized only by the `password` diagnostic in stderr; corruption is recognized only by `damaged` / `corrupt` / `invalid` or a known trailer/xref structure error. A process that succeeds but produces no page image is also mapped to a clear `corrupted`; unrecognized stderr uses `process_failed`, and a missing Poppler, cancellation and timeout each use their own stable error.
- The mapping from `PdfDocumentPortError` to the Read tool error code is maintained at a single point in core: `unavailable -> PDF_CONFIGURATION_ERROR`, `corrupted -> PDF_INVALID`; timeout, password protection, page out of range, permission, generic I/O and unknown process failure each use a separate `PDF_*` error code; cancellation keeps going through the executor's cancellation path and must not be downgraded to a business error.
- `pages` takes effect only for `.pdf`; when a compatible call passes `pages` to a non-PDF, the existing behavior of an ordinary Read must not change.

### Provider-visible tool result

- `pages` not passed: `PDF file read: <filePath> (<size>)`, carrying the native PDF file block.
- `pages` passed: `PDF pages extracted: <count> page(s) from <filePath> (<size>)`, followed by the page images in ascending original page order.
- File size uses one decimal place with a trailing `.0` removed, for example `1536 bytes -> 1.5KB`, `2048 bytes -> 2KB`.
- No `<Page_N_image>`, `<Page_N_parse_result>`, text layer, PNG or 120 DPI is produced, and the old 600-page semantics are not kept.
- Anthropic Messages and OpenAI Responses keep the structured text/media tool result. OpenAI Chat Completions keeps Spark's existing generic projection: `role: tool` contains the summary above and a per-page image text placeholder, and the actual page images enter, in the original order, one synthetic user message right after the consecutive tool-result messages; PDF adds no dedicated placeholder suppression rule.
- live, resume, fork and cold start restore the same order through the existing tool media artifact + `modelContentLayout`, and no PDF-specific manifest or persistence protocol is added.
- E2E must initiate a `Read` tool call from the real runtime, and a local provider capture endpoint must assert the final OpenAI Chat Completions HTTP body; the test must not call the message conversion helper directly. The first tool-result request and the cold-resume request after re-creating the runtime must contain the same summary and the same-order page image data URLs, to cover the full chain of executor, artifact persistence, history recovery and provider serialization.
- `supportsPdf` and `supportsImages` are independent: a native PDF without `pages` depends only on `supportsPdf`; with `pages` and a model that explicitly does not support images, a unified tool error is returned before any Poppler I/O.
- Read images, PDF page images, native PDF and video share a `40MiB` request media aggregate budget, measured by the full
  data URL byte count; a single video must still meet the `30MiB` raw file limit. No
  PDF-specific budget or exemption is added. The budget applies only to the current provider request copy, and continues to use the existing
  semantics of latest user media first, history media kept by recency, and stable placeholders.

## Behavior semantics

Core flow:

1. Expand a relative path against the session cwd and normalize it to an absolute path.
2. The current version does not hard-reject paths outside the workspace and keeps only absolute path normalization; the filesystem permission adapter will later take over the ask/deny policy for reads and writes outside the workspace.
3. Validate the PDF page range.
4. Run the permission deny rules and special path checks.
5. Choose a read strategy by type.
6. Apply token/size limits to text and notebooks.
7. For a text file, `FileSystemPort` does the bytes-to-Unicode decoding, LF normalization and recording of the original `encoding` and `lineEndings` in one place; when it cannot reliably be judged as text, or contains mixed/unsupported encodings, a stable `unsupported` error is returned and no garbled text is shown to the model.
8. Record `readFileState`, used for the read-before-write protection of later `Edit` and `Write`.
9. Re-read dedup compares only the most recently recorded view of that file: this view comes from Read, has the same offset/limit as this call,
   and the file mtime/size is unchanged, and only then is `file_unchanged` returned. State recorded after an Edit/Write write does not take part in dedup,
   and a later Read returns the file content (the model has not seen the content after the write); after another range has been read in between, reading the original range again also returns content.
10. For images and PDF-extracted pages, reuse the existing size, API byte budget and token budget compression.
11. For video, do format recognition and the `30MiB` input limit check, with no transcoding or compression.
12. For a large PDF, require paged reading or page extraction.

### Video budget

- `READ_VIDEO_MAX_INPUT_BYTES = 30 * 1024 * 1024`, validated against raw bytes.
- MP4, M4V, MOV, WEBM, MKV and AVI are supported; the extension-to-MIME mapping shares one source of truth with the prompt attachment parsing.
- An over-limit file returns a stable error; the model-I/O record must redact the video base64 body.

### Image budget and compression

Spark's image `Read` uses a multi-stage protection strategy, with the longest side capped at
`2000px`:

- `READ_IMAGE_MAX_BASE64_BYTES = 5 * 1024 * 1024`. This is the provider/API side
  hard cap on the base64 payload; what is checked is the length of the base64 string, not the raw bytes.
- `READ_IMAGE_TARGET_BYTES = READ_IMAGE_MAX_BASE64_BYTES * 3 / 4`. This is the default raw
  bytes target, about `3.75MiB`, which leaves safe room before base64 inflation.
- `READ_IMAGE_MAX_DIMENSION = 2000`. When the longest side of an image exceeds this value it is scaled down proportionally, and a
  small image is not enlarged.
- `READ_IMAGE_MAX_INPUT_BYTES = 20 * 1024 * 1024`. An image over this input size returns a stable error
  before its bytes are read, to avoid reading oversized media into memory.
- An empty image must return a stable error; sending empty base64 to the provider is not allowed.
- The image MIME is decided by magic bytes detection; the extension is only used to enter the image path and, for an unknown format, as the
  fallback。
- If the original raw bytes, base64 bytes and dimensions are all within budget, the original bytes are kept.
- If only the size is exceeded but not the dimensions, first try format-preserving compression; PNG is optimized / palette-reduced first, JPEG/WebP
  lower the quality step by step; if that still fails, convert to JPEG.
- If the dimensions are exceeded, first limit to within `2000px`, then repeat format preservation, PNG optimization, the JPEG quality ladder and
  a smaller-size fallback compression.
- Read also estimates the image's consumption of the model output budget with `ceil(base64.length * 0.125)`; when it exceeds
  `READ_MAX_OUTPUT_TOKENS`, it keeps compressing with `maxBytes = floor((maxTokens / 0.125) * 0.75)`
  until it fits.
- The image output carries the original dimensions, display dimensions, original bytes, converted bytes, whether it was compressed, whether it was scaled
  and the compression strategy. This information belongs only to the structured output; the model-visible content always contains only the image media block,
  and no text is appended whether or not scaling happened.

The current Node/SEA default adapter still uses pure-JS Jimp, to keep the cross-platform packaging path stable. Jimp
cannot re-encode WebP; a WebP within budget is kept as is, and over budget a stable recoverable error is returned. If optional sharp/native or WASM WebP handling
is introduced later, the packaging, degradation and
test strategy of this spec must be updated first.

### Large text file budget

A text range read of a file over `10MiB` uses the first `4096` bytes to probe the encoding. The sample boundary is not the end of the file:
if the tail is an incomplete UTF-8 candidate sequence, the number of missing bytes is computed from the first byte and the bytes received so far, only the
missing `1-3` bytes of that sequence are read in addition, and then the whole sample is strictly validated; UTF-8 must not be accepted just because streaming decoding has not reported an error yet.
When the extra read meets an illegal continuation byte, it enters the existing legacy detection, a short read keeps reading, and a sequence still incomplete after EOF cannot pass
UTF-8 validation. At a complete character boundary the sample is not extended further, tail bytes are not discarded, and the sample is not fixed-extended to another cut point.
Sampling is still a heuristic judgment: completing a UTF-8 candidate does not guarantee the real encoding is UTF-8, and does not validate the rest of the file.
The order of BOM and Chinese legacy encoding recognition is unchanged. The body is read from the start, reusing the same streaming decoder to join characters across chunks,
without changing the line range or the output budget. Attachment-synthesized Read shares this behavior.

Spark text `Read` uses a two-layer budget:

- `READ_MAX_FILE_SIZE_BYTES = 256 * 1024`. When `limit` is not passed explicitly, the adapter first checks against the total file size; over the limit it returns a `too_large` / `read_file_too_large` type error that tells the model to use `offset` and `limit`.
- When `limit` is passed explicitly, the total file size does not block; the read is done by the real line range of the full file. The implementation must not read the file head first and then slice in core, or the second half of a large file would never be readable.
- `READ_MAX_OUTPUT_TOKENS = 25_000`. After a range read, the selected content must still pass the model output budget check; over the limit it returns `read_output_too_many_tokens` and tells the model to narrow the range.
- When a first whole-file read without offset/limit, or a user attachment, exceeds the token limit, it does not error and returns a partial view:
  - Kept lines = `floor(lines × 25_000 / total tokens × 0.85)`, at least 1 line; if still over the limit it shrinks by `0.7`, at most 6 times.
  - If it still does not fit after 6 line-wise shrinks (for example a single very long line, or a dense start of the file), it switches to taking a character prefix (likewise estimated with `0.85` and shrunk by `0.7`).
  - Whether a candidate view fits under the limit is recomputed with the same token estimate as the whole-file check, not inferred from the average character density of the full text. When the start of the file is denser than the whole (for example more Chinese at the start and more ASCII later), the partial view also stays within 25_000 tokens. When the shrink attempts are used up and it still does not fit, no partial view is returned and a token-over-limit error (`read_output_too_many_tokens`) is raised.
  - The partial view notice begins with `[Truncated: PARTIAL view — <path>: `: by lines it gives `showing lines 1-N of T total` and the next page's `offset=N+1 limit=N`; by characters it says it cannot paginate by line and suggests Grep or offset/limit. Both notices end with `Do NOT answer from this … alone …]`.
  - The tool_result of a Read tool result contains only the numbered body; the notice is sent as a `read_truncation_notice` attachment right after the tool result of that tool batch (projected like attachments after other tool batches, and under MCS it enters the same system message). A user attachment has no tool_result, so the notice is still placed at the start of the attachment Result body.
  - When Stop interrupts that batch's file checkpoint, the notice is still written before the cancellation is thrown upward; the history order is tool result -> notice -> interruption marker, the same for live and cold recovery.
- `READ_DEFAULT_MAX_LINES = 2000`. When `limit` is not passed explicitly and the file size passes the check, at most the first `2000` lines are returned.
- `resultBudget` is the last-resort fallback, not the normal path. Normally `Read` itself should return an actionable error or real range content, and not depend on the executor truncating huge output.

## Permission model

`Read` is read-only and concurrency-safe, but still needs path permissions:

- An explicit read deny has the highest priority.
- An explicit read ask comes before an implicit allow.
- An edit permission may implicitly allow read, but cannot bypass a read deny/ask.
- Reads inside the workspace are allowed by default.
- Internal readable paths such as session memory, plans and tool results may be allowed.
- Reads outside the workspace are not intercepted at the core path-policy layer in the current version; later the default will be ask, and adding a session read rule is suggested.

Spark should make path permissions a unified filesystem permission adapter, and `Read` only declares `getPath` and the operation type `read`.

## Validation and errors

Failure paths include (some are still to be completed, see the implementation status):

- Invalid PDF page range.
- PDF page range exceeds the maximum number of pages per call.
- The path hits a deny rule.
- A UNC path needs permission confirmation, to avoid Windows NTLM leaks.
- A binary file that is not PDF, an image or SVG.
- A device path that blocks or produces infinite output, such as `/dev/zero`, `/dev/stdin`.
- When the file does not exist, the cwd and similar-file suggestions are attached.
- Text or a notebook exceeds the size/token budget.
- A video exceeds the `30MiB` input limit.
- A large PDF without pages specified.
- For an unsupported text encoding, a suspected binary or a detected mixed encoding, a stable `unsupported` error is returned, to avoid handing garbled text to later `Edit.old_string` matching.

These errors should keep a stable error code and a structured reason, and the CLI entry layer then formats them into a human-readable hint.

The path and page number pre-checks are all done in Read `validateInput`, before the PreToolUse Hook and the permission check, in this order: `pages` (`errorCode=7` / `8`) ->
binary extension (`errorCode=4`) -> device file (`errorCode=9`). The executor projects them uniformly as `<tool_use_error>…</tool_use_error>`;
`error.message` and the UI carry only the original text, without the tag. These checks are not written into the runtime schema (`ReadInputSchema` only does input correction and field validation),
otherwise a runtime schema failure would return InputValidationError first (root `docs/model-tool-call-validation.md`). The handler and the compaction recovery read
still call the same check function, covering input rewritten by a hook.

Wording (2026-11-14):

```text
Invalid pages parameter: "<pages>". Give one page ("3") or one range ("1-5"), not a list. To read several pages or ranges, read each one separately. Pages are 1-indexed.
This tool cannot read binary files. The file appears to be a binary <ext> file. Use a skill for this file type if one is available, or a shell command or script that can read the format.
Cannot read '<path>': this path names a device or process file that this tool does not read.
```

The binary extension table is unchanged (19 entries). `pages` does not accept a list (`1,3`), only a single page, a closed range and an open-ended range, so the wording says "not a list".
The same kind of check in handler page extraction uses the same sentence. The original wordings were `Use formats like "1-5", "3", or "10-20".`,
`Please use appropriate tools for binary file analysis.` and `this device file would block or produce infinite output.`.

Reason for the fix: the binary and device file checks used to live in the superRefine of the runtime schema, and the handler threw an `<tool_use_error>`-tagged
`error.message`; the hook and permissions ran first, and the error shown in the UI carried the tag as well.

## Spark design conclusions

## Implementation status (2026-05-08)

| Capability                         | Status      | Notes                                                                                                                                                                      |
| ---------------------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Basic text reading                 | implemented | The current `Read` reads text through `FileSystemPort.readTextFile` and supports `offset` / `limit`.                                                                       |
| Relative path resolved by session cwd | implemented | The current path resolution does not depend on the host process cwd.                                                                                                       |
| Hard block on paths outside workspace | disabled    | The current version only normalizes paths and does not reject reads outside the workspace in core path-policy; the reason is that a subagent needs to read external repos or files the user specifies, and fine-grained ask/deny will later converge into the filesystem permission adapter. |
| Image reading                      | implemented | Common image formats and a resize adapter are supported.                                                                                                                   |
| Native PDF reading and paged extraction | implemented | `supportsPdf` conditional shape; native PDF or PATH Poppler JPEG page extraction, at most 20 pages per call; shares the `40MiB` encoded request media budget with images and video. |
| Video reading                      | implemented | MP4, M4V, MOV, WEBM, MKV, AVI supported; at most `30MiB`, no transcoding/compression, and the result is projected as a provider-neutral video block.                      |
| Model-visible line number format   | implemented | The current text output is converted by `formatModelContent` into cat-n style `<lineNumber>: <content>`, to keep JSON escaping from polluting `Edit.old_string`; `Edit` still accepts the old `<lineNumber>\t<content>` input.  |
| readFileState                      | missing     | The current `Read` does not yet record a full read cache, so later `Edit` / `Write` cannot judge unread, partial read or stale mutation.                                    |
| Re-read dedup                      | missing     | The `file_unchanged` stub is not returned yet.                                                                                                                             |
| File type, device path and large file protection | partial     | Currently implemented: the `256KB` total size protection for large text files, real range reads and the `25_000` token output protection; the failure paths for binary and device path are still to be completed.                     |

Later priority: keep the existing semantics of large text files and the read cache; PDF does not stack a media
budget special fallback inside the Read handler, and the shared request media policy continues to be maintained uniformly by the runtime provider-request projection boundary.

`Read` is the state foundation of the file tool chain. Spark should build it as two layers, `FileReadService` plus `ReadTool`:

- `ReadTool` is responsible for the schema, permissions and tool result serialization.
- `FileReadService` is responsible for type recognition, range reads, the content budget and read cache updates.
- File system I/O must go through `FileSystemPort`.
- `FileSystemPort` may be implemented by a local Node adapter or a remote/Forge protocol client adapter; the Read tool must not import `fs/promises` directly.
- PDF, image and notebook handling should be replaceable adapters, so the core tool does not depend directly on a specific library.
- `readFileState` has one entry per file, recording `path`, `mtime`, `content`, `offset`, `limit` and whether it is a partial view; each Read overwrites the old record of the same file (rules in `17-read-file-state-resume.md`).
- Every read and cache hit must carry a `traceId`, to ease replay and audit.
