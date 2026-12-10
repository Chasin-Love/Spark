# MCP Tool Output Budget

## Background

MCP servers are external input sources, and tool results cannot be trusted on size by default. Previously MCP images were converted into model-visible inline image blocks; `resultBudget` only counted the placeholder text via `modelMessageContentToText`, so a large base64 image was not truncated at the tool-result layer. Although the main model request still has a 4 MiB media budget, a single ~2 MiB MCP screenshot could still exceed the provider/proxy HTTP body limit and trigger a 413.

## Goals

- MCP text results stay under `resultBudget`.
- A plain third-party MCP image whose base64 payload exceeds 200 KiB is no longer inlined into the model request.
- The retained `node_repl/js` is the trusted host tool of browser use; when its `nodeRepl.emitImage(...)` image exceeds
  200 KiB it is first compressed into the budget and on success still enters the model as an image block, instead of directly losing visual capability.
- An over-limit MCP image that cannot be compressed gets a local artifact copy saved, and the model only receives the artifact path/URI and a size note.
- When there is no artifact store, an over-limit image still must not be inlined; it must degrade to a text note.
- The session/task semantics of desktop `desktop-continuous` and phone `web-remote-replayable` are unchanged; this is a tool-result projection inside the agent runtime and does not change remote-control owner, queue or snapshot boundaries.

## Design

The MCP tool handler normalizes the result right after calling `McpPort.callTool`, instead of waiting for `formatModelContent`. The reason is the handler owns `artifactStore`, `sessionId`, `turnId` and `toolCallId` and can save a copy; `formatModelContent` only has the output and cannot write to disk.

Normalization rules:

1. When `type: "image"` and `data` / `mimeType` are valid, compute the UTF-8 byte count of the base64 payload.
2. When the payload is at most `200 * 1024` bytes it stays inline, keeping small images and the existing visual capability compatible.
3. For host images with `serverName=node_repl && toolName=js`, call `ImageProcessorPort.prepareForModel` first:
   - the base64 payload cap is fixed at `200 * 1024` bytes;
   - the decoded binary cap is fixed at `floor(200 * 1024 * 3 / 4) = 153600` bytes, guaranteeing the re-encoded
     base64 stays in bounds;
   - the longest-side cap is 2000, matching the readable size of the existing `Read` model images;
   - reuse the adapter's existing candidate sequence: keep format/PNG optimization, 2000-boundary scaling, JPEG quality ladder, PNG quantization,
     progressive scaling, and only finally a low-quality small JPEG as fallback; no second codec set may be added in the MCP bridge.
4. After a host image compresses successfully, it must be checked again against `<= 200 KiB` by actual base64 byte count, and only the transformed
   `data` / `mimeType` is handed to the model as an image block; the original image never enters the provider request.
5. Plain third-party MCP images get no CPU-intensive compression and go straight to the artifact policy, avoiding turning untrusted MCP
   payloads into a general image-decode attack surface.
6. When a host image lacks `ImageProcessorPort`, decode/compression fails, or the defensive recheck still exceeds the budget, it also falls into the existing tool
   artifact degradation. Prefer `writeToolResultBinaryArtifact` to save the decoded binary, and choose the extension by `mimeType`:
   `.png` / `.jpg` / `.gif` / `.webp` etc.; the model only sees the local path/URI.
7. The model-visible content block is replaced with text: noting the MCP image was saved, the local path/URI, the original size and the threshold.
8. If the current artifact store does not support binary writes yet, fall back to a text artifact: its JSON contains
   `dataUrl`, `mimeType`, server/tool names, the original base64 byte count and generation time.
9. If the artifact store is unavailable, replace with a text note explicitly saying no copy was saved, avoiding sending the large base64 onward.

### Scope and State Combinations

| Source         |  base64 size | ImageProcessor     | Result                            | State    |
| -------------- | -----------: | ------------------ | --------------------------------- | -------- |
| `node_repl/js` | `<= 200 KiB` | any                | original image inline             | accepted |
| `node_repl/js` |  `> 200 KiB` | compressed in budget | compressed image inline         | accepted |
| `node_repl/js` |  `> 200 KiB` | missing/failed/recheck over | original artifact or no-store text degradation | accepted |
| other MCP      | `<= 200 KiB` | any                | original image inline             | accepted |
| other MCP      |  `> 200 KiB` | any                | original artifact or no-store text degradation | accepted |

This change happens only in the agent tool-result projection stage; it adds no protocol fields, changes no session/task state, and does not distinguish
`desktop-continuous` from `web-remote-replayable`: both ends share the same budgeted tool result.

## Verification

- A small MCP image is still projected as an image block.
- A large MCP image is replaced with text; when a binary artifact store is supported the decoded image bytes are saved and the image path/URI is returned.
- An over-limit `node_repl/js` PNG/JPEG is compressed, when `ImageProcessorPort` is available, into an image block
  of at most 200 KiB base64, and no artifact is written.
- When host image compression fails or the result still exceeds the bounds, it is not inlined and the original image artifact is still saved.
- The real Jimp adapter covers both budgets, the 2000 longest side and 200 KiB base64, for PNGs in long-page screenshot ratios.
- An old artifact store can still fall back to a JSON artifact, and the model request contains no original base64.
- With no artifact store, a large image is still replaced with text and does not enter the model request.
- Run the MCP bridge and runtime tool loop related unit tests.
- Run `pnpm typecheck` and `pnpm lint`.
