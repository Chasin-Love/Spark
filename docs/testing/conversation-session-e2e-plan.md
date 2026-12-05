# Conversation Session E2E Plan

Goal: turn the session area state enumeration in `docs/conversation-session-case-catalog.md` into WDIO E2E, and layer the online desktop verification and the Docker replay verification. Tests must enter from the user path: API Key login, configure the DeepSeek provider, switch to `deepseek-v4-flash`, then operate the session area.

For the per-item coverage status see: [conversation-session-e2e-coverage-matrix.md](./conversation-session-e2e-coverage-matrix.md). The matrix marks only items with a clear setup/action/assert as automated coverage, to avoid misjudging "the scenario path passed through a state" as "the case is verified".

The Goal-related combinations have been split out of the main path into a more detailed dedicated matrix: [conversation-session-goal-specific-coverage-matrix.md](./conversation-session-goal-specific-coverage-matrix.md). The `H` in the main matrix only means the goal base protocol, and cannot replace the goal combination verification of queue, compact, fork/edit, session/model and environment anomalies.

## Current wording correction

For now we cannot just say "all tests pass so the session area is fine". The accurate wording is: the pass rate of the WDIO specs already written can be counted per their own commands, while the formal case catalog must still be counted item by item against the coverage matrix.

As of the current matrix, A-J has 153 items and all are accepted; of these 104 have automated evidence and 49 are still missing accepted cases, and the current failing probes and undefined cases are both 0. That is, "all of a certain test command passed" only means that batch of specs passed; when describing the formal matrix, accepted, covered, partial and missing must be reported together, and pending legacy evidence or the result of a single batch run must not be inflated into the formal gate being closed.

The product semantics of F09, G11 and G12 were ruled on 2026-07-05 and are no longer undefined; items not yet turned into stable automation stay in the coverage matrix as `missing`.

External environment faults are not counted in the A-J main path statistics, and are tracked separately in [conversation-session-environment-fault-catalog.md](./conversation-session-environment-fault-catalog.md). That catalog currently has 40 product fault rows and 4 test infrastructure cases; 3 of them are environment-view aliases of `F09/G11/G12`, which were ruled accepted/missing along with the source cases, and after dedup the 37 newly added external fault product cases are still `decision-needed`, and cannot be written directly as stable pass assertions.

## Layers

| Layer                  | Purpose                              | How to run                                                                                                       |
| ---------------------- | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| desktop capture        | Connect to online DeepSeek and verify the real desktop chain | `E2E_PROVIDER_HTTP_MODE=capture E2E_PROVIDER_API_KEY=... pnpm --filter @spark/desktop test:e2e -- --spec <spec>` |
| desktop replay         | Fast local certification using recorded SSE fixtures | `pnpm --filter @spark/desktop test:e2e -- --spec <spec>`                                                         |
| docker replay-isolated | Final reproducible certification after network isolation | `E2E_NETWORK_MODE=replay-isolated E2E_SPEC=<spec> bash scripts/test-desktop-e2e-container.sh`                    |

For now we scale up the desktop cases first, and Docker is only a staged certification and does not block case writing.

## Manual Review flow

The conversation main path specs are first placed uniformly in `packages/desktop/test/e2e/conversation-session/manual-review/pending/`. These cases are used to automatically execute complex user paths and generate UI / network / log / session artifacts, after which a human confirms the product expectation; they do not take part in the default conversation quality gate.

Flow rules:

1. A newly enumerated case or one not yet confirmed by a human enters `manual-review/pending/`.
2. During human review we only require the case to run to the observation point and leave evidence, and do not hardcode all expectations as assertions.
3. After the product expectation is confirmed, add deterministic assertions and the needed `data-testid` / protocol / log / capture / snapshot checks.
4. After the assertions are stable, move the spec back to `packages/desktop/test/e2e/conversation-session/`, and update [conversation-session-e2e-coverage-matrix.md](./conversation-session-e2e-coverage-matrix.md) in sync.

The WDIO default full E2E excludes `manual-review`; these manual review cases run only when a `manual-review` spec is passed explicitly or `SPARK_E2E_MANUAL_REVIEW=1` is set. With `SPARK_E2E_MANUAL_REVIEW=1` and no explicit `--spec`, only `manual-review/**/*.test.ts` runs by default.

## Spec split

The short file names in the table below mix the official specs under the default conversation-session directory, and
the candidate specs under `manual-review/pending/` still awaiting confirmation. After human confirmation and promotion, the file returns to the default
conversation-session directory, and is updated to the official path in the coverage matrix.

| Spec                                                       | Catalog coverage                          | Current priority | Notes                                                                                                                                               |
| ---------------------------------------------------------- | ----------------------------------------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `conversation-session-first-send.test.ts`                  | A01, C01, C03                             | P0         | First send creates the session, and the next round after completion                                                                                       |
| `conversation-session-prewarming-queue.test.ts`            | A02                                       | P0         | When the first-round request has been sent but the first SSE event has not returned, continuing to send plain text must enter the queue and must not interrupt the first round                                                              |
| `conversation-session-running-queue.test.ts`               | A03-A08                                   | P0         | While running, plain text, `/goal` and `/compact` are queued by their own command kind, and no parallel compact is started                                                              |
| `conversation-session-running-actions.test.ts`             | A09, A10, E06 running branch, K02, K03, K10 | P0         | While running, a stable assistant fork is still ruled by target stability; the last-round real user query can be edited and preempts the current turn, a history query shows no edit; a history assistant reply shows no retry |
| `conversation-session-stop-held-queue.test.ts`             | B02-B04, B06                              | P0         | After stop the held queue is kept and not consumed automatically; continued input is still appended to the queue tail                                                            |
| `conversation-session-stop-empty.test.ts`                  | B01, B05                                  | P0         | After stop with queue=0 it enters interrupted completed, and later plain text starts the next round immediately                                                                 |
| `conversation-session-queue-operations.test.ts`            | B09-B11                                   | P0         | Editing, reordering and deleting the held queue affect only the queue itself and do not trigger consumption                                                           |
| `conversation-session-compact-manual-queue.test.ts`        | F01, F03, F08, C08, C09                   | P0         | A manual compact coexists with a held queue; after stop the held queue is not consumed automatically, and not after a successful compact either; continued input under a held queue of success completed is only appended       |
| `conversation-session-compact-actions.test.ts`             | F04-F07, H05, K05, E06 compacting branch    | P0         | While compacting, plain input and `/goal` are queued, a repeated `/compact` is rejected, stop compact, fork is forbidden                                                              |
| `conversation-session-interrupted-actions.test.ts`         | D02, E02, E03                             | P0         | Edit is allowed after interrupted; a stopped assistant partial provides no usable fork entry; the held queue stays on the parent session and is not consumed automatically                              |
| `conversation-session-edit.test.ts`                        | D01, D03-D08, D10                         | P1         | Edit the latest real user query and rerun, queue kept, plain text and `/goal` queued while running, running latest edit preempts and reruns, an assistant cannot be edited, edit rerun after interrupted triggers no turnIndex parse error |
| `conversation-session-fork.test.ts`                        | E01, E04, E06 running branch, K06 user branch | P1         | Assistant fork under completed success; a user message provides no fork; fork forbidden while running                                                                         |
| `conversation-session-tool-actions.test.ts`                | D09, E05, K06 tool branch, K07 tool branch    | P1         | Use a real Read tool block to assert that no edit/fork entry is exposed inside the tool call block                                                                                |
| `conversation-session-goal.test.ts`                        | H01-H04, H06, B07                         | P1         | Goal set/update, queued while running and under a held queue; H02 updates the completed target after natural completion from the verifier, and does not build data from the stop wrap-up state; goal continuation / the verification window produce no independent `validating` lock |
| `conversation-session-goal-queue.test.ts`                  | Goal dedicated G1                              | P1         | Multiple queued goals, mixed text/goal/compact, edit/delete/reorder of goal queue items, the goal consumption order of the immediate guide (“立即” guide)                                                        |
| `conversation-session-goal-session-model.test.ts`          | Goal dedicated G0/G1/G3/G4                     | P1         | Queued goal consumption uses the latest model / thinking depth; a running goal / queued goal does not leak across session switches; a new draft only asserts not inheriting the historical goal/queue; fork of a history assistant is disabled while a goal is running |
| `conversation-session-goal-run-cases.test.ts`              | Goal manual-judgment combinations                         | P1         | manual-review live probe: request capture is only evidence; updating an existing goal accepts the new goal entering the queue or the target; with an existing paused target, plain input forms no running window, and collection such as manual/auto compact and goal controls recovery only records the outcome |
| `conversation-session-turn-steer-probe.test.ts`            | M01-M05                                   | P1         | A `manual-review/pending` candidate keeps the hard assertion evidence of text, `/goal` and `/compact` in the first-round running/tool window under the queue behavior; it does not take part in the default conversation gate |
| `conversation-session-model-switch-queue.test.ts`          | Model switch crossing: queue / held queue          | P1         | Switch the model before queued text is consumed while running; after stop, switch the model under the held queue and then “立即发送” (Send now); both assert the model / thinking depth at consumption by network requests                                    |
| `conversation-session-model-switch-compact.test.ts`        | Model switch crossing: manual compact              | P1         | After completed switch to secondary and then `/compact`, assert the summary uses the secondary model; the summary thinking level is observed by the compact chain's default high wording                         |
| `conversation-session-model-switch-auto-compact.test.ts`   | Model switch crossing: auto / guard compact        | P1         | The V4 helper and stream-first assertions have been migrated; N05 confirm/cancel currently stably exposes the product gap of "no guard dialog, switches the model directly"; N06 asserts no interruption only when a marker is really triggered, and on a healthy no-op only proves the pendingAction continues normally |
| `conversation-session-model-switch-tool-edit-fork.test.ts` | Model switch crossing: tool / edit / fork          | P1         | Switching the model in the tool prompt window is first an executable probe; after completed switch the model then edit/fork, and the later request asserts the secondary config is used                                             |
| `conversation-session-config-and-multisession.test.ts`     | J01-J04                                   | P1         | Multi-session concurrency, visible message isolation of the active session                                                                                                       |
| `conversation-session-model-config.test.ts`                | I01-I05, J05                              | P1         | Already opened and passing: asserts session-level model / thinking depth recovery, new-session inheritance, queue consumption using the current session config, and an inactive session not being polluted by the active draft                   |
| `conversation-session-compact-interrupted.test.ts`         | F02                                       | P1         | Manual compact is still allowed under completed interrupted                                                                                                         |
| `conversation-session-compact-auto.test.ts`                | G01-G04, G08-G10                          | P2         | manual-review live probe: when an auto compact is triggered, assert it comes before the pendingAction; when needsCompact is not reached, record a no-op and prove the pendingAction continues normally            |
| `conversation-session-compact-auto-actions.test.ts`        | G05-G07                                   | P2         | When auto compact enters `started`, cover plain text and `/goal` queued in the long-task window and a repeated `/compact` rejected; on a healthy no-op `skipped`, assert only the marker and the pendingAction |

2026-07-15 compact transport migration note:

- `conversation-session-compact.test.ts`, `conversation-session-model-switch-compact.test.ts`
  it still asserts compact as non-stream;
- `conversation-session-model-switch-auto-compact.test.ts` has switched to the V4 helper, and tightened the reachable normal success
  to the single streaming SSE leg; N06 healthy no-op passed in a real run, and N05 confirm/cancel failed because the product lacks a guard dialog,
  and that failure happened before the compact transport;
- Before the first two are changed to the assertion "normal success is the single streaming leg" and rerun, they are not counted as compact transport coverage or
  promotion admission; MG likewise is not transport evidence because of the N05 product gap;
- The order of the non-stream fallback after a stream failure is proved separately by the official `conversation-session-compact-stream-fallback.test.ts`,
  and the normal success cases above do not stay compatible with both transports.

## Minimum assertion contract

Each case contains at least:

- UI: assert with `data-testid` and `data-*`, and do not use screenshots as a pass condition.
- Error Banner: positive / non-fault cases must by default assert there is no `ChatViewErrorBanner` / `ChatErrorBanner`; it may appear only when the case explicitly declares fault, negative, error recovery or provider/network failure, and then it must assert the error source, the dismissable state and the later queue / action state.
- Network: DeepSeek capture/replay can prove whether a model request was issued, and the request order.
- Runtime DOM projection: `data-session-id`, `data-state` and `data-queue-count` of `chat-view`.
- Queue: the content, kind, status and order of `chat-queue-item-*`.
- Message: the message id, role and text of `chat-user-message-*` and `chat-assistant-message-*`.

## Assertions and candidate contracts landed so far

- `conversation-session-turn-steer-probe.test.ts` was moved into the default conversation E2E on 2026-06-24, and after the V4 migration it was downgraded again to `manual-review/pending`. The current file name still hits the guide seed of WDIO, so the spec prelude switches back to `queue` through the settings page, keeping the candidate execution evidence of M01-M05 with hard assertions; this evidence does not mean the current V4 version has completed human review, formal replay or Docker admission. The M06 guide/steer semantics continue to be provided by the pending `conversation-session-running-guide-steer.test.ts` as adjacent historical evidence.
- While running, plain input, `/goal` and `/compact` must enter the same authoritative queue by their own command kind; `/compact` shows a queued toast and a maintenance command item, is not an ordinary user message, and cannot bypass the queue to start a parallel compact.
- Prewarming is the window where the first-round request has been sent but the first SSE event of the model has not returned; plain text sent continuously in this window must enter the renderer queue, must not interrupt the first round, and must not send a second model request early.
- When a first send or next round has just entered streaming, `activeInputId` is the owner marker of the input the session is consuming; the automatic drain must check runtime busy, `activeInputId` and the streaming assistant placeholder at the same time, to avoid triggering `A prompt is already running for this session`.
- When a queue exists after stop, the queue enters the held state and is not consumed automatically by default; only the queue item “立即发送/继续队列” (Send now / Continue queue) explicitly requests a drain after stop.
- When the runtime has completed after stop and cleared `activeInputId`, the user is allowed to send `/compact`; it must not be misjudged as still running by a stale composer `streaming` state.
- If the history is insufficient for a manual compact, the terminal marker can be `skipped`; the success path E2E needs to first build at least two completed rounds of history, then assert `started -> completed`.
- The fork entry is open for the Spark agent provider, but only for a stable `completed(success)` assistant message; a stopped interrupted partial provides no usable fork entry. After fork it switches to the derived session, and the parent session queue is not copied.
- A user query edit is an explicit rerun action; when a held queue exists after stop it should still rerun immediately, with the queue kept and not drained automatically; assistant/tool expose no edit entry.
- A tool call is expected to render as a `TID_CHAT_TOOL_CALL_BLOCK` inside the assistant message, not as an independent message; the tool negative capability assertion only checks that there is no edit/fork entry inside the tool block, and the fork entry of the assistant message itself is judged separately by the assistant rules.
- While an edit rerun is running, later plain text and `/goal` can only enter the queue, and cannot preempt the current rerun turn.
- A held queue is not a reason to disable fork/edit of a stable completed assistant; fork/edit is forbidden while the same session is compacting, a latest real user query edit while running goes through the stop barrier, a history user query provides no edit, and a history assistant reply provides no retry; a stopped interrupted assistant partial cannot be forked either.
- `/goal` under completed sets or updates the session goal and continues to start the goal continuation; when the same session is running or a held queue exists after stop, `/goal` is only appended as a `goal` queue item, cannot preempt the current turn, and cannot bypass the held queue to issue a request automatically.
- After a `/goal` continuation is cancelled by Stop, the UI runtime must exit streaming and `activeInputId` must be cleared; the current E2E only asserts that the goal content is kept, and does not hardcode the target `active/paused`.
- The goal continuation/verification window should not expose an independent `validating` product state that locks user operations; the target status of the UI `chat-view` in this window is still expressed by the goal's own state, for example `active`.
- Compacting is a long-task state of the same session, which does not allow fork or another `/compact`; but plain text and `/goal` can enter the queue. After a manual stop compact the marker enters `interrupted`, the queue is kept, and is not consumed automatically by default.
- Multi-session is real concurrency: when A is running, switch to B/C and send a prompt, and B/C must each be able to enter running; the streaming events of an inactive session must not overwrite the `chat-view`, visible messages or sidebar selection of the current active session.
- Model and thinking depth are session-level config: when switching to a history session the toolbar must restore that session's model/thought; a new session inherits the user's last choice; when the queue is really consumed it must use the latest config of the current session, and config changes of other sessions must not pollute an inactive running session.
- Model switching is a horizontal crossing dimension: besides the basic session config, E2E probes were added for queue auto-drain, held queue send-now, manual compact, auto compact, model switch context guard compact, tool prompt, edit rerun and the follow-up request after fork; among them the N05 guard compact is currently a clearly failing probe (V4 has no dialog), and cannot be stated as executable and passing; whether the target model switch completes after the tool prompt, the auto compact pendingAction and the guard compact is still to be closed by deterministic replay.
- The DeepSeek replay fixture supports matching by the last user message; the stop-held “立即发送队列项” (send now queue item) also has a priority fixture, to prevent a slow-stream marker in history from making replay take the 90 second slow stream by mistake.
- The auto compact replay uses a spec-level model config with a low context window to trigger `needsCompact`; the fixture uses `maxMatches` to express the request sequence "the first two compact summaries fail, the third succeeds". The live auto compact case of `manual-review/pending` does not force a low window, and records only the no-op path when no marker is triggered.
- The automatic compact before an edit rerun must appear as a system prefix maintenance step: in a replay/deterministic low-window case the network request order must have the compact summary request before the main model request of the post-edit user query; if a `manual-review/pending` live probe did not capture the matching request body, UI/session completion and the marker/artifact records prevail.
- The online request capture of the Goal manual-review combinations is not the only pass condition: when updating an existing goal, the new `/goal` can first enter the queue or directly become the target; plain input after an existing paused target may first stay in the queue without forming a running window; in manual/auto compact related scenarios, the seed data message may be stopped because online traffic does not go idle for a long time, the compact marker/outcome is only observed in a short window, and if the composer has not restored input before or after compact or during the compact window, only the compact marker, queue and chat snapshot are recorded; the control-recovery collection after a completed goal also takes only the goal request hit as evidence, and a capture miss or a data-building/element wait timeout is not treated as a product failure.

## Currently undefined items

- F09: after a manual compact failed, whether the session is `completed(success)`, `completed(interrupted)`, `error`, or stays completed and only marks a failed marker.
- G11: after 3 consecutive automatic compact failures, whether the pendingAction is discarded, queued and paused, or continues to execute without compression.
- G12: after an automatic compact is stopped, whether the pendingAction is discarded, queued and paused, or stays pending.

## Known limitations

- Online capture needs a real `E2E_PROVIDER_API_KEY`; without a key only replay certification can run.
- The 3-retry of automatic compact already has replay coverage; environment cases such as 429/503, network loss, disk full and app/agent shutdown recovery have entered the external fault catalog, but the product expectation must be confirmed first, then stable assertions built with mock/replay.
- Undefined cases are not automated for now: F09, G11, G12.
- The confirmed product protocol says there is no independent paused product state after Stop, but the current agent core still marks an active goal target as `paused`; this needs a separate decision before the E2E assertions are tightened.
- The file change summary toggle / rewind needs a stable tool-writing replay fixture; the existing DeepSeek text fixtures cannot reliably produce `fileChanges`, so they are not included in the first batch of desktop replay certification for now.
