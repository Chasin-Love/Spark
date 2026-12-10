# Spark interaction behavior

## Background

While Spark's current turn is still running, continued user input has two product semantics:

- Queue: treat later input as pending messages, sent automatically after the previous turn ends.
- Guide: hand it to Spark CLI's turn steering, injecting it into the current turn at the next legal model-step boundary.

`AppSettings.forgeInteractionBehavior` controls this preference; the default is `queue`. The Composer
no longer exposes a session-level "append mode" switch; the `config.followupMode` in the session projection is only the CLI/runtime's
current sync result of this app preference. After the user switches it on the settings page, already-open v4 sessions sync to the CLI via the
`setFollowupMode` command; newly created or prewarmed sessions via `createSession.config.followupMode`
inherit the current app preference.

## Behavior

`queue` is the default behavior. Busy/running inputs already submitted on desktop and mobile are both serially admitted by the CLI/runtime's
`CommandInbox`; renderer, host, relay and desktop main do not maintain a second authoritative
conversation queue. Desktop receives facts directly via `desktop-continuous`; mobile Web remote control recovers the same set of CLI facts via
`web-remote-replayable` snapshot/gap. The two delivery profiles do not change the consumption rules.

The queue consumption boundary is session ready, not the completion of any single timeline bar. `context_compaction`'s
`started` / `retrying` and `goal_verification`'s `started` all mean the current session still has
maintenance or referee activity running, and the normal queue must not auto-drain in these states. After a manual `/compact`
completes, if the session is already ready, queue consumption may continue; an auto/pre-request compact's `completed`
only means the pre-compaction finished, the original prompt may still keep running, and it must not be treated as a queue-ready boundary.

Goal mode additionally requires "the whole goal is met": `goal_verification completed` is only the final state of one
verifier attempt. When the verifier explicitly returns `passed: false`, the run continues into the next round of
goal continuation; when the verifier itself has a format error, request exception or wrong tool call, it fails open,
writing `passed: true`, so an occasional referee-link failure doesn't block an already-delivered goal. Even after `passed: true`,
the normal queue may only be consumed once the session target has been updated to `status: "complete"`.
As long as the task meta / projection still has a non-`complete` target, queued messages keep waiting; an empty target
means there is no current goal and the guard doesn't apply. When the user keeps typing during an unmet goal, the input should also enter the
normal queue first, rather than bypassing the goal loop and sending immediately. This guard covers `sendText`, queued `/goal`
and queued `/compact` alike, and preserves the original admission FIFO. Manually stopping the verifier is not fail-open: it closes
verification as cancelled/failed, sets the target to paused, and keeps the queue without auto-consuming it by default.

The normal queue's automatic consumption order is fixed as:

```text
queue head
  -> autoDrain=true ?
  -> session ready ?
  -> target absent OR target.status=complete ?
       no  -> keep the whole FIFO unchanged
       yes -> promote exactly one head item by its original kind
```

A queue item's "send now" is the user's explicit preemption path; it keeps using reservation + Stop barrier and is not part of the automatic
consumption guard above.

`guide` is a model/provider-agnostic runtime capability: it does not rewrite in-flight requests already sent to the provider; it only
attempts turn steering while the task is streaming, has no attachments and has no stop request. The existing normal queue expresses the user's intent for future
product turns and does not block an explicit guide from entering the current active turn; the two input kinds are tracked separately by delivery, and the normal
queue's relative order stays unchanged.
A guide may be submitted and wait before any tool call appears; only after all
sibling tool results of the current model step are submitted does the runtime consume all waited guides at once in admission FIFO, and use them in the next
provider request of the same product turn. It must not consume when a single parallel tool finishes early; when multiple guides are taken out at the same boundary,
the last guide carrying intent decides the Selection, permission mode and Plan intent.

While waiting for a legal model-step boundary, a guide is still durably carried by the CLI `pendingInputs` / `TurnSteerQueued`,
but the renderer does not display `admittedDelivery=guide` as an ordinary future queue. It should immediately show the user message at the end of the current conversation flow,
with "waiting to steer the current task..." under the bubble. After `TurnSteerDrained(delivery=guide)`
arrives, the formal `UserInputRow(guided=true)` takes over the display with the same `sourceCommandId` and the waiting hint disappears; if the runtime
demotes the input to `admittedDelivery=queue`, the temporary conversation-flow message disappears and the same authoritative item returns to the normal queue panel.
The renderer only does projection routing; it does not maintain a second accepted-input queue.

The to-be-guided message's bubble, waiting hint and action buttons must share the content column with the bottom input box, with 8px horizontal padding on each side (matching the input box dock's `px-2`),
and keep right-edge alignment on both desktop and mobile Web. This temporary list renders message rows directly, without going through the normal turn container,
so the list itself carries the horizontal padding and must not stick directly to the content column edges.

```text
TurnSteerQueued(admitted=guide)
  -> CLI queue fact 保留
  -> renderer pending guide（对话流 + 等待提示）
  -> TurnSteerDrained(guide) -> 正式 guided user row
  -> delivery fallback(queue) -> 普通 queue panel
```

On desktop, while a task is running, `Cmd+Enter` or holding `Cmd` while clicking the send button (macOS), and
`Ctrl+Enter` or holding `Ctrl` while clicking the send button (Windows/Linux),
apply the delivery semantics opposite to the session `followupMode` to only this one message:

| `followupMode` | `Enter`       | `Cmd/Ctrl+Enter`                                                                      |
| -------------- | ------------- | ------------------------------------------------------------------------------------- |
| `queue`        | normal queue    | send now: atomic `sendText(requestedDelivery=startNow)` preempts the current turn, no QueueItem created |
| `guide`        | steer current turn | normal queue                                                                         |

The combo key or modifier-click only overrides this one input; it does not call
`setFollowupMode` and does not rewrite the persisted setting. Plain `Enter`, `Shift+Enter` and a plain click on the send button keep the
current interaction. In idle state (including a new-task draft), `Cmd/Ctrl+Enter` sends normally just like Enter;
`Cmd/Ctrl+Shift+Enter` keeps inserting a newline. The combo-key capability is only disabled in mobile Web remote control's mobile input viewport;
desktop Electron must keep the platform primary-modifier submit even when the window is narrower than 768px, or a Windows device reports `hover: none` / `pointer: coarse`;
generic media queries must not replace the desktop / Web remote product boundary.

When the desktop running composer already has sendable content and the send button is enabled, pressing the platform primary modifier should auto-open the
send button Tooltip without hover. The title shows the opposite behavior for this message: with default queue it shows "send now",
with default guide it shows "join the queue"; the shortcut area shows `⌘ + Enter` on macOS and
`Ctrl + Enter` on Windows/Linux. The auto hint closes when the primary modifier is released, the window loses focus, submission starts, the input becomes unsendable, the view switches to idle/mobile, or the component
unmounts. The normal hover Tooltip keeps showing the original send behavior, and the modifier hint is not written to settings or protocol.

```text
keydown(Cmd/Ctrl)
  -> running && canSend && desktop ?
  -> open tooltip(opposite action, Cmd/Ctrl + Enter)
keyup / blur / submit / !canSend
  -> close modifier tooltip
```

```text
running composer Cmd/Ctrl+Enter OR Cmd/Ctrl+click send
  -> queue mode: sendText(requestedDelivery=startNow)
  -> guide mode: sendText(requestedDelivery=queue)
  -> CLI CommandInbox 串行 admission
  -> 只改变这一条 input intent
```

In queue mode, `startNow` must atomically acquire the foreground promotion lease inside the CLI, execute the Stop barrier,
wait for the old foreground to go fully idle, then start the new turn directly. This path must not call normal queue admission, must not create or
briefly project a QueueItem, and must not rely on the renderer observing the queue before sending a second promotion command. After the CLI accepts
`sendText(startNow)`, the initiator clears the Composer immediately; if the command is rejected before acceptance, the original draft and attachments stay unchanged.
`sendQueuedNow` is only for the user explicitly promoting an already-existing QueueItem; it no longer carries send-now for new input.

```text
guide admitted
  -> wait for next tool result batch
  -> commit every sibling ToolCallResult
  -> drain waiting guides inline (rule: turn-steering.md「Drain 边界」)
  -> persist one guided user fact per guide
  -> start the next provider request in the same product turn
```

If the current turn text-only completes, stops or is interrupted without forming a usable tool result batch,
unconsumed guides must re-route the same `ConversationInputIntent` in place to the normal queue; the original text, attachments, clientId,
`sourceCommandId`, `queueItemId` and admission FIFO stay unchanged. When attachments/compact/verifier
busy fail eligibility, or the runtime steer rejects, the same fallback applies; nothing may be silently dropped.

The model/provider dimension is pruned by invariant: all integrated models reuse the same message history and the next normal provider
request; no guide allowlist may be set by model name, provider name or upstream protocol format.

## Boundaries

This setting only changes whether turn steering is tried first while busy; it does not change task realtime transport semantics:

- The desktop main link stays `desktop-continuous`.
- Mobile remote control stays `web-remote-replayable`.
- relay and desktop main do not own session, stream, queue or snapshot business state.
- The guide/queue CLI product guards do not fork by delivery profile; replayable only recovers, it does not own the business queue.
