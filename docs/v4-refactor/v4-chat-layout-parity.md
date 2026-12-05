# V4 Chat Layout Parity

## Background

The v4 conversation area has restored the old composer appearance, but the parent layout of the message list and composer still differs from z-code-2. z-code-2's conversation area puts the message content and the bottom input area in the same scroll container: the scrollbar reaches the very bottom including the input box, and the message main column and composer use the same max-width set.

In current v4, `ConversationTimeline` owns the scroll container itself and `ConversationComposer` is a sibling of `SessionPane`. The result: the scrollbar only covers the timeline, and the composer is not in the same scroll context; meanwhile row rendering has no unified main-content max-width, so text and tool output spread wider than the old version on wide screens.

## Goals

- In session state, the v4 message area and composer use the same vertical scroll viewport.
- The composer stays `sticky bottom-0` inside that viewport, so scrolling to the very bottom reaches the input box's bottom too.
- The composer's bottom `16px` gap is carried by the timeline root container's `padding-bottom`, outside the scroll viewport; the dock inner layer keeps no bottom padding. Messages no longer fade out and cannot scroll into the bottom gap. Session state keeps the existing input box background; the draft-state card with a context header still uses `bg-surface`.
- Message content, the empty-message hint, the back-to-bottom button and the composer reuse `conversationLayout`'s unified main-column layout; a bound session uses `w-full` at `conversation < 864px`, `calc(100% - 96px)` and `max-w-4xl` at `864px <= conversation < 1280px`, and `calc(100% - 384px)` and `max-w-6xl` at `1280px`; drafts use `max-w-2xl`. Message turns use `px-4 @md/conversation:px-6` responding to the conversation container, the composer dock's horizontal gap is `px-2`, and the bottom gap comes from the outer timeline.
- Keep v4 virtual scrolling, row measurement caching, bottom following and `loadOlder` semantics.
- Do not change the draft-state centered layout, nor the remote-control replayable / desktop continuous data chains.

## Layout chain

```text
SessionPane
  ConversationHeader
  body region
    ConversationStatusPanel
    shared scroll viewport
      virtual timeline content
        centered row column: conversationLayout
        unmasked virtual history + running live tail
      sticky bottom composer dock
        centered composer column: conversationLayout
    fixed bottom padding: 16px outside scroll viewport
  QueuePanel
  runtime/dialog controllers
```

## Implementation constraints

- `ConversationTimeline` keeps owning the virtual list and scroll anchoring logic, but gains a `bottomDock` slot that renders the composer into the tail of the timeline scroll viewport.
- An ordinary session moves the existing bottom gap from the dock inner layer to the timeline root container; no background child node is added, and the gap is not positioned by measuring the input box height. The Markdown table floating scrollbar still avoids the input area by its real geometry.
- virtual history, the running live tail and the header slot all use no mask; during fast scrolling, the upper and lower bounds are clipped by the fixed overflow viewport, never compensated through scroll callbacks. The bottom outer padding does not apply to a centered draft, a floating window, or a read-only timeline without a bottomDock.
- `SessionPane` in session state no longer renders the composer outside the timeline; draft state still renders it in the centered container.
- `ConversationTimeline`'s scroll ref remains the only scroll element, and `useVirtualizer.getScrollElement` is unchanged, avoiding scroll-state crosstalk across panes.
- A row's outer absolute positioning keeps `w-full`, with a new centered content column inside, avoiding changing how the virtualizer measures heights.
- `ConversationComposer` in session state drops its own horizontal padding, its width controlled by the outer dock; draft state and the context header card semantics are unchanged.

## Acceptance

- An SSR structure test can see the session-state composer rendered inside the timeline scroll viewport, carrying the shared dock marker.
- An SSR structure test can see the timeline row content column and the bottom dock both using the same set of `conversationLayout` layout classes.
- `pnpm vitest run packages/ui/test/v4SessionPaneLayoutParity.test.ts` passes.
- `pnpm typecheck` and `pnpm lint` pass; if unrelated failures exist in the environment, the commit message must list them.
