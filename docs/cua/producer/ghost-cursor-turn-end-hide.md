# Ghost cursor: actively hide when a conversation turn ends

## Problem

The ghost cursor only fades out when the 20s activity lease (`kPointerActivityLeaseMs`) expires. When the conversation has ended and
the user has moved the target app away, the cursor still sits at the last action's position during the lease, looking like leftover ghosting
that contradicts the fact that "the Agent is no longer operating the computer".

## Decision

Reuse the PiP session lifecycle events the host already sends; no new protocol:

- The host (`packages/services/src/cua-permission-broker/cuaPipSessionService.ts`) sends, at each conversation turn's
  start/end, `turn-started` / `turn-ended`, and `session-closed` when the session closes; the PiP session coordinator inside the Helper
  (`createPipSessionCoordinator`) updates session state first, then calls the side effects.
- The Helper wraps this group of side effects with `withGhostCursorTurnEndHide`: `turnEnded` / `sessionClosed`
  are forwarded to the PiP scheduler as usual, and afterward, if **no session is running**, native `ghostHide()` is called.
- `ghostHide()` is session-level hiding: it clears the target, stops the timer and `orderOut`s the overlay, but does not turn off the enabled
  switch; the next CUA action restores visibility through the normal feedback path, no extra signal needed.

### Multiple sessions

When multiple conversations use CUA at once, hiding only happens when the last still-running turn ends, so conversation A ending does not hide the cursor of
conversation B, which is still operating. The criterion reads the coordinator snapshot (`status === "running"` in `snapshot().sessions`);
the coordinator has already set that session to a terminal state before calling `turnEnded`, so the snapshot reflects the post-end state.

### What it does not do

- The 20s activity lease is not shortened: the lease serves the thinking gaps between cells within a turn, and shortening it would flicker the cursor within one turn.
- No active showing on `turn-started`: showing the cursor with no action is meaningless, and the first action naturally shows it.

## Verification

- Unit tests: `withGhostCursorTurnEndHide` calls it exactly once when the last running turn ends or the session closes:
  `hideGhost`; it is not called while other sessions are still running; the original side effects are always forwarded and run before hiding.
- Real device: after a conversation turn finishes operating Maps and ends, the cursor disappears immediately; at the next turn's first action, the cursor reappears.
