# PiP Session Coordinator v2: Composite Capture of Related Windows

## Goals

v2 continues the session/turn authority of v1 and only fixes the mixing of macOS native window and PiP presentation
identity. One keyboard or element action may open an attached sheet/dialog; it has its own CGWindowID,
but still belongs to the same PiP presentation of the original top-level window.

```text
actual window 2310 (root) ───────────────┐
                                          ├─ presentationWindowId=2310 ── one PiP
actual window 2324 (attached sheet) ─────┘                            composite

actual window 2400 (independent root) ───── presentationWindowId=2400 ── second PiP
```

The state/frame of CUA tools stays bound to the actual window; only the PiP presentation uses the logical root window. The relation must not be inferred from shortcut name,
tool name or `include_screenshot`.

## Capture binding

`PipCaptureTarget` adds an optional `presentationWindowId`:

```ts
type PipCaptureTarget = {
  windowId: number;              // the surface actually focused/operated this time
  presentationWindowId?: number; // provable same-process logical root; equals windowId when missing
  pid: number;
  bundleId: string;
};
```

macOS capture walks up from the selected AX window along `AXParent` at most 8 levels. Only ancestors with the same PID and a non-zero CGWindowID are accepted;
the outermost valid ancestor is taken as the presentation root. Cycle, timeout, cross-process, missing ID or read failure all fall back to the
actual window ID. Linux/Windows keep `presentationWindowId === windowId`.

macOS 14.0/14.1 has no ScreenCaptureKit `includeChildWindows`, so it likewise keeps the
v1 independent surface display with `presentationWindowId === windowId`; identity and pixels are merged only on macOS 14.2+.

`window.window_id`, the screenshot frame provenance, the input target and the post-action state all keep reporting the actual window,
and `presentationWindowId` does not enter the model-visible window DTO.

## Strict native ABI

The public protocol is upgraded to version `2`, runtime id `zcode-cua-pip-session-v2`. The helper handshake is ready only when native
provides `pipStartVerifiedCompositeAsync`; without this ABI Auto-PiP is turned off, and falling back to v1 is forbidden
`pipStartVerifiedAsync`。

Composite start parameters are fixed as:

```text
(presentationWindowId, windowId, pid, bundleId, width, height, group)
```

The native panel registry, dismissal and capacity are keyed by `(group, pid, presentationWindowId)`; the controller
additionally stores the latest actual window ID, for double-click activation and diagnostics.

## Native presentation state

- New presentation: resolve the `SCWindow` of the presentation root and create one with `includeChildWindows=YES`
  ScreenCaptureKit filter。
- Same presentation, same actual window: refresh the filter and promote, no panel created.
- Same presentation, actual window changed: advance the capture generation, refresh the root filter and the actual
  activation target; keep the old last frame until the new first frame.
- Different presentation root: create a new panel under the existing multi-panel rule.
- After the sheet closes, the next root capture still hits the same presentation and refreshes to the root-only picture.

When root and actual differ and the composite filter cannot be established, an existing panel keeps its last frame; with no panel, Auto-PiP is
abandoned. The actual child must not be started as a second panel. A PiP failure does not change the CUA tool result.

## Presentation admission ordering

PiP session mode owns one producer-side presentation scheduler. The coordinator still synchronously validates
focus revision, turn sequence and capture binding, but native presentation start must be
serialized through the scheduler; different presentations arriving in parallel within the same turn must not compete directly for native's single-worker admission.

```text
new turn ── synchronous cancellation barrier (pipBeginTurn)
                         │
                         ├── invalidate the previous native start generation
                         ├── remove queued captures/terminal for the previous turn
                         └── release the mailbox wait for the superseded capture
                                              │
                                              ▼
coordinator ── capture(root) ── capture(sheet/root) ── terminal
                         │                  │
                         └── same key coalesce latest actual window
                                          │
                                          ▼
                             one native start at a time
```

- The capture key is `(sessionId, turnId, pid, presentationWindowId)`; for the same key in the queue only the latest is kept
  actual window。
- A completed terminal is queued after captures accepted before it; failed and closed run the native terminal effect after the in-flight
  start settles, and a late panel must not be revived.
- A new turn is the exceptional same-session cancellation barrier: `pipBeginTurn` must run synchronously before the lifecycle ACK,
  invalidate the old start with the native generation, and cancel the queued capture/
  terminal of the old turn. begin-turn must not be queued behind a capture Promise that may never settle; otherwise the protocol would
  return `applied=true` while the native window stays on the previous turn's green check.
- If `pipBeginTurn` throws, the barrier is not established: the old active capture must be interrupted, the
  new turn's coordinator state must not be committed, and `applied=true` must not be returned. After
  `native-reset-failed` is returned, the same lifecycle event may be retried; during the failure the new turn's
  capture binding is rejected by the old turn state, preventing the ACK and native lifecycle from diverging.
- native busy/false gets only bounded retries, must not call the global `pipStop`, and must not advance the generation of another in-flight worker
  .
- A focus group switch stays immediate and is not blocked by the presentation admission queue.
- The scheduler keeps at most 64 unique captures; over the limit the oldest background capture is dropped first, and lifecycle control is never
  dropped. This degradation affects only Auto-PiP and does not change the CUA tool result.

Native start admission must first obtain the single worker slot and then advance the request generation; the worker releases the slot before the Promise
settles. Only explicit lifecycle cancellations such as `pipStop`, `pipBeginTurn` and global disable may
invalidate the generation of an already admitted worker.

## Explicit attached-surface resolution

An explicit `window_id` must not search only `kAXWindows`. macOS checks, in order, top-level windows, the focused/main
window, and looks for the requested CGWindowID in a bounded surface-container graph of the same PID, 8 levels and 64 nodes; after a hit
the presentation root is computed along `AXParent`. NSOpenPanel, sheet, dialog and popover, even when not listed in
`kAXWindows`, must be attributed to the parent presentation as long as the AX relation is provable. A CG-only/custom window with no relation
keeps being shown independently by its actual ID, and parent/child relations must not be guessed from geometry, title or bundle.

## Pointer promotion ordering

An accepted pointer-down first updates, inside the event-tap thread, only the lead order protected by `g_pip_stack_mutex`, and then asynchronously
runs `orderFrontRegardless` on the AppKit main thread. The async commit is rechecked against membership, running, group visibility
and visibility epoch, and does not rely on the interaction generation that advances with drag/up. The internal arbitration
order and the WindowServer visual order must finally agree.

## Acceptance

- The `2310 -> 2324` in the `Cmd+Shift+G` trace produces only one presentation.
- The attached sheet and the parent window appear together in the composite PiP; after the sheet closes the same panel restores the parent window.
- Two independent top-level windows of the same PID still produce two panels.
- Double-click activates the latest actual window; close writes a presentation-root dismissal.
- Repeated post-action settle, out-of-order late frames and fast sheet open/close add no panel and do not flash back to an old picture.
- Two independent presentations captured in parallel in the same turn end with exactly two panels; busy admission does not drop the whole group.
- When the native start of an old turn does not settle, the completion badge is already cleared before the new turn ACK, the new capture is not blocked by the old
  Promise, and the old terminal must not arrive late and add the green check again.
- When native reset throws, the new turn returns `native-reset-failed` and the old capture mailbox is released;
  the coordinator does not consume the sequence/eventId of that event, and retrying the same event can commit after reset succeeds.
- Explicit capture of the root, an attached panel not listed in `kAXWindows`, and an independent top-level window gives a presentation count of 2.
- After clicking any visible panel, it becomes both the native lead and the WindowServer front panel.
