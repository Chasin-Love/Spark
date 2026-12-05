# Chat View Composition

> **Historical status**: this document records the pre-V4-migration split plan for `ChatView`; the related components and hooks have been deleted.
> The current page composition entries are `packages/ui/src/v4/SessionPane.tsx`, `V4ChatPane.tsx`,
> `ConversationTimeline.tsx` and `ConversationComposer.tsx`; the text below is not the current implementation spec.

## Goal

`ChatView` and `ChatViewConversation` are split along domain boundaries, reducing single-file wiring complexity and letting the bottom input area, message scroll area, history backfill and scroll state machine evolve independently.

## Layered responsibilities

- `ChatView` is the page composition layer: it collects hooks/state, decides the display branches of summary, empty, conversation and composer, and owns the message area's `scrollRef` and `contentRef` DOM structure.
- `useChatViewGoalVerificationSummaries` takes over goal verification summary caching and runtime/message summary merging, so `ChatView` does not maintain summary dedup details directly.
- `useChatViewSummaryPanelRoom` takes over the summary panel inline layout's ResizeObserver and available-width judgment, and `ChatView` only consumes `hasInlineRoom`.
- The official-version safety check's auto-recovery and retry flow is taken over by a dedicated hook, keeping provider/workspace dependency injection and keeping recovery side effects out of the page render branches.
- `useChatViewStartPlanQuotaBanner` takes over the Start Plan quota/concurrency banner's error takeover, dismiss key, submit blocking and auto refresh.
- `useChatViewRestoredHistoryPreviewCutoff` takes over the preview card disable window during history restore, so async height backfill from restored messages does not disturb the first screen.
- `ChatBottomDock` is the chat bottom dock: it owns `chat-composer-region`, the sticky bottom layout, error/quota/queue hints, permission and Q&A dialogs, and the assembly of `ChatViewComposer`.
- `ChatViewConversation` is the message content area: it owns the history loader, message turn groups, find highlights and fork anchors, renders no `overflow-y-auto` container, and holds no bottom dock slot.
- The V4 Conversation main scroll container carries only vertical scrolling and must use `overflow-x-hidden overflow-y-auto` together; wide content like tables and code blocks gets horizontal scrolling from its own inner scroll container, and horizontal scrollbars must not leak into the whole conversation.
- `ChatConversationContent` later takes over turn group rendering, the history loader and remote-control generation placeholders, without holding scroll state.
- `useChatConversationScroll` later takes over bottom-lock, scroll memory, the scroll-to-bottom button, ResizeObserver and positional scroll boundaries.
- `useChatConversationHistory` later takes over the top sentinel, history backfill and the post-backfill scrollTop restore.

## Boundary rules

- `ChatView` renders `scrollRef -> contentRef -> ChatViewConversation + ChatBottomDock`; DOM ownership of the scroll container and content container does not sink into conversation.
- `contentRef` uses `flex min-h-full flex-col`, and the conversation wrapper uses `flex-1`; without a scrollbar, flex leftover space pushes `ChatBottomDock` to the bottom, and with a scrollbar the content naturally grows and sticky keeps working.
- `chat-composer-region` stays inside `contentRef` and sticks to the bottom of the scroll container with `sticky bottom-0`.
- `SessionPane` shows the Goal, Todo, Git and Activity status pills above the input box, with layout constrained by the named `conversation` container. The pills and overlays must not shift the message column, backfill entry or input area horizontally; the `auto / panel / mini` modes are no longer offered.
- The main column width is defined uniformly in `conversationLayout.ts`: a bound session uses `w-full max-w-6xl` to fill the available width under a shared cap, staying centered; a new draft uses `max-w-2xl`. Status bar details follow the [状态胶囊规格 (status pill spec)](chat-summary-panel.md).
- A normal conversation's composer dock keeps `px-2`; the bottom `16px` gap comes from the timeline root container's `pb-4`, outside the scroll viewport. The dock itself no longer keeps bottom padding, the input box stays `sticky bottom-0` in the same scroll viewport, and the scrollbar extends to the input box's bottom edge. The draft centered layout and the overlay's input-area height avoidance are unchanged.
- Each message turn defaults to `px-4`; once the named `conversation` container reaches `md`, horizontal padding grows via `@md/conversation:px-6`, and the inverted `@max-md` or viewport `max-md` are no longer used.
- The message layer uses no mask or fade and adds no bottom background shield; the scroll viewport clips with native overflow, and the bottom gap is not part of the scrollable area. Messages may pass beside the input box and outside its rounded corners, but never appear between the input box's bottom edge and the panel's bottom edge. The mask removal drops the per-scroll style writes, the dedicated ResizeObserver and the related measure pause/resume logic; the virtual list, bottom-stick, history positioning and scroll memory keep their existing owners.
- The "scroll to bottom" button renders as an internal slot of `ChatBottomDock`, with its click behavior provided by the scroll state machine held by `ChatView`.
- The remote-control chain only affects rendering and history backfill strategy; replayable restore semantics do not spread into the desktop continuous scroll main chain.

## Migration order

1. Extract `ChatBottomDock` first, reducing `ChatView`'s bottom dock JSX.
2. Extract composer banner/dialog subcomponents, further shrinking the region props.
3. Extract `ChatConversationContent`, separating turn group rendering from the scroll state machine.
4. Extract `useChatConversationHistory`, maintaining history backfill and post-backfill scroll restore separately.
5. Extract `useChatConversationScroll`, migrating bottom-lock and scroll memory last.
6. Extract `ChatView`'s summary derivation, summary panel inline width watching, safety-check auto-recovery side effects, Start Plan quota banner state and history-restore preview cutoff, leaving the main component with only page wiring.
