# CUA final image and pixel-coordinate integrity contract

Status: implementation contract

Frozen baseline: `3ee0eadbe3dfda41a65bf2ac1a0d4ab761311060`
（`origin/feat/cua-merge`）

Upstream design: CUA design document, revision 75 (V3).

producer implementation: workspace package `packages/spark-cua` (import baseline `zcode-cua@4a3c507dd16f3ed840e87bc92e709ce339e6a4f3`; includes image-first, transport-internal frame binding and raster-only recovery guidance).

The revision also includes the 0.5.7 producer surface simplification, final-raster/Zoom authority, WindowServer
screenshot clicking, window-event Ghost Cursor feedback, the Helper rename and `PERMISSION_REQUIRED` authorization guidance,
plus the 0.5.8 CUA target-app display metadata; do not roll back to any fork SHA.

## Goal

After the official CUA hands the image to the model, the model only returns:

```json
{ "type": "coordinate", "x": 496, "y": 331 }
```

`x/y` are integer pixels of the exact image the model actually received. The model does not choose Retina, DPI,
logical points, physical pixels, crop, zoom, window origin or display coordinate systems; all these differences are handled
internally by `@spark/cua` and the Helper.

This constraint only defines the "model picks a point from the image" path. When the model directly uses the
`state_id/index` in the accessibility tree, it may still pass an element target; an element target carries no image coordinates and must not be used as
a substitute encoding for image point-picking. The two paths stay explicitly distinct in the public schema.

## Cross-process timing

```text
Helper capture
    │ original raster + capture/pointer/topology provenance
    ▼
zcode-cua final crop/resize/encode
    │ register an immutable internal frame, return image + image_ref + hint
    ▼
Spark MCP bridge
    │ the official CUA image must keep bytes, size, orientation and block adjacency
    ▼
model provider request
    │ the model picks only integer x/y on the received raster
    ▼
zcode-cua transport synchronously binds current frame → registry → pixel-center projection
    → Helper second provenance check → native input
```

When any layer cannot prove this chain, the coordinate action must be rejected; it must not fall back to `screen`,
`normalized`, `state_image`, `screenshot` or "latest image" inference.

## Last-mile constraints

The generic MCP bridge currently omits, artifact-izes or source-specifically compresses images over the inline budget.
That is reasonable for ordinary MCP, but for an official CUA raster already issued a `frame_id`
it breaks the coordinate contract: the image the model sees may no longer be the image the descriptor points to.

So the official CUA needs an independent integrity gate:

1. The raster must be the first block of the tool result, with the `image_ref` text block immediately after; the bridge must not put any
   diagnostic/hook text before the raster, nor reorder or split this atomic pair.
2. The raster is already encoded to the 190 KiB budget in zcode-cua; Spark must not resize, crop,
   rotate, re-encode or replace it with artifact text again.
3. If the raster still exceeds the provider's explicit limit, the whole result fails closed; it is not allowed to keep only
   `image_ref` and continue allowing actions on that frame.
4. Each result allows only one final raster; the image bytes of the model-visible block must be kept byte-identical,
   and the MIME and dimensions must match `image_ref`. The byte digest the producer uses internally for frame issuance does not extend the
   public `image_ref`; the bridge carries the last-mile proof through byte-identity and an independent raster-header check.
   The check boundary is stated honestly: byte/shape checks happen at the MCP bridge (inbound) and executor attestation
   (outbound, fail-closed); the downstream provider projection does not re-check the attestation, but through the
   generic "adjacent paired text" structural rules (deferred media projection, media budget, compression placeholder) guarantees
   `image_ref` reaches the model adjacent to the raster, or they are removed together.
5. The special paths above may only be enabled when the unforgeable official CUA authority gate holds;
   a same-named third-party MCP cannot get this exemption.
   Internally the Host only uses `modelContentProtection=official_cua_frame_v1` to represent this authorization; no second
   preserve boolean that needs synchronized setting may be maintained. Structured media lacking this protection always goes through the generic budget.
6. A `PostToolUse` hook may only append bounded text after the protected media pair; it must not replace, reorder,
   delete or insert content between the image and `image_ref`.
7. When any reference, MIME, base64, file-header, size, budget or duplicate `frame_id` check fails, the
   bridge must atomically remove all CUA image/image_ref in this result and mark the result as an error;
   incomplete media must not keep being sent to the model.
8. No real JSON `image_ref` authority may appear in `structuredContent` - the authority belongs only to the content block
   immediately next to the raster, which binds the exact image the model actually received. When the producer derives
   `structuredContent` (for example the AX text for `nodeRepl.write(state.text)`), it must exclude the
   authority block, otherwise the same authority appears in two places and rule 7 would reject every screenshot-bearing observation.
9. The rejection surface splits into two routes that cannot be merged: the model only gets one generic prompt without `frame_id`,
   「重新截图」 (take a new screenshot), without any on-disk path (a rejected frame must not in turn become usable authority); the concrete reasons go on the result `_meta`
   key `zcode.cua/frame-integrity-rejections-v1`. The host `formatMcpToolResult` only reads
   one specific `_meta` key and never serializes `_meta` wholesale, so the reasons are diagnosable without entering the model context.
   The reasons must not live only in function-local variables: on 2026-09-11 on a real machine, rule 8 was violated, the reasons were discarded right after rejection,
   and the whole-channel failure of "every screenshot-bearing observation rejected by its own gate" stayed silent for a whole day.

## Helper provenance contract

The Helper must explicitly declare `frame_pixel_projection_v1`; capture returns the authoritative fields used to construct the
FrameDescriptor: captured raster size/crop, pointer rect/unit, app
owner, window_id/bounds, display identity and topology fingerprint.

The action RPC carries the projected point and the capture-time provenance. The Helper re-reads the
current owner/window/display/topology before native input; on mismatch it returns `stale_frame` with
`actuated=false`. Old Helpers, missing fields, Wayland, or X11
environments that cannot prove a 1:1 root grid only reject frame coordinates; the element/AX path stays available.

## Acceptance

- Official CUA small images and images near/over the generic 200 KiB threshold both keep the raster unchanged;
- adjacent `image_ref` and image blocks stay adjacent after the MCP bridge;
- unofficial MCP still follows the generic inline/artifact budget;
- `returnedBytes` is the sole aggregate of model-visible text and the real raster payload; no second
  `mediaBytes` state may be exposed or relied on. Appended hooks only add the actually-added UTF-8 bytes to the existing aggregate;
- coordinate actions have zero actuation when capture capability/provenance is missing;
- macOS Retina, Windows DPI-aware physical pixels and the provable range of Linux X11 have
  marker-grid evidence; Wayland and ambiguous X11 fail closed;
- `pnpm typecheck`, `pnpm lint` and related package tests all green.
- The producer pin must pass the frame-contract export and implementation-existence gates, and record the
  minimum baseline's merge relationship in the candidate provenance; when the version matches but the pixel contract is missing, it must be judged a packaging failure.
