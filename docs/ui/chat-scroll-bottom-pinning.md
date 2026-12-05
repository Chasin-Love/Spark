# Chat scroll bottom pinning

> **V4 current fact**: `ConversationTimeline` owns the bottom-following and scroll-memory wiring; the memory module is
> `packages/ui/src/lib/chatSessionScrollMemory.ts`。

The V4 timeline maintains an explicit bottom-pinning state machine:

- `isPinnedToBottom=true` means the viewport is pinned to the message bottom; streaming output, thinking shimmer, and message layout changes auto-follow to the bottom.
- `isPinnedToBottom=false` means the user has left the bottom; streaming output must not override the user's current reading position.

```text
                         user returns to bottom / clicks "back to bottom"
                    ┌──────────────────────────────────┐
                    │                                  v
┌──────────────────────────┐  user scrolls up and can detach  ┌──────────────────────────┐
│ FOLLOWING                 │ ─────────────────────> │ DETACHED                  │
│ growth/shrink keeps pinning  │                        │ layout changes keep reading  │
└──────────────────────────┘                        └──────────────────────────┘
          │                                                     │
          │ running -> terminal: live tail virtualization,     │ terminal fold, measuring,
          │ "working" history auto-folds, dynamic measuring    │ virtualizer compensation
          └────────────── keep FOLLOWING ────────────────────────┴─ keep DETACHED
```

`FOLLOWING / DETACHED` expresses the user's scroll intent, not the instantaneous geometry from reading
`scrollHeight - clientHeight - scrollTop` each time. A terminal transition moves the running live tail
into virtual history and folds the "working" history into "worked"; the virtualizer's estimates, real measuring, and fold animations change
`scrollTop` across several consecutive layout phases. These changes are not the user scrolling up and must not misread `FOLLOWING` as
`DETACHED`.

## Behavior

- Opening a task first reads the scroll memory; if the memory says it was bottom-pinned before leaving, switching back scrolls to the bottom once and stays pinned; otherwise the saved historical reading position is restored. With no scroll memory, scroll to the bottom and enter the pinned state.
- After the user scrolls, if `distanceToBottom > 48px`, leave the pinned state immediately.
- When the user returns near the bottom or clicks the "scroll to bottom" button, the pinned state resumes.
- When a running assistant enters terminal, if it was still bottom-pinned before the switch, keep pinning through the live tail moving into virtual history, the assistant history auto-fold, and the later dynamic measuring.
- If the user has already detached, or starts an upward scroll in the same frame as the terminal layout change, user input wins; the terminal switch must neither restore pinning nor pull the viewport back to the latest message.
- In-conversation find, global search result highlighting, and fork anchors are positioning scrolls; the pinned state must be exited before triggering them, so the next streaming layout update does not pull the positioned result back to the bottom.
- The "back to bottom" button only shows when detached and a render unit exists; it never shows when the content has no vertical overflow.

## Scroll event priority

```text
Within one frame: user scroll intent > explicit positioning action > content/measuring/fold layout changes
```

| Event source                                    | when FOLLOWING        | when DETACHED             |
| ----------------------------------------------- | --------------------- | ------------------------- |
| wheel/touch/keyboard/scrollbar scrolling up away from bottom | switch to DETACHED immediately | keep DETACHED     |
| user scrolls back near the bottom               | keep FOLLOWING        | switch to FOLLOWING       |
| clicking "back to bottom" or submitting a new prompt that starts immediately | keep FOLLOWING and pin | switch to FOLLOWING and pin |
| live delta, terminal fold, virtualizer measurement compensation | keep FOLLOWING and pin | keep DETACHED, never take scroll ownership |
| find, turn navigation, fork anchor positioning  | switch to DETACHED first, then position | keep DETACHED |

## Implementation boundaries

- The conversation stream's scroll viewport uses `scrollbar-gutter: stable` to reserve native vertical scrollbar space, avoiding horizontal shifts when the scrollbar appears or disappears; desktop and phone Web share the same rule.
- Auto-pinning uses `scrollRef.current.scrollTop = scrollHeight - clientHeight`, avoiding jitter from continuous smooth scrolling during streaming output.
- When the user clicks "back to bottom" or submits a prompt that must land on the latest message, write an instant `scrollTop` and enter the pinned state immediately; within the same handling, the current session's pinning memory must be committed synchronously, not waiting for a later `scroll` or scope cleanup, so an immediate session switch still restores as "pinned".
- A `scroll` event may only change the pinning intent when tied to real user scroll input; `scrollTop` changes from the component's own pinning and from virtualizer/fold/measuring only update the geometry bookkeeping, never `FOLLOWING / DETACHED`. The user's upward scroll input is registered before the browser dispatches `scroll`, so even in the same frame as a terminal commit it takes priority and unfollows.
- The scroll memory only saves the renderer-local reading position and pinning intent; when a background task keeps streaming after switching away, switching back to an originally pinned task must re-pin to the bottom, so an old `scrollTop` is never mistaken for the user's historical reading position.
- User scrolling, scope changes, and timeline unmounts all save the current state; a scope change reads the old DOM through a React before-mutation snapshot and reconciles not-yet-dispatched up/down scrolls, so a fast "scroll then switch away" is never overwritten by the new session's DOM or mis-saved as pinned.
- On session restore, rows may arrive later than the session scope; the "back to bottom" button's visibility must be reconciled again once rows/measuring are ready. As long as the restore intent is detached and scrollable content exists, the button must be offered; it must never be permanently hidden because `rowCount=0` at the restore instant, nor may the viewport be visibly detached while the logic still shows pinned.
- session scope, lease, and rows must come from the same conversation: while the lease has not yet matched the target session, the timeline does not consume the old projection. When a non-empty tail window or unfinished measuring clamps the detached position to a temporary boundary, keep the original restore intent; re-land it once history fills in, and during that time prepend anchoring must not upgrade the temporary clamped position into the final reading anchor. Real user scrolling keeps the highest priority and immediately cancels the pending restore intent.
- Memory is isolated by workspace key, pane, and session/task scope, keeping at most 200 entries; it only lasts until the current renderer ends, never across refreshes, app restarts, or device syncs.
- This feature only affects the renderer's internal scroll position and does not change the task message semantics of desktop continuous or web remote replayable.

## Coverage decisions

- Accept the running -> terminal fold/virtualization path with `following=true`, plus the race paths of `following=false` and "user scrolling up in the same frame as terminal".
- desktop `desktop-continuous` uses controlled-stream E2E to represent real streaming and terminal timing; the final body uses long enough natural text to stably produce scrollable height even if the model ignores explicit line breaks.
- Phone Web and desktop share the renderer scroll state machine, with focused tests proving input sources and state priority; this fix adds no snapshot, queue, owner, relay, or `web-remote-replayable` state and never syncs desktop's renderer-local scroll position to the phone.
- The concrete content forms, themes, and locales of reasoning/tool/subagent do not change scroll ownership, so no cross-product is done; the E2E picks one foldable assistant history as representative.
