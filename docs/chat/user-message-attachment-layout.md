# User message attachment layout

## Goal

In the conversation timeline, sent file or image attachments show above the user message bubble instead of taking space inside it. Desktop and mobile Web remote control share the same structure and display rules.

## Display structure

```text
User message row (right-aligned)
├─ Attachment area (when media, files, or context references exist)
│  ├─ Media card row: images + videos (interleaved in add order)
│  └─ Pill row: files → comments → web elements → PPT elements → conversation quotes
├─ Conversation bubble (when a visible prompt exists; width comes from the flex item's auto width, capped by the conversation container's max width)
└─ Message actions
```

Display rules:

| Attachments or context refs | Visible prompt | Result                                  |
| ---------------- | ---------- | --------------------------------------- |
| Yes              | Yes        | All attachments/refs side by side in one area, bubble below |
| Yes              | No         | Only the attachment area shows; no empty conversation bubble renders |
| No               | Yes        | Only the conversation bubble shows      |
| No               | No         | No conversation bubble renders          |

Images and videos share the media card row, shown first as `size-20` (80 CSS px) `rounded-xl` square cards interleaved in add order; the container uses no real border participating in the box model, drawing the border instead via a `::after` overlay that intercepts no interaction. The reference image is 2x, so the screenshot's physical pixel sizes are not used directly. A sent-state video, once its message row enters the virtual list's visible mount range, resolves its preview source by stable row target: Desktop local prefers the Main-precisely-authorized local path URL, other ends or an unavailable local path read a bounded video Blob; both show the first-frame thumbnail with a controls-free, muted, `playsInline` `<video>`, falling back to a video icon on read or decode failure. Every grid video thumbnail gets a centered play badge through the shared preview component: round, translucent black background, background blur, and a white play icon, with the overlay not intercepting card clicks. Images and videos enter the same media gallery; the navigation set only includes previewable media within the current user message and keeps the original attachment order; clicking any media opens it at its position, and previous/next plus the left/right arrow keys cycle between images and videos. Images keep the shared preview's zoom, drag, and download capabilities; videos use native `controls + playsInline` and do not inherit image transforms. Non-media files and code comments, web elements, PPT elements, and conversation selection quotes sit in the next pill row, ordered strictly "files → comments → web elements → PPT elements → conversation quotes". Items of the same type keep their original add order. Both tiers use `flex-wrap`, wrapping naturally and staying right-aligned when space runs out. Copy and edit actions remain below the whole user message content.

Sent videos are still authorized by stable row target: a Desktop local artifact/local_ref path must first be requested by the Host through Main `realpath` and added to the precise authorization set before a local media URL is generated; an absolute path and MIME declaration inside a Renderer URL do not by themselves constitute authorization. Only when an authorized local path is unavailable does it fall back to the chunked Blob, and the URL obtained when the message row visibly mounts is reused for both the first-frame thumbnail and gallery playback, avoiding a duplicate read on click. If the thumbnail read fails, the gallery may re-read when it first switches to that video. Switching to other media, closing the Dialog, or unmounting the message row must abort unfinished temporary reads, pause the current video, and release Blob URLs no longer in use. A read failure belongs only to the current video item; previous/next navigation and close capability remain. An image whose thumbnail read fails does not enter the previewable gallery, avoiding a content-free navigation item. Preview state belongs only to the renderer and is never written to the session, snapshot, queue, or protocol.

The attachment area splits only by visual type into the media card row and the pill row; files and the four kinds of context references remain direct DOM children of the same pill row, with no extra per-source layout containers and no `display: contents` to fake a flat layout. The attachment area and the prompt bubble share the same right edge.

Comments, web elements, PPT elements, and conversation selection quotes reuse the same context attachment pill shell. The shell uniformly owns the icon, name, group-delete entry, focus styles, and details overlay: `pl-3 pr-1.5` when a close button exists in the input, symmetric `px-3` when there is none in the conversation flow; the icon-and-name content layer only handles the `flex min-w-0 items-center gap-1.5` layout, with no extra corner radius or horizontal padding stacked on. The second-tier group-delete entry keeps its original interaction: a `size-5 rounded-full` ghost button hidden by default, shown on pill hover, its text switching from `text-foreground-subtle` to `text-foreground`, with an inner `size-3.5` X icon. Each type's component only provides its own label, icon, and detail list. The details overlay renders through a Portal and adds no layout node inside the message attachment container; its background and border reuse the Tooltip's `bg-tooltip`, `border border-border` tokens.

User attachments in the message flow sit on the right, so the four context-attachment detail overlays uniformly use `align="end"`, aligning the overlay's right edge with the pill's right edge and expanding leftward; attachments in the editor keep the default `align="start"`, avoiding a change to the input area's existing expansion direction.

## Acceptance criteria

- The attachment area and the bubble are both right-aligned within the user message row.
- Files, images, and context references are no longer children of the bubble.
- Image and video attachments use clickable `size-20 rounded-xl` media cards whose border is drawn by a `::after` overlay without taking card size; a failed image load shows a static image placeholder and is marked non-previewable.
- A sent video within a visible message row resolves a local URL or chunked Blob by stable row target and shows the real first frame with a controls-free `<video>`; the same source is reused with the gallery, unmounting the row releases only self-created Blob URLs, and read or decode failure falls back to a static video placeholder.
- Clicking an image or video card enters the same media gallery; previewable images and videos within one message support previous/next, left/right arrow keys, and wraparound in original attachment order, with no cross-message navigation.
- Image items keep zoom, drag, and download; video items use native `controls + playsInline`, and leaving a video pauses playback and resets image transforms.
- Sent videos are authorized by stable row target (`entityId` + original attachment index); Desktop local only plays canonical paths precisely registered by Main, and other ends read in chunks on demand. Read failures keep gallery navigation and retry; closing, switching, or unmounting aborts unfinished reads and releases Blob URLs.
- Every sent non-image file or reference uses a `bg-surface`, `rounded-full`, borderless pill container.
- A file pill's content shows as "FileDisplay file icon + file name"; file size and MIME type are not shown.
- An attachments-only message produces no empty bubble with background, border, and padding.
- With a visible prompt, the user message bubble sets neither `w-fit` nor `w-full` explicitly, keeping the right-aligned flex item's auto width. It defaults to `max-w-full` within the host's available width; once the named `conversation` container reaches `624px` (`max-w-xl`'s `576px` plus `48px` margin), it caps at `max-w-xl`.
- Desktop's hover/focus action bar and mobile remote's always-visible action bar behave as before.

## Input attachments

The input attachment area is explicitly split into two tiers: the first is "media (images/videos) → files", with the media group interleaved in add order; the second is "comments → web elements → PPT elements → conversation quotes"; each tier uses its own `flex-wrap`, and context pills must never share a layout row with media or files. Image and video cards use `size-12` (48 CSS px) and `rounded-lg`; when both have a local `objectUrl` they enter the same pre-send media gallery, clicking any media opens it at its position, and mixed image/video previous/next, left/right arrow keys, and wraparound follow the original add order. A video card shows its first frame from the local `objectUrl` and reuses the same round translucent-black blurred play badge as the sent state; the gallery uses the native player, and images keep zoom, drag, and download tools. Non-media files use an `h-12 w-fit max-w-full rounded-lg` content-driven card with a `rounded-md` file-icon base, showing the file icon, name, and extension, with `pr-6` reserving room for the top-right close button. The text area caps long names at `max-w-40`; the file name stays single-line truncated with an ellipsis, and hovering shows the full name via the native title. Add order is kept within each type. Images and files share the same `size-3.5 rounded-full bg-primary text-primary-foreground` primary close-button structure, uniformly pinned to the top-right at `top-0.5 right-0.5`; hidden by default on desktop and shown on attachment hover or keyboard focus of the button, and always visible on touch devices without hover.

The user message's inline editor reuses the two-tier attachment rules above: the first tier shows "media (images/videos) → files" even when the historical message's original attachment order had files first, keeping the media group's internal order and retaining the original attachment indices as the basis for deletion and submission; the second tier parses comments, web elements, PPT elements, and conversation quotes from the prompt's trailing protocol into context pills consistent with the main input, displayed in fixed order. The edit body shows only the visible prompt, not the raw context protocol; after context is deleted, submission re-serializes only the remaining context. Edit mode must not fall back to the sent message's `size-20` image thumbnails or file pills; a sent message's read-only styles are unaffected by edit-mode rules.
