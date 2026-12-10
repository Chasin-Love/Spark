# Message attachments and multimodal input

## Background

The gap originally recorded in this document was: Spark's external input and provider-visible history
were basically still plain text. The original problems included:

- `SparkApp.submitPrompt(prompt: string)` / `sendInput(input: string)` accept only text.
- `AgentRuntime.executeTurn(input, attachments?)` already has an attachment parameter, but bootstrap, CLI, TUI and the Spark app-server do not pass attachments in.
- `ModelInputMessage.content` is a `string`, and `toAiSdkMessages()` converts user/system content directly into strings.
- The session store already has `FilePart`, and `persistUserPrompt()` also persists attachments as `file` parts, but on resume `session-history-hydrator` only restores a file part as `[Attached file: ...]` text.
- The Spark app-server spec explicitly rejects embedded resources, images and audio until runtime attachments have a stable schema.

## Current implementation status

Status as of 2026-05-08: the main line of image input has landed; files/resources/large media remain staged capabilities.

Implemented:

- `PromptInput = string | { text, attachments }` is exposed in bootstrap; both `submitPrompt()` and `sendInput()` pass attachments to the runtime. Active turn steering is still a text queue, and input with attachments is stably rejected during an active turn.
- The CLI supports `--attach <path>`, passing common images as `image` by extension and other paths as `file`; TUI image paste passes a data URL-backed `image` attachment through `TuiReadClipboardImage`.
- The Spark app-server `prompt` already declares the image capability and converts the Spark app-server `image` content block into a runtime `image` attachment; `text` and `resource_link` are still handled as text content and remote resources are not read automatically.
- `ModelInputMessage.content` has been extended to `string | ModelMessageContentBlock[]`, with a runtime JSON schema covering the `text`, `reasoning`, `image`, `file` and `resource_link` blocks.
- The runtime resolver turns inline/local image attachments into provider-neutral image blocks; before an image enters the model, `ImageProcessorPort.resizeToFit` limits the longest side to 2000 pixels; WebP keeps its original bytes in the Jimp adapter, with no resize/transcode.
- Local text/file attachments are currently read as text blocks under the `text/plain` budget; over the limit, a preview and a truncated fallback are written. Non-files, oversized images, bad data URLs or read failures become a stable text placeholder and metadata instead of handing a bad payload to the provider.
- User messages are persisted as a text part plus file parts; a file part stores `mime`, `url`, `source`, and size/hash/preview/image/error metadata. `session-history-hydrator` can restore a usable image file part as a structured user image block.
- `toAiSdkMessages()` now supports user image blocks, PDF file blocks, `stripMedia` placeholders, empty/bad data URL fallback, and generates model-visible error text according to the Active Model's `properties.input_format.support_image` / `support_pdf`.

Not yet implemented or only partly implemented:

- There is still no separate user-attachment artifact store; small data URLs and parsed images can still be inlined into file parts, and large-media snapshot, GC, fork reference counting and missing-artifact fallback still follow the later phases of this document.
- TUI placeholder binding still relies on keeping the exact placeholder string, not a `TextElement` byte range.
- The local file resolver currently covers only text files and images; the full prompt expansion, MIME sniffing, artifactization and provider capability gate for PDF/SVG/directories/resources are not yet a unified resolver capability.
- The compact boundary does not yet record attachment statistics, `attachmentMessageIds`, strip refs or a dedicated media-strip replay after context overflow.
- Debug/trace does not yet fully show attachment storageKind, projection result, degradation reason and hash prefix.

Status update as of 2026-05-14: the media budget projection before the provider request has entered the current phase. Before actually calling the model, Spark counts the bytes of provider-visible image/PDF data URLs, preferentially keeps the media in the latest real user message, and replaces older media with a readable placeholder; if the latest user message itself already exceeds the budget, a recoverable invalid input error is thrown locally and the request is not sent to the provider.

Status update as of 2026-06-06: the desktop GUI file-picker entry now passes `localPath` first and no longer serializes ordinary files as `dataBase64` attachments. The Spark app-server converts the GUI's `kind/localPath/dataBase64/textContent` protocol attachments into core's `TurnAttachment { type, path/content }` at the `session/send` boundary. TUI/CLI and GUI share the core resolver: small text is still inlined as a synthetic Read result at `inlineTextMaxBytes = 64 KiB`; text above that threshold, non-text ordinary files and images above `INLINE_MEDIA_ATTACHMENT_MAX_BYTES = 20 MiB` are delivered only as local path references, so the model uses the read tool on demand instead of stuffing large file content into the prompt.

Status update as of 2026-07-31: inline/paste images keep the data URL artifact as the recovery fact, and also eagerly materialize a rebuildable real image file in
`<storageRoot>/cli/image-cache/<sessionId>/`; the durable artifact
is still stored in `<storageRoot>/cli/artifacts/<sessionId>/`. Before the model request, that path is ensured by artifact URI
singleflight; when images are supported the user content is the query, the image block,
`[Image: source: <path>]`; when images are explicitly unsupported the image block is replaced with the existing omitted text, but the path is kept.
The path is request-local ordinary user text, is not persisted, and does not enter the system reminder, runtime attachment
or MCS. When the cache is missing on resume it is rebuilt from the durable data URL artifact; an existing local file path is reused directly.
The derived cache handles only MIME types that can produce a real image extension; unsupported image MIME types continue to be sent through the original image/base64
provider chain but generate no cache/path and do not interrupt the request. Real read/write failures of a supported MIME or a durable
artifact still fail explicitly before the provider call, to avoid sending an invalid path.
Only inline images with a `forge-artifact://` URI and local-file images with a real `path` take part in the above
path projection; other provider-ready inline images (including those missing a URI or whose URI is a data URL) keep the original image block,
only continue through the existing media capability projection, do not try to generate a path, and do not block the model request for lacking a durable artifact identity.
This path isolation adds no periodic cleanup or old-path migration semantics.

Status update as of 2026-08-20: user video and image share the request-local path projection. An existing local file path
is reused directly; inline video is lazily materialized before the model request from the durable data URL artifact into
`<storageRoot>/cli/video-cache/<sessionId>/`. When `properties.input_format.support_video=true` the video block and
`[Video: source: <path>]` are kept, and when `false` the video block is replaced with the existing omitted text and the path is kept.
Like image, the video path is not persisted; on cold resume it is ensured again from the durable artifact. Only inline video that carries a
`forge-artifact://` URI or local-file video with a real path takes part in the projection; unsupported MIME types
keep the original base64/capability chain and generate no path. This change adds no cache cleanup, migration or other media-type semantics.

Status update as of 2026-08-19: video input has been wired into the current main line as an independent modality. CLI, V4
`AttachmentRef`, composer inline upload and Read can all produce a provider-neutral video block; model catalog
capability and provider wire capability are gated separately, and stripped when unsupported. Model capability is determined by the Active Model's
`properties.input_format.support_video`; the 30MiB input limit is a Spark global product policy of the same kind as image, and does not vary with catalog, session or
turn model configuration. User and tool-result
video both use `FilePart + forge-artifact://` as the durable fact across providers/cold resume, and the base64 the current provider
needs is projected only at request time. The core/Read video input policy is 30MiB; V4 upload keeps the existing 20MiB,
64 chunks and 64MiB staging boundaries, and the desktop continuous, mobile replayable and shared-host boundaries are unchanged.
Large video transfer on web/mobile is out of scope for this phase. The later statement "phase one does not do video" describes only the initial phase and no longer represents the current implementation.

Status update as of 2026-08-21: the composer and the sent user row share the media preview for image/video
Dialog. Video has no UI allowlist by container or codec and is handed to the browser's native `<video controls playsInline>`;
a native decode failure only shows the hint "this device does not support preview" and does not change attachment upload, sending, persistence or model input.
Reading a sent attachment is authorized by the current row's stable identity and the attachment index; when the target FilePart is persisted, the durable artifact of that turn is resolved first.
Only when the new message has no persistent message anchor yet, or old history has no artifact, is the authorized
original stable ref read. So hot state, cold resume and repeated sends of the same path never
drift because the source file was deleted or changed. The hot original ref and the previewRef after hydrate can both prove the same row/index
attachment but do not authorize other paths; the session store reads the target message/parts exactly by session/message, and does not
scan or decode the whole conversation for one preview. A single read failure is reported only inside the Dialog and does not permanently disable the preview entry. Upload and image reads
keep using the V4 20MiB total boundary. When the Desktop local session previews a sent video, it first queries the local
playback source authorized by the current row/index: a durable artifact reuses the derived file of `cli/video-cache/<sessionId>` first; a
`metadata_only/local_ref` without an artifact uses the persisted stable path. Both are handed to the native
`<video>` through a Desktop-specific media protocol, so the file is not fully read into the gateway/renderer and is therefore not bound by the 30MiB model input limit. When an artifact
exists but the playback path cannot be materialized, it must not fall back to the mutable original path and can only degrade to the existing chunked read. Web, mobile remote control and
SSH/WSL/Docker workspaces do not return remote paths, keep using the 512KiB query, and keep the 30MiB video preview
limit. Closing, switching or unmounting a chunked preview still cancels later chunks; no extension of upload staging, no new large-file copies,
transcoding, PDF/audio preview, relay state or standalone runtime.

The Desktop-specific media scheme must be registered before `app.ready` with `standard + secure + stream`. `standard`
makes Chromium treat it as a standard URL and read the file-tail metadata of non-fast-start MP4; without this permission,
videos whose `moov` sits after `mdat` are misjudged by the media stack as undecodable in sent messages. The formal VI06 E2E uses a playable MP4 with a
tail `moov`, and also verifies loading and seeking of both artifact-backed and over-30MiB local-ref videos.

## Design points

### Input layer

User input is split into explicit variants:

- `Text { text, text_elements }`
- `Image { image_url }`
- `LocalImage { path }`
- `Skill` / `Mention`

Among them `Image` is a provider-ready data URL or remote URL; `LocalImage` is only a local path that is read, compressed/converted into a data URL only when the provider request is built. This distinction is key: a local path suits UI editing and local history replay, but should not be treated as stable content that can be sent to the provider directly.

The input layer also needs attention to a few details:

- `TextElement` binds UI placeholders with a byte range + placeholder, so that the attachment mapping does not shift after the image placeholder text is edited.
- Before a local image enters the model, ordered content of `<image name=[Image #N]>`, `input_image`, `</image>` is generated, giving the model a stable label.
- Model capability is expressed through `input_modalities`; both the TUI attach/submit paths check it, and disable or warn on models that do not support images.
- History for models that do not support images normalizes the image part into placeholder text instead of silently dropping it.
- The SDK's first layer supports only text + local_image, merges the text into the prompt, and passes local images to the CLI as `--image`. This is a simple but stable entry compatibility strategy.
- When estimating context, the base64 image payload is replaced with a token cost estimated by detail/size, so that the raw JSON size does not mislead compact decisions.

### Persistence and provider projection

Spark's current session store shape is: a message consists of `MessageInfo + Part[]`, and an attachment is a `FilePart`:

```typescript
type FilePart = {
  type: "file";
  mime: string;
  filename?: string;
  url: string;
  source?: FilePartSource;
};
```

`FilePartSource` is split into `file`, `symbol`, `resource`, and records the start/end/value of the placeholder text. This suits resume, MCP resource, symbol references and UI restoration better than storing only `path`.

Rules of the provider transform:

- `text/plain` and directory file do not enter the model directly as file parts, but are turned into text or a synthetic Read result at the prompt construction stage.
- Media such as image/PDF enter the AI SDK as file/media parts.
- `ProviderTransform.message()` judges whether image/audio/video/pdf is supported by `model.capabilities.input`; when unsupported it is replaced with explicit error text asking the model to tell the user.
- An empty base64 image is replaced with `"ERROR: Image file is empty or corrupted..."`, so the provider does not report an obscure error.
- If the provider supports tool-result media, a media attachment of a tool result is placed in the tool result content; when unsupported it is pulled out and appended as a synthetic user message: `Attached image(s) from tool result:`.
- On compact/replay, `stripMedia` can replace media with placeholders such as `[Attached image/png: file]`.
- The TUI uses virtual placeholders `[Image N]` / `[PDF N]` for images/PDFs, and deleting a placeholder deletes the matching part; SVG is pasted as text and not treated as image base64.

### Trade-offs for Spark

Spark adopts the durable part model as the persistence main line because the repo already has the `FilePart` / `FilePartSource` shapes; it also adopts explicit input variants and delayed local image encoding, to avoid the entry layer disguising a local path as provider content.

Concrete trade-offs:

- External input uses `UserPromptInput` / `UserAttachmentInput`, keeping the differences between local path, data URL and resource link.
- The session store keeps using `MessageInfo + Part[]`, strengthening the `FilePart` metadata, source, hash and size.
- Provider-visible history uses `MessageContentBlock[]`, projected from parts by the hydration/prompt builder.
- UI placeholders are bound with `TextElement` / `source.text`, and attachments are not guessed by string scanning.
- For unsupported media, phase one returns a stable error or a visible fallback and does not silently drop it.

## Architecture landing points

The main skeleton of this version: `MessageInfo + Part[]` in the session event log is the source of truth; it is projected into provider messages before entering the model. This lets the TUI, resume, compact, rewind, fork and debug all work around the same durable part model, instead of each path assembling strings on its own.

### Message source of truth

The persistence layer keeps three kinds of information:

- `MessageInfo`: metadata such as role, session, time, cost/token, parent/fork/compact boundaries.
- `TextPart`: user-visible text, synthetic read results, error fallbacks, compact placeholders.
- `FilePart`: the attachment fact, which is not equal to a provider file part. It records `mime`, `filename`, `url`, `source`, `sizeBytes`, `sha256`, the storage location and the recoverable state.

`FilePart.url` should be treated as a stable URI, not a string that "can be sent to the model directly":

- `file://...`: a local file reference at user submit time, readable only by the attachment resolver.
- `data:<mime>;base64,...`: small, provider-ready inline content.
- `forge-artifact://<artifactId>`: content that has entered the attachment artifact store.
- `mcp-resource://...` or the `resource` source: content from an MCP/resource link.

`FilePart.source.text` keeps the byte range and value of the placeholder in the user input. When the TUI deletes `[Image 1]` / `[PDF 1]` it deletes the matching `FilePart`, instead of guessing by rescanning same-named text.

### Prompt expansion

The key point: when a user part enters the session it is first expanded into "context the model can understand", but the original `FilePart` is still kept.

- `resource`: read through the MCP/resource adapter; text content produces a synthetic `TextPart`, binary content produces a `[Binary content: <mime>]` fallback, and the `FilePart` is kept.
- `file://` + `text/plain`: goes through the unified Read capability or an equivalent `FileSystemPort` read, supports `start/end`, symbol range and budget limits; the model sees synthetic text with "Called Read..." semantics + the file content, and the session still keeps the `FilePart`.
- `file://` + directory: phase one does not send a directory to the model as a file part; it goes through a directory summary/Read result or an explicit error.
- `image/*` / `application/pdf`: not turned into synthetic text; parsed into a media attachment, enters `data:` or `forge-artifact:` by size, and is loaded again at the provider projection stage.
- Empty base64, corrupted image, MIME mismatch: produce a stable error text part and do not hand the bad payload to the provider.

Note the module boundary here: prompt expansion may only call controlled adapters/ports, and must not call `fs.readFile`, `fetch` or a shell directly from session/core.

### Storage layers

Large files cannot be stuffed directly into the part JSON of SQLite, and provider-ready base64 cannot serve as long-term history. Four layers are suggested:

| Layer | What it stores | What it does not store | Purpose |
| ------------------------- | ------------------------------------------------------------------------------------------ | ---------------------------------- | ----------------------------------- |
| SQLite/session store | message/part metadata, text part, short preview, artifact URI, hash, size, MIME, source range | large base64, full binaries, full large text | resume, rewind, compact boundary, debug |
| Attachment artifact store | original media, small/medium binaries, extracted text preview, reusable provider payload | session business state, full log of user input | stable resume/fork replay, large-file references |
| Workspace reference | the local path, mtime, size, hash at selection time | provider payload | entry drafts, error hints, re-parsing when needed |
| Provider projection | AI SDK `text` / `image` / `file` part | the persistent source of truth | a single model request |

The Provider projection must also guarantee that the user message is non-empty on the wire. The boundary for attachment-only input is as follows:

```text
SQLite: one user(text="", file)
                    │
      ┌─────────────┴──────────────────┐
      │ live                           │ resume / rewind /
      │                                │ fork child resume
      ▼                                ▼
 real_user("")                  hydrate raw parts
 prompt_attachment                     │
      └─────────────┬───────────────────┘
                    ▼
              Agent in-memory history
                    │
                    ▼
              provider adapter
                    │
                    ▼
               "(no content)"

UI snapshot ---always reads the raw SQLite message---> one user bubble with attachments
```

Persistence does not split messages; the split happens only in the live/hydrate runtime/provider projection stage. A text attachment successfully expanded into
`prompt_attachment` may leave an empty `real_user`, while media such as images remain in the structured user content. What hydrate
rebuilds as an empty `real_user` envelope exists only in Agent memory, is not written back to the session store, and does not enter the UI
snapshot. The fork commit itself copies only persisted facts; hydrate is entered only when the child session is later opened/resumed.

If the real user content is an empty string, or there are no AI SDK user parts after conversion, the adapter projects it, only at the final
wire serialization boundary, to the fixed English `"(no content)"`, to avoid
a blank placeholder that some providers trim and still judge as a missing prompt. Strings of non-zero length such as spaces and newlines keep their original value;
user content that already contains an image, file, resource link or non-empty text gets no fallback appended. The session store,
the user-visible query, the title seed and the attachment facts always keep their original value, and `"(no content)"` may appear only in the provider
wire or model-io diagnostics.

Default policy:

- Small text may be inlined directly as a text part; beyond the budget only a preview is inlined, and the full content or a recoverable reference goes into the artifact store.
- Media is snapshotted into the attachment artifact store at submit time, ensuring resume/fork do not depend on whether the user's local file is later renamed or deleted.
- Files over the attachment limit keep only metadata and a stable error, with no snapshot, to avoid quietly using local storage for an unusable large file.
- A small data URL may be kept in the part; a data URL over `sqliteInlineDataUrlMaxBytes` must go into an artifact, with only `forge-artifact://...` kept in the part.
- A provider-ready data URL is a projection result and not the source of truth, unless it is small enough and is itself the user input.
- The video provider payload is always generated from the artifact as a data URL/base64; both in-session switching and cold resume must project again by
  the current provider wire, and the message DB must not keep only the temporary payload of one request.
- When the renderer restores an inline image/video from a draft, history or replayable payload, `sizeBytes` is only display
  metadata; before decoding, the real byte count must be computed from the base64 body and the matching media limit enforced, so that a missing or under-reported
  `sizeBytes` cannot bypass validation.
- The project input history is an independent legacy input-recall capability and not a session media source of truth. This phase saves only its existing
  file/image/url projection; video must not pretend to be persistable by widening the InputHistory contract, and the entry layer should explicitly project the
  supported attachment types.

Initial thresholds are suggested to be expressed as code constants or config items, with no new environment variables:

- `inlineTextMaxBytes`: 64 KiB, converted directly to a text part within budget.
- `textPreviewMaxBytes`: 32 KiB, the preview limit for large text.
- `sqliteInlineDataUrlMaxBytes`: 256 KiB, above which it must be artifactized.
- `mediaSnapshotMaxBytes`: 20 MiB, above which it is rejected or only metadata is kept. Lower limits of a specific provider are gated again by the provider adapter.
- `toolAttachmentMaxBytes`: 20 MiB, media produced by tools enters the same artifact store.

If these thresholds are later to be exposed as config, config precedence, error behavior and test coverage must be written separately; do not add `FORGE_*` environment variables directly.

### Projection layer

Add a standalone projection entry, so that `session-history-hydrator`, compact and provider transform do not each keep their own set of rules:

```typescript
interface MessageProjectionOptions {
  mode: "live" | "resume" | "compact" | "replay";
  stripMedia?: boolean;
  toolOutputMaxChars?: number;
  maxAttachmentBytes?: number;
}

interface MessageProjector {
  toModelMessages(
    messages: StoredMessage[],
    model: ModelDescriptor,
    options: MessageProjectionOptions,
  ): Promise<ModelInputMessage[]>;
}
```

Projection rules:

- `live/resume` keeps as much media as the current model supports by default.
- The first `compact` request keeps using the model capability and media budget projection; after a media-too-large error, the retry passes only placeholders and necessary metadata.
- If the attachment artifact does not exist, `replay` turns it into `[Missing attachment: <name> <mime>]`.
- When the provider does not support a modality, a stable error text part is generated, for example "Cannot read image/png because this model does not support image input."
- Tool result media is placed in the tool-result content first; when the provider does not support tool-result media but supports user media, a synthetic user message is appended.

### 413 request body defense

A 413 caused by images is an HTTP request body problem and should not rely only on token compact. Even if the image token estimate is very low, the base64 JSON body may still exceed provider, proxy or gateway limits. So the provider request projection layer must carry a hard byte budget:

- Before each provider call, images, PDFs, other binary files and video share one `40MiB`
  request media budget. The UTF-8 byte count of the full data URL is counted, including base64 and the URL prefix;
  attachments already projected into text do not count toward the media budget. Video no longer has its own request budget.
- `media-budget.ts` is the only request budget implementation; ordinary conversation, compact/summary, Memory and
  goal-completion verification all project by model capability first, then apply this budget. Only the current request copy is changed; the
  session message, tool result or artifact is not, and the persistence and recovery chains keep their original semantics.
- Media in the latest real user message is treated as current-turn input and is kept first, so that a screenshot the user just uploaded is not pushed out by history images.
- History media is kept by recency; old media beyond the budget is replaced by the attachment placeholder generated by `modelMessageContentToText()`, with a note added that it was omitted for the media budget.
- If the current turn's media alone exceeds the budget, a recoverable `invalid_input` is thrown at once, with the error code unified as
  `MEDIA_BUDGET_CURRENT_ATTACHMENT_TOO_LARGE`, not split by attachment type, and the provider is not called.
- The first compact/summary request follows the same budget; after a provider media-too-large error, the existing
  placeholder retry strategy is used.
- When media is omitted a debug log is written, including the media byte counts before and after projection, the kept count and the omitted count.

The single-image resize and the `30MiB` per-video raw file limit are still enforced at the attachment input/Read layer;
the request layer is only responsible for the total budget after encoding and does not count raw video bytes again. A video of exactly `30MiB` is already
`40MiB` of base64 once encoded, and with the URL prefix it exceeds the request budget, so passing the single-file check does not guarantee the request can be sent.

`40MiB` reserves room for non-media content such as body text, but does not count text, tool definitions and JSON wrapping, and cannot guarantee that
the whole HTTP body is always under `50MiB`. No provider-specific budget or persistence state is added.

## Goals

Phase one supports user messages carrying local files, images and resource links, and safely injects content the current model can consume into the model request.

Core goals:

1. Establish a provider-neutral message content block and attachment schema.
2. Let CLI/TUI/Spark app-server/bootstrap/runtime/session store use the same attachment contract.
3. Images enter the provider as image content blocks on models that support image input; when unsupported, a stable, explainable degradation is given.
4. Text files can be inlined within budget; large files and binary files keep only a summary, metadata and a traceable reference, and large content is not stuffed back into the context.
5. resume, compact, rewind, debug and the event log can all observe and restore attachment state.
6. UI placeholders and attachment references must have explicit range/source binding, so that editing does not mismatch images or files.

Non-goals:

- Phase one does not do audio, video, batch directory upload or automatic remote URL download.
- Phase one does not let the business layer read `fs` or access the network directly; attachment parsing must go through an adapter/port.
- Phase one does not promise all provider-private formats, and supports only text/image/PDF/file-like content that the AI SDK can express stably; provider differences go in the model adapter.

## Contract

New entry-layer input contract:

```typescript
type UserPromptInput = {
  text: string;
  textElements?: TextElement[];
  attachments?: UserAttachmentInput[];
};

type UserAttachmentInput =
  | { type: "local_file"; path: string; placeholder?: string }
  | { type: "image"; imageUrl: string; placeholder?: string }
  | { type: "resource_link"; uri: string; name?: string; title?: string; mimeType?: string };

interface TextElement {
  byteRange: { start: number; end: number };
  placeholder?: string;
  attachmentId?: string;
}
```

The entry layer's `local_file` only expresses that the user chose a local file and is not provider-ready content. Only the attachment adapter/prompt builder can parse it into text, a data URL, an artifact ref or a fallback.

New provider-neutral content block:

```typescript
type MessageContentBlock =
  | { type: "text"; text: string }
  | {
      type: "image";
      mediaType: "image/png" | "image/jpeg" | "image/gif" | "image/webp";
      dataUrl: string;
      detail?: "auto" | "low" | "high" | "original";
      source: AttachmentRef;
    }
  | {
      type: "file";
      mediaType: string;
      name?: string;
      uri?: string;
      dataUrl?: string;
      text?: string;
      source: AttachmentRef;
    }
  | { type: "resource_link"; uri: string; name?: string; title?: string };

interface AttachmentRef {
  id: string;
  kind: "local_file" | "resource" | "inline";
  uri?: string;
  path?: string;
  mimeType?: string;
  sizeBytes?: number;
  sha256?: string;
  placeholder?: string;
}
```

The session `FilePart` needs extra storage metadata, extending the existing `FilePart` shape to better suit large files:

```typescript
interface AttachmentStorageMetadata {
  sizeBytes?: number;
  sha256?: string;
  storageKind: "inline" | "artifact" | "local_ref" | "remote_ref" | "metadata_only";
  artifactUri?: string;
  originalUrl?: string;
  recoverability: "provider_ready" | "rebuildable" | "preview_only" | "metadata_only" | "missing";
  preview?: {
    text?: string;
    truncated?: boolean;
    originalBytes?: number;
  };
  errorCode?: string;
}
```

`metadata_only` is not a successful attachment; it means the user did submit an attachment, but Spark did not keep the original content, and the model can only see an explainable fallback.

`ModelInputMessage.content` is extended from `string` to:

```typescript
type ModelMessageContent = string | MessageContentBlock[];
```

Compatibility strategy:

- In phase one, system, assistant and tool continue to prefer string.
- A user message uses a block array; plain-text input can still stay a string or be normalized into a single text block.
- A text/plain file is first turned into a text block; image/PDF into a file/image block; a directory is only a text description or an explicit rejection.
- `modelInputMessageJsonSchema` must be extended in step; cross-process and session boundaries cannot rely only on TypeScript types.

## Attachment parsing boundary

Add an `AttachmentPort`, or put it in the existing controlled I/O adapter layer, responsible for:

- Normalizing local paths: relative paths are based on the session cwd, and absolute paths must pass the workspace/sandbox policy.
- Reading metadata: file name, MIME, size, hash, mtime.
- Judging by MIME and size whether it can be inlined, turned into an image, used as a text summary, or only referenced.
- Reading images into base64/data URL form, without reading files directly inside core.
- Images go through `ImageProcessorPort.resizeToFit` by default, and the longest side should be limited to within 2000 pixels before entering the model; supporting original detail later must be gated by model capability. The Node/SEA default implementation uses the pure-JS Jimp adapter, so that image processing does not depend on platform-native binaries.
- WebP does no resize/transcode in phase one. Jimp does not support WebP encoded output by default, so the adapter must return WebP bytes as is, with `resized: false`, keeping the `image/webp` MIME; if WebP resize is introduced later, the new WASM/native resource loading, SEA packaging and degradation behavior must first be defined in this spec.
- SVG is not sent as image base64 and is handled as a text file first.
- In phase one PDF can be a media file block or a fallback; a model that does not support PDF must receive explicit error text.
- Text files are read under a unified budget, and when over the limit a preview + artifact ref is returned.
- Validate that a data URL has non-empty base64 and a legal MIME; an empty or corrupted image becomes a stable error, and the bad payload is not sent to the provider.
- MIME is determined by content sniffing first, and the file extension is only a fallback.

The business layer only expresses the intent "the user attached this resource" and does not call `fs`, `fetch` or `process.env` directly.

## Entry paths

### CLI / TUI

Phase one recommends adding an explicit input shape, rather than magically parsing all text:

- `forge --attach path --prompt "..."`。
- The TUI generates an attachment list after pasting or choosing files; images/PDFs render as the virtual placeholders `[Image N]` / `[PDF N]`.
- After an external editor or manual deletion of a placeholder, the matching attachment is deleted or reordered according to `TextElement` / `FilePart.source.text`.
- UX such as `@file` or dragged paths appearing in plain text can come later, but the parse result must also be turned into the same `AttachmentRef`.

### Bootstrap API

Change the app API to accept attachments:

```typescript
interface UserPromptInput {
  text: string;
  attachments?: UserAttachmentInput[];
}

submitPrompt(input: string | UserPromptInput, options?: SubmitPromptOptions): Promise<TurnResult>;
sendInput(input: string | UserPromptInput, options?: SendInputOptions): Promise<SendInputResult>;
```

`UserAttachmentInput` is an entry-layer schema, which the adapter parses into a stable `MessageContentBlock[]` before the runtime.
For compatibility with the current API, `string` is equivalent to `{ text: string, attachments: [] }`.

### Spark app-server

The Spark app-server currently supports `text` and `resource_link`. Next step:

- `text` -> text block。
- `resource_link` -> resource_link block, without automatically reading the network for now.
- embedded image/resource -> parsed into an attachment block.
- An unsupported block returns `invalid_params`, with the error containing the stable `unsupported_content_block` reason.

## Provider Transform

`toAiSdkMessages()` is responsible for turning Spark content blocks into AI SDK `ModelMessage`:

- text block -> `{ type: "text", text }`。
- image block -> AI SDK image part。
- resource/file text preview -> text part。
- unsupported file/audio/video -> text fallback, whose content includes the file name, MIME, size and a hint that "the model did not receive the raw binary".

Model capability judgment:

- Use the Active Model's `properties.input_format`; do not re-infer from the model ID, Provider type or a separate capability map.
- When the target model does not support image, no image part is sent; a stable error or degraded text is used instead.
- The suggested default in phase one is to return a user-actionable error when "the user explicitly attached an image but the model does not support images", rather than silently ignoring it.
- The `mime -> modality` judgment is centralized in the transform layer: `image/* -> image`, `application/pdf -> pdf`, with audio/video extended later.
- When a tool result carries media, it is preferably tool-result content; if the provider does not support tool-result media but the model supports user-side media, a synthetic user message is appended to carry the attachment.
- compact, summary and cross-model resume can pass a `stripMedia` option, turning media into `[Attached <mime>: <name>]` text.

## Session Store and recovery

### First-send and cold-resume consistency

With the same model config and the same recoverable attachment facts, ordinary sending, queue consumption and resume / rewind / fork
recovery must share the user message assembly logic. Body text comes first, ordinary attachments follow in submit order, and pasted images come last;
a text file is still projected as a standalone `prompt_attachment`, without changing the synthetic reminder or empty-body anchor semantics.
Whether an image came from a paste is decided by the persisted attachment source, and cannot be judged by the temporary media `source.kind` after recovery.

```text
CLI / Desktop / mobile input -> Agent parsing -> unified user message assembly -> provider projection
                                  ↓
                        TextPart + FilePart (the only persistent fact)
                                  ↓
resume / rewind / fork -> hydrate content -> the same user message assembly -> provider projection
```

A path-reference attachment saves `metadata.pathReferenceText`, whose content is the full three-line description first sent to the model,
including the path, the degradation reason and the read hint. Recovery uses this original text first, does not re-read the file, and does not regenerate the wording by the current
parsing rules. `preview` still means the file content preview and is not reused as the attachment description field.
This optional field is saved with the existing FilePart JSON and needs no database migration; on consumption it is validated to be a string.

Old messages use the same unified order. If there is no valid `pathReferenceText`, the existing one-line placeholder is kept,
the lost reason is not guessed, and history is not backfilled or rewritten. The first switch of old history to the fixed projection may change the cache prefix;
newly saved messages must keep the attachment order and description text consistent in the final provider request across hot state and cold resume.
The existing degradation rules for missing media artifacts, model capability changes and compact still apply.

Regression covers path references, clipboard text, PDF, a mix of local and pasted images, video, plain text and attachment-only sends;
it also covers queue consumption, the MCS switch, an actual SQLite close and reopen, and the final provider payload.
Desktop cold resume is verified by sending an attachment, continuing the conversation, restarting and sending again; mobile replayable uses the same Agent
persistent facts and adds no client-side message assembly state.

On persistence:

- The user's original text is saved as a text part.
- Each attachment is saved as a `FilePart`, filling in `filename`, `mime`, `url/source`, hash and size metadata; `source` must keep the `file` / `resource` / `symbol` type and not degrade into a single path.
- A local file can save a `file://` / workspace-relative source; a provider-ready data URL or artifact ref is saved as a parse product, to avoid guessing again on resume.
- Large or converted products go into the artifact store, with only a reference saved in the part.

On recovery:

- `session-history-hydrator` cannot only generate `[Attached file: ...]`.
- For text/image blocks that can still be safely rebuilt, restore them as content blocks.
- For missing, over-limit or model-unsupported attachments, restore a stable text fallback and record recoverability metadata.
- Local UI draft/history can restore the local path and placeholders; provider history can only use parsed safe content or a fallback, and cannot use a local path as an image URL.

On compact:

- The summary model defaults to `stripMedia: true` and does not receive raw images, PDFs, binaries or large base64.
- Media in the compact input is replaced with `[Attached <mime>: <filename> <size>]`, and large text files are replaced with a preview + truncated marker.
- The compact boundary records `attachmentMessageIds`, the number of stripped attachments, the total bytes and recoverable artifact refs, for debug and later forks.
- Attachments before the compact boundary are still in the artifact store, but by default do not re-enter the active model context; when the user needs to keep discussing, the model should know that "there was an attachment before, but the media content has been removed from the summary context".
- Attachments in the recent context after the compact boundary are still kept as normal blocks, until the next compact.
- If it still exceeds the model context after `stripMedia`, a stable compact failure reason is returned, for example `context_too_large_after_media_strip`, and the user is prompted to shrink the input or start a new session.
- The automatic continuation after a provider context overflow can project again with `stripMedia` and append synthetic user text saying the media was removed; do not re-read large files in the error recovery path.
- Context token estimation cannot crudely use the raw base64 length; an image data URL should use a fixed or size-related estimate, and PDF/large text should use the preview and a provider-specific estimate.

## Rewind, Fork and attachments

The relation between attachments and rewind/compact must be designed separately, otherwise large files are easily deleted by mistake, misread or stuffed into the context repeatedly.

- conversation rewind deletes or hides the messages/parts after the target point, but does not delete the attachment artifact at once; the artifact becomes unreferenced and is handled by a later GC.
- file-only rewind restores the workspace checkpoint and does not change attachment snapshots already submitted. The image/file content at submit time is based on the artifact, and is not reinterpreted because workspace files changed after a rewind.
- If the user attached only a `metadata_only` large file, rewind/fork can keep only metadata and an error fallback, and cannot pretend it is recoverable.
- Rewind of a session before the compact boundary still goes through fork per the rules of `rewind-compact.md`; on fork, message/part metadata is copied, and the immutable artifact URI is shared or a reference count is added.
- If fork finds the parent session's artifact missing, it must turn the matching `FilePart` into a `[Missing attachment: ...]` fallback and record `attachment_artifact_missing` in the fork debug event.
- A `partID`-level rewind/cleanup should delete the matching attachment part according to `FilePart.source.text`; after a placeholder in the user text is deleted, no orphan attachment may remain to be sent to the model.
- The checkpoint snapshot is the audit record of workspace file changes and is not user attachment storage. The two artifact sets should not be mixed, but trace/debug should be able to link the checkpoint and attachments of the same turn.
- When compact generates a summary it records `attachmentMessageIds`, so that after a rewind to the compact boundary it can still explain "which attachments took part in the summary but whose original media is not in the active context".

## Security and errors

Key error codes:

- `attachment_not_found`
- `attachment_outside_workspace`
- `attachment_too_large`
- `attachment_unsupported_mime`
- `attachment_model_unsupported`
- `attachment_read_failed`

Logs and events:

- Record the attachment count, MIME, size, hash prefix, parse result and degradation reason.
- Do not record full base64, full file content or full private user content.
- All attachment parsing, artifact writes and provider transforms carry the same `traceId`.

## Implementation phases

### Phase 0: spec and fixtures

1. Freeze this spec, and add the relation of attachments, the compact boundary and fork artifacts to `docs/design/v2/rewind-compact.md`.
2. Add test fixtures: small text, large text, PNG, JPEG, WebP, empty base64, corrupted image, PDF, SVG, directory, missing file, path with spaces.
3. Define default threshold constants and error codes, with no new environment variables.

### Phase 1: contract and projection skeleton

1. Extend `ModelInputMessage`, the JSON schema and the session event payload of `@spark/contracts`.
2. Extend the session `FilePart` metadata, keeping old part JSON readable.
3. Add `MessageProjector`, which projects stored messages into provider-neutral `MessageContentBlock[]`.
4. Update `MessageHistory` to support user content blocks while keeping the plain-text path compatible.
5. Unit tests cover plain-text compatibility, the block JSON schema, the unsupported modality fallback and the `stripMedia` placeholder.

### Phase 2：Attachment artifact store

1. Extract from the existing `ToolArtifactStorePort`, or add, an `ArtifactStorePort`, supporting binary/text artifacts, metadata, hash, size, MIME and stream/buffer reads.
2. The SQLite part saves only the artifact URI and metadata, not large base64.
3. `NodeToolArtifactStore` can keep serving tool text products; user attachment media uses the same infrastructure or a sibling namespace, for example `cli/attachments/<sessionId>`.
4. Add an artifact GC design entry: this phase may only do an unreferenced query, with no automatic deletion.
5. Unit tests cover write, read, hash dedup, missing-artifact fallback and cross-platform paths.

### Phase 3：Prompt expansion / attachment resolver

1. Add `AttachmentResolver`, which accepts `UserAttachmentInput` / `FilePart` and outputs synthetic text parts, file parts and artifact refs.
2. A `text/plain` file goes through Read-equivalent semantics, supporting preview/truncated.
3. image/PDF go through MIME sniff, size gating, artifact snapshot and data URL projection preparation.
4. SVG goes through the text path; a directory goes through a summary or an explicit error.
5. A resource link is read through the MCP/resource adapter, and a stable error text is generated on failure.
6. Unit tests cover path normalization, MIME sniff, empty/bad data URL, over-limit, missing and resource failure.

### Phase 4: entry integration

1. The Bootstrap API supports `submitPrompt(string | UserPromptInput)` and `sendInput(string | UserPromptInput)`.
2. The CLI adds `--attach <path>`, and multiple occurrences generate `FilePart`s in order.
3. The TUI supports an attachment draft list and virtual placeholders, and deleting a placeholder deletes the part in step.
4. The Spark app-server accepts `text`, `resource_link` and embedded image/resource; audio/video keep returning a stable unsupported.
5. All entries go through the same resolver, with no duplicated read logic.

### Phase 5：Provider transform

1. Update `toAiSdkMessages()` to support text/image/PDF/file preview.
2. Gate image/PDF by the model catalog's `modalities.input` or the existing supports fields.
3. Implement the tool-result media strategy: if supported it stays in the tool result, otherwise a synthetic user message.
4. The provider transform does not read local files directly and gets the provider payload only through the artifact store.
5. Unit tests cover image-capable, non-image, PDF-capable, tool-result media, empty base64 and unsupported modality.

### Phase 6: compact, overflow and rewind/fork

1. compact calls `MessageProjector` and forces `stripMedia: true`.
2. The compact boundary records attachment statistics, `attachmentMessageIds` and the stripped refs.
3. context overflow recovery uses the same strip-media projection and does not parse local files again.
4. rewind cleanup removes only message/part references, with the artifact GC delayed.
5. fork copies part metadata and shares the immutable artifact, and a missing artifact turns into a fallback.
6. Update `docs/design/v2/rewind-compact.md`, merging the above rules into the existing compact boundary and file checkpoint design.
7. Unit tests cover compact stripMedia, resume after compact, rewind to a part, no mistaken artifact deletion after rewind, and the fork missing-artifact fallback.

### Phase 7: debug, observability and wrap-up

1. The debug event shows the attachment count, MIME, size, hash prefix, storageKind, projection result and degradation reason.
2. The trace covers the resolver, artifact write/read, provider projection, compact strip and rewind cleanup.
3. Documentation adds the user-visible behavior: which files enter the model and which keep only a preview/metadata.
4. Add OpenAI, Anthropic and OpenAI-compatible compatibility tests according to provider differences.

## Test requirements

Before finishing the implementation, at least run:

```text
npm run lint
npm test
```

Must-test scenarios:

- Plain-text messages still keep the existing behavior.
- A user message formed from an empty string, empty array or empty text parts becomes `"(no content)"` on the provider wire; spaces, newlines, non-empty text and media-only content stay unchanged.
- A user message containing both text + image.
- An image-capable model receives the image part.
- A non-image-capable model returns a stable error or a stable degradation.
- Empty base64 / corrupted images are not sent to the provider, and a stable error text is returned.
- PDF model capability gating and fallback.
- SVG handled as text.
- A tool result image is converted correctly under providers that support / do not support tool-result media.
- compact stripMedia replaces media with placeholder text.
- The compact boundary records the attachment message ids and strip statistics.
- After context overflow, large files are not re-read, and the artifact/fallback is reused.
- conversation rewind does not delete the attachment artifact at once.
- file-only rewind does not change the submitted attachment snapshot.
- fork keeps or degrades attachment references.
- Local file paths resolve across platforms, and Windows/macOS/Linux separators and paths with spaces do not break.
- Large files do not enter the model context directly, but as artifact/ref + preview.
- After session resume, attachments are not lost, duplicated or wrongly replayed.
- A Spark app-server unsupported content block returns a stable invalid params.
- Logs and events do not leak base64 or full file content.

## Composer PDF alignment (2026-08-29)

Composer PDF uses a standalone `TurnAttachment.type = "pdf"` and the shared
`SparkPromptPdfAttachment`. Local/remote paths and Web V4 bytes are all validated at admission for MIME, the 20MiB
boundary and the `%PDF` magic, and written into a durable artifact; the session `part.data` keeps only the FilePart's
`forge-artifact://` link, MIME, file name and metadata. `pdf-cache/<sessionId>/` is the path used by requests and preview for a
rebuildable derived `.pdf` path, not written into the DB, snapshot or replayable event.

Cold resume and model switching re-materialize the path artifact-first; when `supportsPdf=false`, the PDF data is
omitted before the provider request and `[PDF: source: <path>]` is kept, and when switching back to a supporting model it is restored from the same artifact. The Composer and
the sent row keep the document card form, but uniformly use PdfViewer and an attachment range
read authorized exactly by row/part; relay/main does not store PDF bytes or session business state.
