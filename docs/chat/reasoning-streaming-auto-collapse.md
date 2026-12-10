# Reasoning Inline Streaming Summary

## Background

The assistant thought / reasoning block itself already says "the model is thinking". During streaming it stays collapsed by default, and the trigger shows the raw streaming content right after `Thinking ·`; the summary hugs the label, grows with the content, and uses at most the remaining space on the current line. The user can still expand it to see the full content.

## Rules

- A thought block with `isStreaming=true` stays collapsed by default; the trigger's `Thinking` copy keeps using `animated-gradient-text`, a light text gradient, with no new color token.
- The collapsed format is `Thinking · <streaming content>`. The Chinese running-state label uses “正在思考”, the completed-state label uses “思考”; English keeps `Thinking` / `Thought`.
- Streaming content derives summary snapshots at newline boundaries without converting newlines to `<br>`: new tokens on the same line update in place; when the next non-empty line appears, the old line exits upward and the new one enters from below. The vertical transition reuses the tool summary queue and cadence (300ms animation, 500ms dwell, at most the current item plus two pending items); on main-thread jank or reduced motion it converges straight to the latest line.
- The current-line summary viewport hugs the separator dot, never using `ml-auto` or `text-right`. Before the content fills up it grows left to right; once the viewport reaches the remaining width beyond the label and arrow it stays single-line and scrolls to the end after every streaming update of the current line, shifting old content left so the newest token stays visible.
- On horizontal overflow, the viewport fades out with a 16px mask on both left and right; without overflow no mask is attached, so short content edges never fade. Overflow state must be re-measured whenever the container or content width changes.
- The streaming summary text uses the secondary text color `text-foreground-subtle`; the icon, separator dot and arrow keep using the weaker `text-foreground-subtlest`.
- Expanding a thought mid-run switches the header to `icon + **Thought** + · + duration`, hiding the single-line streaming summary and its horizontal mask; the duration counts from the start of thinking and updates every second, while the full thought keeps streaming below.
- The completed state shows `icon + **Thought** + · + duration`; the three text nodes use `gap-2`, in Chinese a bold “思考”, a normal-weight separator dot and a normal-weight “持续了 N 秒”.
- The English duration shows directly as `N seconds`, with no `for` or `took` added; e.g. `Thought · 2 seconds`.
- Tokens arriving on the same line update the current text node directly; only non-empty newline boundaries use the same vertical roll and summary queue as Explore. When reasoning completes, switch immediately to the existing `Thought · duration` completed summary and clear the pending content.
- After the user expands, the full thought keeps streaming and follows the existing newline, wrapping and bottom-pinning rules; the collapsed state's `whitespace-nowrap` must not affect the expanded content.
- The user can still manually expand a completed thought to view its content.
- The expanded thought content shows edge masks only when it actually scrolls vertically: at the top only a bottom fade, in the middle both top and bottom fades, at the bottom only a top fade.
- The expanded thought content follows the bottom by default; once the user actively scrolls up off the bottom, bottom-pinning pauses, resuming when the user returns to the bottom.
- When `open` is controlled, respect the externally passed state, handling only duration sync and deferred content unmount.

## Streaming summary state and regression (XSG03)

`QueuedSummaryContent` manages only the playback state of summary identity switches. While the current summary key is unchanged, the body, secondary content and tail count derive from the current input instead of being copied token by token into React state inside an effect; with animation off, grouped preview and reduced motion the input shows directly. The reason: continuous synchronous projection commits plus in-effect content copying keep leaving pending updates behind, triggering React #185.

```text
Content updates with the same key → show the latest input directly, keep the same text node, no vertical animation replay
New key → current item + two pending items → 300ms transition + 500ms dwell
Animation off / reduced motion → release playback state and timers → show the latest input directly
```

As a flex summary child, the thought block is allowed to shrink; the internal streaming viewport must not be pried open by the default min width. The horizontal overflow check calls the state setter only when the boolean changes; the equality check sits before dispatch, never submitting a token-by-token updater that returns the old value.

Animation snapshots hold only committed input; when the current item later leaves the input position, it keeps its last committed body and count. Same-key content updates of a waiting item replace the original snapshot; when the queue is full, keep the next entry and replace only the last queue-jumping item. Re-enabling animation after disabling must not restore the old queue or flash back the old body; after the component unmounts, timers no longer advance.

The browser regression uses production React, the real `ReasoningTrigger` and consecutive grouping, covering 200 consecutive synchronous updates, standalone and two-layer summaries, same-key text node retention, non-empty newline / summary key switching, pending-item refresh / bounded queue, disable / re-enable / reduced motion, the completed state and unmount cleanup. Desktop and phone sizes, light and dark themes, Chinese and English all share this contract; the regression validates display only, never treating synthetic updates as a real remote-control network replay.

## Compatibility

This change affects only UI-layer thought / reasoning display; it never modifies Spark Protocol, message snapshots, desktop continuous or mobile replayable semantics. Mobile Web and desktop consume the same message parts, sharing the default-collapsed and single-line in-place streaming summary rules.
