# Image Preview Pointer Interaction Constraints

## Problem

The desktop fullscreen image preview uses a modal Dialog. While the Dialog is open, it sets the page root interaction layer to
`pointer-events: none`, and the Electron top area may also join window-drag hit testing; the image viewport further
captures the pointer while dragging. If the preview does not explicitly restore pointer hit testing, exit the drag region, or
leaves a pointer capture behind after dragging ends, the top-right download and close actions get no mouse hover or click feedback.

## Interaction boundary

```text
Electron native mouse events
        │
        ▼
image preview Dialog (pointer-events-auto + app-region:no-drag)
        │
        ├── top action buttons (must not be captured by the image viewport)
        ├── previous / next
        ├── image drag and zoom (released on pointerup/cancel/lostcapture)
        └── bottom zoom buttons
```

- The preview Dialog must explicitly use `pointer-events-auto` and `[app-region:no-drag]`.
- All clickable buttons must keep their existing hover visuals; the interaction fix must not change styles.
- Image dragging is handled only by the preview viewport and must not cover the overlay buttons' hit areas.
- The image viewport must clean up drag state on `pointerup`, `pointercancel` and `lostpointercapture`;
  resetting the preview must actively release any pointer capture still held.
- The top-right action area inside the Electron title bar range must uniformly declare `[app-region:no-drag]`,
  wrapping both the download and close buttons, so two adjacent actions do not form a discontinuous native hit region.
- macOS desktop uses `titleBarStyle: hidden`, and its native title bar hit testing cannot be offset by CSS
  `no-drag` alone; the top-right action area must sit wholly below the title bar. Web, phone, Windows and
  Linux use their own layouts and do not inherit the macOS safe spacing.
- Desktop and Web share this interaction boundary; the Electron-specific attributes should have no side effects on Web.
