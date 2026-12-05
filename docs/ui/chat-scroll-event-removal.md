# Chat Scroll Events (current facts)

The old "remove onScroll/ResizeObserver" plan has been superseded by the V4 virtual timeline. The current `ConversationTimeline` uses:

- `onScroll` to judge the user's position and follow-bottom;
- `ResizeObserver` / dynamic measurement to maintain streaming row heights;
- the virtualizer to control visible turn rendering;
- the scroll-to-bottom button to help the user resume auto-following.

These events only maintain UI view state and must not affect the conversation seq/projection.
