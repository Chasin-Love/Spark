# Markdown table scroll mode toggle

## Background

Markdown tables now use a virtual horizontal scrollbar to hide the native scrollbar, and support borrowing space leftward and extending rightward to the chat root's available boundary. Enhanced scrolling suits very wide tables, but making ordinary tables occupy extra horizontal space by default changes the reading rhythm.

## Goals

- A table computes its borrowable horizontal space from the nearest `data-markdown-table-layout-root` message content root; the legacy `chat-view` selector is only a compatibility path.
- Every markdown table has its own horizontal scroll mode toggle.
- The table root container explicitly sets `my-0`, overriding block margins the Markdown typography context might inject.
- Enhanced scrolling is off by default, but the virtual scrollbar stays.
- With enhanced scrolling off, the scroll track width is computed from the `data-markdown-table-frame` width: no leftward borrowing, no rightward extension.
- With enhanced scrolling on, the existing expansion logic is reused: the scroll track width is `frameRect.width + rightDistance - rightInset`, leftward borrowing is allowed, and the content max width gains the borrowed left width.
- The long-table sticky scrollbar rules are unchanged: it sticks to the bottom only when the table's own height exceeds 80% of the vertical viewport, and it keeps avoiding the bottom input area/panel.
- V4 virtual rows are positioned via `transform`, so native browser `position: sticky` cannot work relative to the timeline; the long-table scrollbar must compute vertical compensation from the timeline's visible bottom edge and the actual `data-v4-composer-dock` height, clamped within the current table's top/bottom bounds. The old ChatView keeps supporting `--chat-bottom-dock-height`.
- `data-markdown-table-virtual-scroll-sticky` is the stable semantic contract for sticky mode; E2E must read that state and verify sticking with post-scroll geometry, never `getComputedStyle().position`, because V4 deliberately implements it with `relative + translateY`.
- The "short table doesn't stick, long table sticks" contrast must run in a fixed, tall-enough window, so a short table does not also exceed `80%` of viewport height because the test window is too short, which would make the case verify the wrong precondition; when the target size exceeds the current display's work area, E2E must converge to the work-area limit instead of waiting for a window size the OS will never accept.
- When the virtual scrollbar switches back to visible because horizontal overflow appears, it must rebind the vertical timeline listener and geometry observation; relying on sticky-mode state alone is not enough.
- The V4 composer dock can grow dynamically from the input, attachments, or panels, so sticky compensation must observe dock size directly and rebind observation when the dock node is conditionally mounted/replaced.
- The `data-v4-back-to-bottom-anchor` floating button that appears when the timeline is off-bottom also belongs to the bottom avoidance zone; sticky compensation must additionally subtract the button height plus `8px` spacing, and button mount/unmount must trigger recompute.
- Within one round of geometry measurement, the virtual scrollbar's visibility must be decided only by the stable floating-point layout track width, not by re-reading the DOM track width after conditional mounting.
- A horizontal overflow state change may only toggle the virtual scrollbar's visibility and interactivity; it must not mount/unmount nodes or change vertical footprint, so it does not disturb the V4 timeline's `scrollHeight` / `scrollTop`, bottom-following state, or session scroll memory.
- The V4 composer fade-out mask must hang on the timeline-wide message mask layer; body column width, centering, and horizontal panel offsets are handled separately by `data-v4-timeline-virtual-history` and the live tail. The mask layer cannot reuse the body column's `max-width`, or the parts of enhanced mode extending past the body column on both sides would be clipped by the CSS mask.

## Interaction

When the outer sidebar or window changes width continuously, the table and virtual scrollbar follow the current layout without stacking a 200ms catch-up transition on every intermediate width. A user-initiated enhanced-scroll toggle keeps the 200ms ease-out size transition. Both use the same geometry and scroll-position owner; animation must not affect copy, download, preview, sticky avoidance, or the horizontal scroll range.

The toolbar adds a mode button to the right of the "Preview table" button:

- It shows only when the table overflows horizontally at normal frame width and enhanced mode can provide extra visible width or left-borrowed space.
- When off, the button means expand the table scroll area.
- When on, the button means retract to the normal table scroll area.
- The mode only affects the current table instance, not other tables.
- Once enabled the button stays visible so the user can retract; after retraction, if enhanced mode has no benefit at the current size, the button hides.
- The virtual horizontal scrollbar node always stays mounted with a fixed vertical footprint; with no horizontal overflow it only switches to invisible and non-interactive, never unmounts. With horizontal overflow it still shows only after hovering the current `data-markdown-table-frame`, so normal reading is not visually distracted.
- On expand/retract click, only a content max-width change with no leftward borrowing uses the light transition; once leftward borrowing happens, both the content layer's displacement and max width take effect immediately, so the table does not slide left or stretch from the added width. The virtual scrollbar track width still uses the light transition; with system reduced motion on, transitions are cancelled.

## Calculation

The V4 timeline scroll viewport must be marked `data-markdown-table-layout-root="true"`. The marker only expresses the horizontal layout boundary a table may expand into; it carries no session-state semantics. The root node provides responsive safe insets via `--markdown-table-layout-left-inset` / `--markdown-table-layout-right-inset`; when a Conversation turn map exists the left inset must at least cover its `48px` occupied width, and the right inset stays `16px` on desktop and `8px` on mobile Web. A table must not mistake the centered message content column for the expansion boundary.

Normal mode:

- `scrollbarWidth = frameRect.width`
- `viewportMaxWidth = frameRect.width`
- `maxViewportLeftOffset = 0`
- `viewportLeftOffset = 0`
- `virtualScrollLeft = realScrollLeft`
- `virtualScrollMax = tableWidth - scrollbarWidth`

Precision invariants:

- `scrollbarWidth` keeps `getBoundingClientRect()`'s sub-pixel precision, and the same value goes into both the CSS width and the `virtualScrollMax` calculation.
- The existing `virtualScrollMax > 1px` display threshold is kept; the fix neither widens nor narrows the product semantics of horizontal overflow.
- The DOM track's actual width only feeds thumb ratio and visual position calculations; it must not conversely decide whether the track itself mounts.

Enhanced mode:

- `scrollbarWidth = frameRect.width + rightDistance - rightInset`
- `viewportMaxWidth = scrollbarWidth`
- `maxViewportLeftOffset = max(0, frameRect.left - rootRect.left - leftInset)`
- `viewportLeftOffset = min(virtualScrollLeft, maxViewportLeftOffset)`
- `virtualScrollLeft = viewportLeftOffset + realScrollLeft`
- `virtualScrollMax = tableWidth - scrollbarWidth`
