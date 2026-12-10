# Chat Find Placement

The in-task find box opened by `Cmd/Ctrl+F` belongs to the current chat area, not the global window title area.

The find box should render inside the visual boundary of the workspace conversation panel, above the chat content and horizontally centered. On desktop it mounts directly on the conversation panel; on mobile Web remote control it mounts through the shell's separate chat overlay slot, so the overlay still follows the chat content area without becoming a descendant of the chat body DOM. This way desktop keeps following the chat column when the sidebar, Git/Browser side pane or terminal splits are open, and mobile does not occupy the global navigation or window button area.

The find state is still held centrally by `App`, continuing to drive chat body highlighting and file-change highlighting. `TaskFindDialog` only handles input, scope switching and result navigation, adding no cross-end runtime state and not changing the desktop continuous or web remote replayable message chains.

Icon buttons inside the find box must provide tooltips. Result navigation buttons should show a tooltip even when disabled with no results, so a pure-icon control's meaning is never invisible. The search-scope toggle button's tooltip uses the fixed text "toggle search scope: conversation/files", while the button's own `aria-label` still expresses the scope the next click will switch to.

## Mobile Web overlay drawer layering

When mobile Web opens the Git/Browser side pane, the overlay drawer sets the underlying chat surface to `inert` and `aria-hidden`. That isolation is an existing safety boundary preventing controls under the mask, such as the composer and model picker, from still responding to clicks; it must not be removed or relaxed for the find feature.

`TaskFindDialog` must be hosted by the separate `chatOverlay` slot of `WebRemoteControlMobileShell`. That slot is a sibling of the chat surface and the side pane overlay, does not inherit the chat surface's `inert` / `aria-hidden`, and uses a layer above the drawer mask. After switching to the file-change scope, the input, previous/next, scope toggle and close buttons must all stay focusable and clickable; switching back to the conversation scope reuses the same component instance and local query/scope state, without remounting by moving the component between the chat tree and the drawer tree.

The following approaches are rejected:

- Removing the chat surface's `inert`: it would restore click-through of controls under the mask, breaking the existing mobile interaction isolation.
- Migrating the component between the chat tree and the side pane tree by find scope: it would externalize the scope and remount the component, raising the risk of losing query, focus and navigation versions.

The mobile DOM regression must prove the find overlay sits outside the `inert` chat surface and that interactive controls survive opening the side pane. The desktop pending E2E keeps proving real conversation/Git scroll re-centering; until independent mobile replayable E2E infrastructure exists, the desktop case is not presented as phone-end end-to-end proof.

## Escape priority

chat placement uses a window bubble-phase listener to complete Escape close semantics. The listener must check `event.defaultPrevented` first: when an active nested overlay or control has already consumed Escape, the find box stays open; only an unhandled Escape makes the find box call `preventDefault()` and close. Tests must cover both the handled and unhandled paths.

## Result navigation semantics

The find state must distinguish "which hit is currently selected" from "the user newly issued a navigation". The query and hit index describe the current selection; an independent, monotonically increasing navigation request version describes whether the user asked to locate again. `(query, activeIndex)` alone cannot decide whether to scroll, because with a single hit, previous, next, `Enter` and `Shift+Enter` all wrap to the same index.

The following entries must use consistent semantics:

- Clicking the previous or next result.
- Pressing `ArrowUp`, `ArrowDown`, `Enter` or `Shift+Enter` in the search input.
- Both search scopes: conversation body and file changes.

After the user scrolls away from the current hit, any result navigation entry must scroll that hit back to the viewport center even if the target index has not changed. With multiple hits, switching keeps following the existing wrap order; with zero hits, button and keyboard navigation entries stay disabled and produce no new navigation request version.

The navigation request version belongs only to renderer-local UI state; it never enters the session/task runtime, protocol, snapshot, queue or persistence. The conversation body and file changes each maintain their own version, avoiding triggering each other's scrolls when switching scopes. The text highlight hook keeps its DOM mutation dedup, but a new user navigation version must break through the scroll dedup of the same `(query, activeIndex, matchCount)`.

Desktop and mobile Web reuse the same `TaskFindDialog` and highlight hook, so the interaction semantics stay consistent; this change does not touch the message recovery boundary of `desktop-continuous` or `web-remote-replayable`.

Desktop replay returns a long body through a case-local Provider and verifies find after a real V4 submit and message projection. Do not inject history by calling the removed old message store setter; scroll observation uses the V4 timeline's own scroll container.
