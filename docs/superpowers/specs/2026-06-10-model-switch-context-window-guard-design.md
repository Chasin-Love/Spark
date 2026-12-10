# Model Switch Context Window Guard Design

## Feature/change summary

The V4 composer currently runs `switchModelConfig` directly, and has not restored the model-switch context guard of the legacy toolbar. The existing product semantics require: when the context already used by the current session exceeds the input-side budget of the target model, the switch must not happen directly; the session must first be compacted with the current model, and the switch happens only after the compacted context is confirmed to fit.

This restoration also changes the old semantics: a running task no longer rejects the guard. The confirm button reads "立即停止并压缩" (Stop now and compact), and the CLI atomically stops the current foreground work, freezes but keeps the existing queue, and lets this guard compact run ahead of the queue. A normal `/compact` keeps the current FIFO and is not affected by this special case.

The current V4 does not implement the behavior above, which makes it a `bug-candidate`; this document is the fact source before implementation, and does not mean the code is done.

## Clarification log

| Date       | Question                                                  | User ruling               | Fixed boundary                                                                         |
| ---------- | --------------------------------------------------------- | ---------------------- | -------------------------------------------------------------------------------- |
| 2026-07-15 | When the target window is too small and a task is running, reject the switch or wait/preempt? | Offer "立即停止并压缩" (Stop now and compact)   | After user confirmation, stop the current foreground work; do not keep an implicit UI intent waiting for the current turn to end naturally |
| 2026-07-15 | Does an existing queue block guard compact? | No, compact directly after the click | Guard compact goes past the existing queue; queue content and relative order are not deleted or modified                 |
| 2026-07-15 | Does the guard change normal `/compact`? | No                     | Only the model-switch guard uses preempt semantics; the normal `/compact` FIFO semantics of A08/B13 are kept           |
| 2026-07-15 | How is the queue restored after success? | Restore the pre-action state | If `autoDrain=true` originally, resume consumption once the model switch settles; if it was held, it stays held            |
| 2026-07-15 | What if compact fails or the context still exceeds the window? | Keep a safe stopped state | Do not switch the model; a turn that was already stopped is not resumed; the queue is kept and stays held             |
| 2026-07-15 | What if an auto compact already exists? | Do not compact twice             | Wait for the existing compact to reach a terminal state, then recheck usage; do not interrupt it and do not create a second compact                    |

## Goals

- Only intercept model selection on an existing active session; the default model selection of the draft workspace is unchanged.
- Before the real switch, check `currentUsedTokens > targetEffectiveContextWindow`.
- When the target window is too small, show a confirmation dialog; the confirm button is "压缩" (Compact) when idle and "立即停止并压缩" (Stop now and compact) when running.
- When idle, compact immediately with the current model; when running, atomically stop the current foreground work and then compact immediately.
- Guard compact is not blocked by the existing queue/held choice, but must keep the queue content, order and submitter information.
- Switch to the target model only after compact succeeds and fresh usage fits the target budget.
- After a successful model switch, resume queue consumption only if `autoDrain=true` before the guard.
- Keep desktop continuous and mobile web-remote replayable on the same CLI session/command state machine.

## Non-goals

- Do not change the FIFO of normal `/compact`: when running it is appended to the queue tail, and when held it is still appended to the paused queue.
- Do not change the agent auto compact threshold or the auto compact lifecycle.
- Do not add a guard for draft sessions.
- Do not delete, edit or reorder existing queue items.
- Do not automatically resume an assistant turn, tool work or goal continuation that was already stopped.
- Do not allow the user to force a switch while ignoring an insufficient target window.
- Do not store guard, queue, compact or model-switch business state in the relay, desktop main or the remote bridge.

## Domain scope and high-risk cross-products

| Domain                   | State owner                                                    | Responsibility in this change                                                 | High-risk crossings                                            |
| ------------------------ | -------------------------------------------------------------- | ----------------------------------------------------------------------------- | -------------------------------------------------------------- |
| V4 composer/model config | `packages/ui/src/v4/SessionPane.tsx` + CLI `switchModelConfig` | Resolve the user target, show the confirmation, consume the authoritative projection, submit the final model switch | Late selection, revision CAS, custom/native provider metadata        |
| Context usage/compact    | CLI session runtime + V4 projection                            | Run compact with the current model, produce the marker and fresh usage            | Compact ACK is not completion, duplicate compact, failure/cancel                |
| Stop/queue               | CLI command core                                               | Freeze auto-drain, stop foreground work, keep the queue, let guard compact preempt the FIFO | Late stop terminal state, held queue, new input while running, goal pause          |
| Client delivery          | shared host/CLI session                                        | Desktop continuous and mobile replayable observe the same command facts                      | Reconnect, the other end changing the model, `workspaceIdentity`/`remoteSessionId` isolation |

## Concept map and current facts

- V4 model entry: `packages/ui/src/v4/composer/V4ComposerToolbar.tsx` currently hands the selection straight to `onSelectModel`.
- V4 model write: `packages/ui/src/v4/SessionPane.tsx` currently writes the session config through `switchModelConfigWithRecovery` and revision CAS.
- Authoritative usage field: `usage.contextWindow.usedTokens/maxTokens/autoCompactThresholdTokens` in `packages/shared/src/forge-protocol-v4/snapshot.ts`.
- Target model metadata: `ModelProviderModelConfig.contextWindow/maxOutputTokens`; `resolveModelProviderContextWindow()` handles the fallback and `[1m]`.
- Normal compact: `commandPayloadSchemas.compact` currently has an empty payload; CLI `goal-compact.ts` appends it to the FIFO when busy/held.
- stop: CLI `session-flow.ts` first pauses the active goal, then aborts the current controller; the existing B02-B04 semantics require the queue to be kept and auto-drain to be turned off.
- projection: the command ACK only proves admission; the guard must wait for the compact marker terminal state and the later fresh usage, and cannot treat the ACK as compact success.
- The old `packages/desktop/test/e2e/conversation-session/models/conversation-session-model-switch-auto-compact.test.ts` is historical evidence only, and cannot be counted as current V4 formal coverage.

## Budget rule

The target effective input budget is kept consistent with the agent auto compact policy:

```text
outputReserve = positive(maxOutputTokens) ?? 64_000
effectiveReserve = min(outputReserve, contextWindow)
targetEffectiveContextWindow = max(0, contextWindow - effectiveReserve)
needsGuard = currentUsedTokens > targetEffectiveContextWindow
```

- native/custom/modelIdByKind must all resolve to the same target model metadata entry.
- Models such as `[1m]` keep reusing `resolveModelProviderContextWindow()`.
- When the current usage or the target metadata is missing/invalid, keep the legacy fail-open, so stale metadata does not block the existing switch chain; this branch is covered by unit tests and not expanded into the E2E matrix.
- When usage after compact is missing/invalid, fail closed: if fitting cannot be proved, do not switch.

## Product state and sequence

```text
desktop-continuous / web-remote-replayable renderer
                         |
                  select target model
                         |
             resolve target effective budget
                         |
             +-----------+-----------+
             | used <= budget        | used > budget
             v                       v
       switchModelConfig CAS    confirmation dialog
                                     |
                     +---------------+---------------+
                     | idle/completed                | running/stoppable
                     v                               v
              button: “压缩”              button: “立即停止并压缩”
                     |                               |
                     +---------------+---------------+
                                     |
                         guard compact command
                                     |
             CLI: snapshot previous autoDrain + set false
                                     |
             CLI: stop foreground work + wait active lock idle
                                     |
             CLI: start compact before every preserved queue item
                                     |
                  compact terminal projection + fresh usage
                                     |
                revalidate session / selection / revision
                         +-----------+-----------+
                         | fits                  | failed/stale/too large
                         v                       v
              switchModelConfig CAS       keep old model
                         |                 keep queue held
              restore autoDrain only
              when it was previously true
```

## Command/protocol design

The renderer cannot send `stop` and a normal `compact` back to back: between the two commands there is a race with queue auto-drain and cross-client command insertion, and a normal compact would also land at the queue tail under the current protocol.

Plan to add a separate guard preempt command (suggested implementation name `preemptCompact`) to the strict command schema exported from `packages/shared/src/forge-protocol-v4/index.ts`:

- It must carry `baseRevision`, and reject a stale confirmation before the CLI starts the destructive stop.
- commandId is the idempotency boundary; if the same session already has a manual/guard compact running or queued, return `compactOperationLock`.
- In one ruling, the CLI command core in order: reads the original `autoDrain`, sets it to `false`, pauses the goal / aborts the foreground controller with the existing Stop semantics, waits for idle, and calls the single `startManualCompact` path directly.
- The preempt command does not enter the normal input FIFO; queue items are kept as they are.
- Input added during compact still goes into the queue, and cannot interrupt the compact.
- The compact terminal state is expressed by the existing timeline marker/usage projection, with no new relay/main state.
- The renderer calls the existing `switchModelConfigWithRecovery` only when compact succeeded, fresh usage qualifies, and the original session/selection is still valid.
- After a successful model switch, call `setAutoDrain(true)` with the new revision; only when it was true before the guard started. On failure, unknown usage, or a still-too-large context, auto-drain is not restored.
- If the initiating renderer disconnects after compact, the CLI keeps the old model and the held queue; after reconnecting the user can continue from the authoritative projection, and no ghost model switch is executed.

## UI behavior

- The dialog appears only when `needsGuard=true`.
- The idle title keeps "需要压缩上下文后再切换模型" (Compact the context before switching the model), and the confirm button is "压缩" (Compact).
- When running/stoppable, explain that the current response will stop immediately and the existing queue is kept; the confirm button is "立即停止并压缩" (Stop now and compact).
- Cancel, Esc and closing via the backdrop all do not stop, do not compact, and do not switch the model.
- While the guard is in progress, disable duplicate confirmation of the same action and show the existing compact lifecycle; no extra user message may be faked.
- If during the wait the user selects another model in the same session, the old target selection token is invalidated; a compact already started may finish, but the old target must not late-overwrite the new selection.
- If the user switches to another task, the compact of the original session still settles per CLI facts, but must not switch the model of the new task.
- Desktop, Web and mobile Web reuse the same components and i18n; follow the existing ConfirmDialog, semantic colors, compact sizing, dual themes and responsive rules of `DESIGN.md`.

## Dimensions and pruning

| Dimension     | Equivalence classes                                                               | Handling                                                                                                      |
| ------------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Session phase | draft / completed / running / compacting                                          | draft pruned; completed and running accepted; an existing auto compact reuses N14                                     |
| Queue         | empty / auto-drain queue / held queue                                             | All three kept; the counts `1/2/3+` are folded by the invariant "content and relative order unchanged", with 2 as the representative value                                      |
| Guard result  | cancel / compact success fits / success still too large / failed or usage unknown | cancel, fits and fail-closed must all be proved                                                             |
| Client        | desktop continuous / mobile replayable                                            | Same product semantics but separate projection evidence; do not spread replay gap logic into desktop                                            |
| Provider      | native / custom / mapped runtime id / metadata unknown                            | The resolver uses unit tests for pairwise; E2E takes a controllable native fixture                                                   |
| Active work   | assistant output / tool or goal foreground / independent background work          | Share the existing Stop foreground invariant; background work is not stopped more widely by this guard                                |
| Workspace     | local / SSH-WSL-Docker identity                                                   | Commands are isolated per session; remote is verified in a focused way with `workspaceIdentity + remoteSessionId`, without a full cross product of OS/provider |

Pruning decisions：

- Normal `/compact` × preempt semantics: `pruned`, isolated by the command entry invariant, A08/B13 unchanged.
- Full Cartesian product of queue counts: `pruned`, the queue is not deleted or reordered, so a representative value is enough.
- draft × guard: `pruned`, there is no active session usage.
- unknown metadata × E2E: `pruned` to the resolver unit test; the product stays fail-open.
- each provider × desktop/mobile: `pruned`, the metadata resolver and the delivery projection are proved in separate layers.
- Current V4 switching directly to a too-small model: `bug-candidate`, closed by N05/N09-N14 after implementation.

## Accepted cases

| ID  | Setup                                                                    | Action                                           | Assertions                                                                              | Evidence                                                         |
| --- | ------------------------------------------------------------------------ | ------------------------------------------------ | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| N05 | completed, queue=0, used exceeds the target budget                                    | Select the target and cancel/confirm                              | Cancel changes nothing; confirm compacts with the old model; switch only after fresh usage qualifies                                | dialog, compact request/marker, snapshot usage/config            |
| N09 | running, queue=0, used over budget                                            | Click "立即停止并压缩" (Stop now and compact)                             | foreground turn interrupted; guard compact starts afterward; model switches on success                       | stop/compact timeline, provider request model, config projection |
| N10 | running, queue=2, autoDrain=true                                         | Confirm the guard                                       | Queue content/order unchanged; compact goes ahead of the queue; auto-drain resumes after the switch, and the queue is consumed with the target model | CLI queue projection, request order, model config                |
| N11 | completed/interrupted, queue=2, autoDrain=false                          | Confirm the guard                                       | No held queue clear/keep prompt; compact starts immediately; the queue stays held, and the model switch triggers no consumption       | inputRouting, queue IDs/order, compact/config projection         |
| N12 | running or completed, compact failed/cancelled, usage unknown or still over budget | Confirm the guard                                       | Model not switched; the stopped turn is not resumed; the queue is kept and held; a clear notice is shown                           | failed marker, usage/config, queue autoDrain                     |
| N13 | guard confirmed, compact waiting/running                                        | Select a new model in the same session, switch task, or the other end updates config | The old selection token must not late-switch the wrong model/task; the new selection follows the latest config/revision             | command/revision, session-scoped projection, final config on both ends     |
| N14 | auto compact already running and the target model context is insufficient                                | Select a model                                         | Do not stop and do not send a second compact; wait for the existing compact, then recheck and apply the latest valid selection                   | single compact lifecycle, pending selection, config CAS          |

## Error handling

- The preempt command is rejected because the revision is stale: no stop, no compact; judge again from the latest snapshot.
- operation lock: do not compact twice; if it is an existing auto compact, wait for its terminal state and recheck; if it is another manual compact, reuse the same terminal state but do not fake success.
- Compact fails to start after stop: the old model is unchanged, the queue is held, and the interrupted/failed facts are kept.
- Compact succeeds but fresh usage is invalid or still over the window: the old model is unchanged, the queue is held, and a toast says the switch was cancelled.
- A later model switch fails: reuse the existing model config error handling; the queue does not resume auto-drain.
- Restoring `setAutoDrain(true)` fails: the fact that the model switched is not rolled back; the queue stays held, and the user is prompted to continue manually.

## Test and E2E handoff plan

Documents must come before test code: first update `docs/conversation-session-case-catalog.md` and `docs/testing/conversation-session-e2e-coverage-matrix.md`, with N05/N09-N14 initially marked `planned`, and the legacy MG pending spec must no longer be recorded as coverage.

Unit/integration：

- metadata resolver：native、custom、`modelIdByKind`、`[1m]`、`maxOutputTokens`、64k fallback、unknown fail-open。
- budget/guard：fits、cancel、completed compact、running preempt、failed/unknown/too-large fail-closed。
- command core: a stale revision has no side effect; queue kept / order unchanged; goal pause + controller idle barrier; compact operation lock; normal compact FIFO regression.
- UI: the button shows "压缩" (Compact) or "立即停止并压缩" (Stop now and compact) by phase; a late selection/task/revision must not apply the old target.
- delivery: desktop continuous and mobile replayable both settle from the same CLI command/projection; remote identity is not matched by `workspacePath` alone.

E2E：

- Build a controllable small target context window and post-compact usage from a case-local provider fixture, without relying on luck with online models.
- Formally cover N05, N09 and N10 first; N11-N14 go into manual-review/pending first and are promoted once the evidence is stable.
- Desktop formal E2E proves UI, provider request order and the queue/config projection; mobile replayable uses a focused service/integration case to prove the same command facts, disconnect recovery and identity isolation.
- Do not replace setup/action/assert with "the path passed through running/queue"; each covered case must separately show the stop, compact, usage, switch and queue results.

## Acceptance criteria

- Selecting a too-small model in a completed session first asks to confirm compaction, and cancel does not change the model.
- For a running session the confirm button is "立即停止并压缩" (Stop now and compact), and after confirmation the current foreground work is stopped.
- Whether or not a queue exists or is held, guard compact goes past the queue immediately, but the queue content and order do not change.
- Compact uses the pre-switch model; the target model is switched to only after fresh usage fits the budget.
- After success, only the auto-drain that was on before the guard is restored; a held queue is not started on its own.
- When compact fails, usage is unknown or the context still exceeds the window, keep the old model and the held queue.
- No regression in the normal `/compact` running/held FIFO behavior.
- Desktop continuous and mobile replayable end up observing the same stop/compact/model/queue facts, with no relay/main business state.
