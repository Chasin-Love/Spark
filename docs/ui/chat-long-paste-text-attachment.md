# Chat Long Paste Text Attachment

## Background

The chat composer uses Lexical for its body. When the user pastes very long text straight into the composer, editor serialization, draft sync and the mobile input experience all get heavy. The existing attachment path can already send `text/plain` file attachments, so long-text pastes should enter attachment semantics instead of further expanding the body.

## Product rules

- Only plain text content in the clipboard is handled.
- When the plain text is at least 5120 UTF-16 code units, the paste no longer inserts the content into the composer body, but writes it to the host temp directory and creates a local file attachment.
- The trigger does not depend on line count: a single overlong line of JSON, logs or base64 also becomes an attachment; small multi-line text under the threshold keeps the browser and Lexical default paste behavior.
- Line count is still computed tolerating `\n` / `\r\n` / `\r`, but only as display metadata on the attachment chip, never joining the attachment decision.
- If the same paste contains files, the file attachment logic wins, avoiding misjudging a screenshot, a dragged-out text file or another attachment shape as body paste.
- If the host temp file creation fails, the paste stays intercepted showing the attachment error, never falling back to stuffing the long text into the body.
- Converting to an attachment never auto-rewrites the composer's existing body; an empty body may also submit with only attachments.
- Attachment count keeps reusing the chat attachment cap: at most 8.

## Attachment data

A long-text paste attachment is recorded on the UI side as `sourceKind: "clipboard-text"`, keeping:

- `lineCount`: the original clipboard text's line count.
- `charCount`: the original clipboard text's character count.
- `sizeBytes`: the UTF-8 byte count after the host writes the temp file.
- `filename`: a machine-traceable `.txt` filename, e.g. `pasted-text-20260627-153012.txt`.
- `localPath`: the host temp file path.

Long-text content lands on disk at `{SPARK_DATA_BASE_DIR || HOME}/.spark/tmp/paste-attachments/YYYY-MM-DD/`. Filenames use a timestamp plus a random suffix, avoiding exposing body content or colliding. The send protocol reuses the existing `kind: "file"`, `mimeType: "text/plain"` and `localPath` path, carrying the `sourceKind: "clipboard-text"` marker and no longer `textContent`, so the long text never enters the prompt payload or model context directly.

On receiving this marker the Agent must treat it as a user-uploaded temporary local file attachment: model requests only carry a file-path attachment reference, never auto-reading the file body and never generating a `prompt_attachment` system reminder. Only when the model later explicitly calls a file read tool does the temp file content enter context. Ordinary small user-uploaded text files keep their existing behavior, continuing to project as Read-like attachment context.

Plain Web without a host filesystem does not support this capability; phone Web remote control must write through the shared-host/platform proxy to the connected desktop host's temp directory, never forging a local path in the phone browser.

## UI display

The composer attachment area keeps a one-line chip:

```text
[clipboard-pen-line] pasted text · 128 lines [x]
```

- The icon uses lucide `ClipboardPenLine`.
- The title uses internationalized copy, never directly showing the machine filename.
- The line count shows as same-line metadata; when space runs short the title/metadata truncate as a whole, the delete button pinned on the right.
- The chip body and the delete button overlay both use `background` as base color, so the right mask and the attachment body never show different surface levels.
- The delete button follows the side pane tab: a hover/focus-revealed overlay close zone on the chip's right, with a gradient mask over the text end, so the line-count text and the button never squeeze each other.
- The visual style reuses the existing inline attachment chip, adding no card-style container.

## Multi-end boundaries

- Desktop, Web and phone remote control all go through the same UI paste logic and the same prompt attachment protocol, adding no runtime and changing no shared-host attachment architecture.
- This feature only affects pre-submit composer input organization, changing no desktop continuous or web remote replayable task stream semantics.
