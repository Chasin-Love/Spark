# MCP Apps Common Resource MIME Allowlist

## Goals and boundaries

When a plugin page reads common files like PDFs through `resources/read`, the existing allowlist rejects legitimate content before returning it to the page. This round extends the shared allowlist's explicit entries, keeping the current matching rules and resource boundaries; no new major-type prefixes like `application/` or `image/` are used.

The single rule source is `packages/shared/src/mcp-apps/resourceMime.ts`, still exporting the original interfaces like `MCP_APPS_UI_READ_RESOURCE_MIME_ALLOWLIST` from `contract.ts`. The list lives separately to keep the main contract's line-count boundary. The Agent's mcp-ui enforces the checks; the service bridge and plugin pages build no separate allowlist.

```text
Plugin page → instance credential and server ownership checks → MCP resources/read
         → MIME allowlist and 8 MiB total check → strip _meta → return to the page
```

## Accepted scope

| Category   | Accepted common formats                            |
| ---------- | -------------------------------------------------- |
| Existing   | `text/*`, JSON, PNG, JPEG, WebP, GLB, generic binary |
| Documents  | PDF, RTF, DOC/XLS/PPT, DOCX/XLSX/PPTX, ODT/ODS/ODP |
| Structured data | XML, YAML (including `application/x-yaml`)      |
| Images     | SVG, GIF, AVIF, BMP, TIFF, ICO, HEIC, HEIF         |
| Audio      | MP3, MP4 audio, Ogg, WAV, WebM audio, AAC, FLAC    |
| Video      | MP4, WebM, Ogg, QuickTime, MPEG                    |
| Archives   | ZIP, GZIP, TAR, 7z, RAR                            |
| Fonts and models | WOFF, WOFF2, TTF, OTF, JSON glTF               |

MIME matching ignores case, leading/trailing whitespace and parameters after the semicolon; otherwise it is exact. The existing `text/` prefix behavior is kept. Common MIME aliases of WAV, GZIP and ICO are listed explicitly, with no inference of arbitrary extensions or vendor types.

## Unchanged

- Unlisted MIMEs, empty MIMEs and blobs without a MIME are still rejected; explicitly declared executable types like `application/x-msdownload` get no new pass.
- Each result accumulates the UTF-8 text and base64-decoded bytes of all content items, capped at 8 MiB; over the cap the whole result is rejected, never truncated.
- The existing checks for instance credentials, server ownership, invalid instances, sandbox, CSP and download-save confirmation are kept.
- Only the resource is transferred; neither the host nor the plugin is guaranteed to have a decoder for the format; the resource `_meta` is not passed through to the page.
- No change to the UI, reload button, handshake or lifecycle. The desktop continuous and mobile replayable semantics are unchanged; when Web/remote is unavailable, the original capability boundary still applies.

## Regression verification

- Shared contract: common categories accepted; case and parameter compatibility; unknown types, forged suffixes and executable types rejected.
- Agent handler: a PDF blob and SVG text return as-is with `_meta` stripped; the total size, missing MIME and server ownership checks stay in effect.
- Electron integration: a real plugin iframe reads PDF/SVG through the App SDK, host, Agent and MCP process, verifying MIME and bytes; after an unknown type fails, the page can still read legitimate resources.
- Use the existing `mcp-apps-host-e2e.mjs --managed-only` to verify the managed Electron chain, never presenting this result as a full regression of all desktop platforms or mobile Web.
