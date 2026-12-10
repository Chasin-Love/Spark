# V4 Cross-Device Authoritative Input Queue

## Conclusion

The old dual-queue semantics of "desktop renderer-local queue + mobile host runtime command queue" have left V4.
All submitted busy/running inputs from desktop and mobile go straight into the same CLI/runtime `CommandInbox`, with FIFO order following
the CLI's serial admission order. The host's owner/lease only does routing and no longer owns a second accepted input queue.

```text
Desktop continuous command ─┐
                            ├─> owner route -> CLI serialized admission -> one FIFO
Mobile replayable command ──┘                                      |
                                                                    ├─ queue
                                                                    ├─ guided row
                                                                    ├─ transcript
                                                                    └─ rejected/failed/discarded
```

Final invariant: before the UI clears a submitted payload, the authoritative layer must already have recorded its unique destination; there must be no case of "the UI cleared it, but the CLI
has no queue/guided row/transcript/explicit terminal result".

## Connection and Routing Boundary

- Desktop (including SSH/WSL/Docker windows) is marked by the host as trusted `desktop-continuous`.
- Mobile `/remote` / Web remote is trusted-marked as `web-remote-replayable`.
- `clientMode` is injected by the attachment and cannot be forged by a UI command.
- Mobile V4 bypasses the host runtime command queue of `IZCodeTaskService.enqueueTaskCommand`.
- Remote workspace, bot/proxy or cross-host fallback still route commands to the correct CLI through owner/lease/stale-run.
- The remote chain carries `workspaceIdentity` and `remoteSessionId` throughout; identity keys cannot use only `workspacePath`.
- Each desktop window has exactly one Window Host and one realtime `hostId`; local/remote commands route inside the Host by
  `workspaceKey + taskId`, and `remoteSessionId` only picks the in-window source and cannot replace workspace identity.

## ConversationInputIntent

Each admitted input is self-contained and conserved across all fields along queue/runtime/transcript:

- The original `sourceCommandId` and a stable `queueItemId`.
- `clientId`, kind, original text, attachments.
- delivery requested/admitted and fallback reason.
- CLI admission order and queue position.
- steer and dispatch state.

QueueItem, drain/guided event, user row and message anchor use the same original `sourceCommandId`. promotion,
edit or send-now must not swap in the operation command's id.

When persisting, both message metadata and the session-input ledger write the full `conversationInputIntent`; the message anchor
additionally writes the same `sourceCommandId` for the dedup index. The old `metadata.inputIntent` is read for compatibility only and is not the authoritative format for new writes.

When guide does not apply, with attachments, compact/verifier busy, or a runtime steer reject, the full intent falls back to the ordinary
queue. empty, over-limit or a runtime reject returns an explicit `rejected/failed`, and the UI keeps the text and attachments.

## Queue Operations

`editQueueItem` updates in place, keeping the item ID, source command, original position, kind, client and admission order;
it only changes the text, attachments and model/mode/Plan config the user explicitly submitted, and releases the edit lock. During editing the item is frozen by `lockQueueItemEdit` (`editLock` enters the projection),
visible on both mobile and desktop with a manual `releaseQueueItemEdit`, see [Composer Edit Mode](ui/composer-edit-mode.md). reorder/delete also modify the same authoritative queue through CLI commands.

`sendQueuedNow` does not delete first and then send:

```text
reserve(item)
  -> stop barrier
  -> start/promote(item)
  -> remove(item) only after start succeeds

timeout/failure -> release reservation -> original item keeps its original position and fields
```

Consecutive clicks on the same item or multi-device contention yield only one reservation owner.
The reservation lives in the shared CLI runtime; `reserved/promoting` is projected through the event stream to all desktop/mobile
subscribers and pauses ordinary drain. Promotion reads the full QueueItem, reusing the original `sourceCommandId` and attachments;
only after start succeeds is it removed by the same reservationId. That remove uses the `promoted` reason, only taking it off the queue and not marking the
durable ledger cancelled; after the user message commits atomically, `SessionInputPromoted` unpins it, and a crash before commit
restores it as explicit discarded.

## ACK, Query and UI Reconciliation

The UI keeps a 24-hour pending-command registry: ordinary text/goal saves a resendable payload; sensitive interactions save only a
digest. The appearance of a QueueItem/guided projection proves the authoritative layer has received it, and the matching registry record is deleted immediately; this registry
is not a second cross-runtime queue.

On ACK loss or reconnect, call `commands/query`, with at most 64 `{sessionId, commandId}` each time. The CLI's query order is fixed as:

```text
memory LRU
  -> transcript/message anchor sourceCommandId
  -> timeline marker sourceCommandId
  -> fork child metadata sourceCommandId
  -> discarded input ledger
  -> unknown
```

Queries and execution on the same key are single-flight; a query must not return `unknown` in the window where execution has started but the result is not yet written back, inducing duplicate side effects.
sendText/sendGoal/createSession.firstInput first save the full `conversationInputIntent` and pin it before the handler;
the promotion event first invalidates the old transcript query seed and then unpins, so even if 512 ACK churns follow, the fallback lookup can only
see the transcript or explicit discarded, never degrading to unknown.

## Recovery and Process Boundary

The queue is only reliable within the current CLI process, covering UI rebuild, mobile network drop and attachment reconnect, but does not promise to continue executing after a CLI
restart. On CLI restart, admitted inputs that have not entered the transcript/explicit terminal state are written to the discarded ledger;
`commands/query` returns the failure reason `fault.command.inputDiscardedOnRestart` and the persisted `delivery`.

If the task has not yet resumed, the first `commands/query` also closes out the admitted ledger left by the previous CLI process as
discarded, so the race of "unknown first, discarded only after subscribing" cannot occur. Successful side effects with no user message such as timeline/child
write `v4/command_fact`, and a query after restart still returns the original ACK/result.

`queue/guide` belongs to the old runtime, and the client silently settles the account; only `startNow` or `unknown` that has not entered the transcript
shows a "confirm resend" entry, and never auto-replays. Ordinary mobile disconnects are still recovered to the authoritative queue by the current runtime's replayable snapshot;
relay, desktop main and host must not bypass this product boundary through private persistent queues.

### 2026-09 Virtual Project Directory Navigation

The mobile home reuses ProjectSidebar, reading the Host project row set through the current base attachment; the mobile shell only owns the home/chat and browser-back state. `workspace-bridge-open.project` is a strict projectId/hostId intent, handed by main to the window Host's ProjectService to prepare the execution directory. It allows creating or reusing a directory logical scope on an already-online physical Source, and does not allow implicitly creating a new physical connection, Host or Agent. Membership identity, project entry and physical connection object are checked before and after preparation; main keeps only the RPC promise of the current navigation, retries with the same bridge identity do not allocate directories repeatedly, and cancel/window close/later navigation invalidate late results.

After Host returns the trusted workspaceIdentity, remoteSessionId and cwd, the mobile replayable bridge is established along the original shared-host attachment. Project/provider/initial input are passed only in Web's Root handoff, and main stores no drafts or task business state. The single-queue rules of desktop direct continuous, mobile snapshot/gap recovery, owner/lease and the CLI CommandInbox are unchanged.
