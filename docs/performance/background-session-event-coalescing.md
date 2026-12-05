# Background session event down-throttling

## Background

When deep-research tasks run concurrently, multiple background tasks keep emitting `model.streaming`, `tool.updated:progress` and recovery progress events. Even when the UI shows only one task, the renderer is still woken by every protocol event of the background tasks, redoing projection, Zustand writes and React updates, which visibly raises renderer CPU at 5 concurrent tasks.

## Strategy

- The active task keeps its `desktop-continuous` live subscription, preserving the feel of streaming body, thinking and tool calls.
- An inactive task's background monitor declares the `background-summary` coalescing mode when subscribing to `desktop-continuous` session events.
- An inactive desktop task enters tombstone content mode: the background monitor maintains only run state, title, permissions, usage, plan, queue, unread and final state, no longer writing body/thought/tool progress chunks into the React message tree.
- Coalescing happens only on the subscriber side: it never changes the shared emitter, never changes the agent/runtime event fact source, and never changes the phone `/remote` `web-remote-replayable` snapshot/gap recovery semantics.
- Background coalescable events:
  - `model.streaming:text_delta`
  - `model.streaming:reasoning_delta`
  - `model.streaming:tool_input_delta`
  - `tool.updated:progress`
  - `streamRecovery.updated`
- Background non-deferrable events must first flush the coalesced events, then deliver immediately:
  - turn start / terminal
  - tool scheduled / started / result / error / batch
  - permission / user input
  - snapshot / state update / provider runtime headers
  - structured session changes like title, mode and target

## Goals

Background tasks still keep run state, permission requests, final state, unread state and the ability to recover after switching back, but invisible tasks no longer drive the renderer at token/tool progress frequency. When the user switches to a task, the foreground subscription retakes the full UI through snapshot/live stream; background coalescing carries only low-frequency summaries and is not a replayable recovery boundary.

## Tombstone content mode

- When a desktop background task receives `agent_message_chunk`, `agent_thought_chunk`, `tool_call` or an ordinary `tool_call_update`, it no longer calls `updateTaskMessages`.
- `tool_call_update:completed` still lightly tops up the todo plan with the tool title, e.g. when `Write/Edit <path>` matches a plan step's filename, that step is marked completed.
- `task_complete` / `task_error` for an invisible desktop task only settle runtime, usage, error, unread and queue, never actively pulling the residual snapshot into big messages.
- `task_snapshot_updated` for an invisible desktop task serves only as a recovery hint; apart from explicit release reasons like archive/delete, the full messages are never read in the background.
- The current active task, the fallback window before the active task's foreground subscription is established, and the phone `web-remote-replayable` mirror never use tombstone, keeping the original live/recovery semantics.
- The batch session stress test never auto-switches to the last successful task after triggering completes; those tasks stay in background tombstone, recovering full content when the user explicitly opens them.
- The batch session stress test staggers first-send sessions by 1000ms, delaying at most 5s; this way 5 concurrent tasks all enter run state within 4s and 10 concurrent finish triggering within 5s, never piling task creation, subscription and run-state writes into the same second against the renderer.
- Background first-send tasks produced by the batch session stress test use light initialization: task list insertion, optimistic meta, runtime=`streaming`, `activeInputId` and provider binding merge into one Zustand write, and no first-send user/assistant optimistic messages are written for invisible tasks.
- The background monitor's per-event handling is wrapped in React batched updates, reducing the number of React commits when a final state updates runtime, usage, unread, permissions and other state together.
- An invisible desktop task's title-only `session_info_update` coalesces into the task cache every 2s; goal/status updates carrying `target` and final-state events first flush the pending title, then continue notifying and settling.
- Streaming-diagnostic logs like tool input projection sampling, message write sampling and background usage breakdown must go through `debug`, so deep research never makes the renderer repeatedly serialize big objects or write production logs to disk.

## Boundaries

- The `clientMode` / `deliveryKind` boundary does not spread: this strategy is enabled only on the UI background monitor's `desktop-continuous` subscription parameters.
- Phone remote-control replayable never uses this coalescing mode; recovery is still guaranteed by `seq`, gap recovery and snapshot.
- The app-agent protocol `@spark/protocol` gains no new fields; the coalescing parameter is a services-internal subscriber policy, never passed to the zcode-cli runtime.
