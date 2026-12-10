# Gen UI input context separated from the user body

Status: implemented and verified. 2026-10-20.

## Goal and confirmed boundary

The user confirmed: Gen UI state is additional context, and should reuse the CLI system reminder chain; the App no longer splices it into the user `text`, and the UI adds no scattered filtering. This round is implemented within that boundary.

Change layers: commit-effect, persistence, recovery. The scope is limited to the Gen UI state carried by the existing `sendText`, including ordinary send, queueing, send now and guide. The first send of a new task, goal, plugin context, text selection, web elements and the like are not extended in this change.

The problem before the fix had two layers:

- `SessionPane` read the widget state before submitting the command, called `buildGenUiModelContext`, and spliced the tail block into `text`. What the queue admitted was already a mixed body, so it could be visible even before the model request executed.
- The full parse path of `composerPromptContexts` strips the tail block, but exits such as the queue, history and sharing do not all go through it. Only adding labels or UI regexes cannot solve the data ownership of the body.

Field screenshots and logs support "state read before send, already visible when queued"; the log package has no complete target provider request. Model-side acceptance uses the request recaptured by this round of E2E, see the verification record at the end.

## Target chain and single data source

```mermaid
sequenceDiagram
    participant W as Gen UI 页面
    participant H as Desktop Host widget state
    participant A as App 提交入口
    participant C as CLI 输入接纳
    participant I as canonical input / 现有持久化
    participant R as CLI reminder 组装
    participant U as 用户可见投影
    W->>H: 保存 modelContent / privateContent
    A->>H: 按本次 workspace / session 读取一次
    H-->>A: widget state
    A->>C: text + 独立 genUiContext 快照
    C->>I: 同一个 inputId，正文与快照分字段保存
    I-->>U: 用户正文与原有附件
    I->>R: 普通执行 / 队列提升 / 引导 / 冷恢复
    R->>R: 复用 systemReminderAttachmentEntry
    Note over R: 只对模型提供，保留 untrusted 数据边界
```

The latest value of widget state is still managed by the Desktop Host; the model context of a given input is managed by the canonical intent of that input. The executor may be remote, the CLI does not read the desktop widget state file, and does not re-query the latest state at dequeue time.

Input semantics:

1. The send entry fixes the workspace, session and command/input identity, and collects one snapshot before admission; a late return cannot be redirected to the newly selected chat. Transport retries reuse the same command payload.
2. The snapshot contains only `{ path, state: modelContent }`, and does not pass `privateContent`. The existing limits of 16 KiB widget state, 100 records and 64 KiB context, and the deterministic order, are kept; the new version sends an empty array too, to state clearly that the body does not use the old tail block encoding.
3. After queueing, if the page changes from A to B, the queued input still uses A; later new inputs use B. A guide demoted to the queue and a queue send-now do not recollect.
4. Retry and history edit reuse the snapshot of the original canonical intent; resubmitting after a queue withdrawal is a new input and recollects. The existing edit/withdraw identity semantics are kept, and no second draft context is added. The user authorized implementing this plan this round.
5. Restart keeps the existing policy of "discarding the unexecuted queue", and does not restore unexecuted inputs or their reminders. Executed messages recover state from the persistent intent.
6. A page merely changing state does not trigger a model turn. Cancelling an input leaves no pending reminder to inject. A state read failure keeps the current degraded behavior, allowing the original body to be sent and recording the existing warning.

## Minimal change

| Change           | Location and responsibility                                                                                                                                                                                 | Mechanism not added                                                      |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| Separate body and snapshot | `packages/ui/src/v4/SessionPane.tsx`：remove `text += context` and send a separate field; keep the existing state collection time point and scope                                                                                   | no separate filtering patched in the queue panel or message components                                  |
| Define bounded data   | `packages/shared/src/gen-ui/contract.ts`、`forge-protocol-v4/command.ts`、`input-intent.ts`：add an optional `genUiContext` schema/type, validating JSON, count and size                                    | shared carries only the protocol and pure data constraints, with no new display parser or reminder logic |
| Pass through and save completely | CLI `contracts/.../session.port.ts`, bootstrap `commands/input-intent.ts`, `session-flow.ts`, `canonical-intent-replay.ts`, Core `input-intent-persistence.ts`: all explicit mappings keep the field | reuse the existing input ledger and message metadata, with no new table or side storage               |
| Unified model assembly   | CLI `core/src/system-reminder/source.ts` registers `gen_ui_state`; ordinary send, `steering.ts` and `session-history-hydrator.ts` share one function that attaches the snapshot to the input entry, derived after projection ordering                   | no new context plugin framework, and page data is not promoted to a trusted system instruction              |
| Recovery and projection     | CLI `event-normalizer.ts`、`transcript-hydration.ts`、`product-projection.ts` check the explicit mapping of the canonical intent and old record reads; the published user body comes from the normalized `text`                              | do not modify the copy, navigation, search and share components one by one                             |
| Retire the old encoding duty | Gen UI text encoding and old tail block decoding are closed into the CLI; after the source and old records are connected, delete the App call to `buildGenUiModelContext`, the UI call to `stripGenUiModelContext` and the exports left without callers                                | do not migrate context parsers of other types                                      |

This is a responsibility list, and does not mean every listed file must change. At implementation time do a reference check first and delete useless logic; a protocol field change must be checked on all three ends: App, Host passthrough and CLI.

### How the reminder is reused

Reuse the existing source registry, `systemReminderAttachmentEntry` and the provider projection. The new source has the semantics of meta, provider-visible, and kept in history with its owning input. It still wraps `<untrusted_gen_ui_state>` inside, making clear that the content is page state data; the outer system reminder is only the existing delivery mechanism.

The snapshot is persisted in the canonical input, and hot state and cold recovery attach the state to the runtime entry of that input from the same snapshot: on attach it validates and renders the reminder body once, stored as `metadata.genUiState`. Request assembly runs several times per request (the formal request, token estimation, compaction) and only wraps, without serializing again. There is no separate state entry in the history, and the state and the input are the same object. Do not write another separate Gen UI synthetic message, to avoid double writes, half commits and duplicate recovery. Queue input promotion keeps the existing transaction.

Ordinary user input and guide currently use different assembly paths, and must both be connected to the same attach function. Metadata added to an input entry later (for example `inputPresentation` of a sub-agent input) must be merged and must not replace it as a whole, otherwise the state is lost in a hot-state request. There is no need to refactor all attachment handling of the two paths along the way. A model request retry and later tool rounds carry the history again, which is normal behavior; what is asserted is that each input has only one matching state within the same history.

During request assembly, the state does not take part in the bubbling and MCS system merge ordering steps. Only after all ordering ends is the `gen_ui_state` reminder derived next to its owning input: when the input is merged into the MCS system (plain text guide under MCS), the state stays on the user side, ahead of that system, as `[状态][system]` (state can be merged into the tool result); other inputs are `[输入][状态]`. So however the input moves, the state stays adjacent to it: one boundary taking out several guides, a background notification at the same boundary, an input with text attachments, and the turn loop appending input attachments after a guide is taken out, all the same. Compared with the old version (the state was a separate entry after the input and did not bubble), the request bytes differ for the shapes below (state=状态, guide=引导, notification=通知, input=输入); for sessions of this kind stored before the upgrade, the prefix cache is invalidated once at that point on the next request:

- One boundary takes out several guides: with MCS off the old order was `[引导1][引导2][状态1][状态2]`, now `[引导1][状态1][引导2][状态2]`. With MCS on the two guides merge into one system and the states both go before it, as `[状态1][状态2][system]`, the same as the old version.
- The following shapes differ only with MCS off, and the bytes are unchanged with MCS on. In the old version the guide and the entries after it bubbled together, crossing the non-bubbling state:
  - A background notification at the same boundary after the guide: old `[引导][通知][状态]`, now `[引导][状态][通知]`.
  - The turn loop appends input attachments after the guide is taken out: old `[引导][runtime_mode][todo][状态]`, now `[引导][状态][runtime_mode][todo]`.
  - Send now follows a prompt (the same whether or not the prompt has text attachments): old `[prompt][引导][prompt 状态][引导状态]`, now `[prompt][prompt 状态][引导][引导状态]`.

The bytes of a single prompt (with or without text attachments) and of consecutive prompts are unchanged. When the input itself is not recovered (for example on cold recovery with neither body nor attachments), the state is not sent either. The final content is wrapped in `<system-reminder>` and keeps the untrusted data boundary, and is not promoted to a separate system instruction. Consecutive inputs verify the order under both MCS switch modes.

### History and compatibility

- After a new input has its own field, tags are no longer guessed on the normal body. A same-named tag written by the user in a new input should be kept as body.
- Mixed bodies in the old App and old databases need a single compatibility decoder in the CLI. It recognizes only the existing complete tail format, valid JSON and valid entries; the decoded body and snapshot are reused by admission, recovery and projection. Do not just truncate the internal queue execution data and drop the state, and do not batch rewrite the history database.
- The old format cannot distinguish from the bytes "system appended" from "the user hand-wrote exactly the same valid tail block". The compatibility criterion is that the `genUiContext` field is missing; the new `sendText` passes `[]` even with no state. An old hand-written tail block that is exactly the same still cannot be distinguished, and lossless recognition is not claimed. Invalid JSON, non-tail text and code examples all need regression.
- A published share is a static snapshot and no longer goes through the local CLI. The minimal fix covers shares newly published/republished afterwards, and does not retroactively modify old snapshots on the server. History and the index share the normalized snapshot of CLI `mapMessageWithParts`; the old index is updated when an existing session syncs back to source, and this change does not batch scan offline history.
- App → Host uses the `genUiContext` capability of the V4 hello; Host → CLI uses the existing `runtimeCapabilities` query. A non-empty state requires explicit support on both hops, otherwise sending is rejected and the draft is kept, with no fallback to body splicing. An empty snapshot still allows ordinary input on an old end.
- The UI deletes the GenUI-specific filtering. New input body, V4 event/history projection and the old protocol snapshot share the CLI normalized facts; new shares consume these messages. An old static share already published keeps its original snapshot.

## User-visible exits and impact grading

| Scenario / exit                         | Current entry or data chain                                                   | Check and ownership this time                                                                         | Grade           |
| ----------------------------------- | ------------------------------------------------------------------ | -------------------------------------------------------------------------------------- | -------------- |
| Composer ordinary send, Gen UI follow-up | `SessionPane` → `sendText`                                         | App collects; CLI admits; the target fixed this time cannot be overridden by an async switch                                 | must-inspect   |
| Queue preview, hover full text, withdraw and edit    | `QueueItem` → `v4ConversationQueuePanel` / `v4QueueEditExtraction` | the canonical intent saves the snapshot; all visible body is the original input; withdrawal restores the original body and attachments              | must-inspect   |
| Instant message, history, cold recovery, edit/retry   | CLI user row projection and canonical intent replay                           | hot and cold state are consistent; hidden state generates no extra user row, turn or edit target                               | must-inspect   |
| Copy body/conversation, message navigation, in-session find | user row and derived display text                                               | consume the same normalized body; must not expose state paths, JSON or tags                                    | should-inspect |
| Task summary/title, global search results         | session summary, index and title input                                           | manually set titles are unaffected; the auto title input mixes in no tail block, and the final title has no internal marker; check the rebuild path of the old index | should-inspect |
| New share publish, anonymous share page              | CLI session projection → share snapshot → read-only page                                 | the published data itself is clean, and it cannot only assert the page hides it; for old snapshots see the compatibility boundary                               | must-inspect   |
| Phone remote control queue, history and reconnect          | `web-remote-replayable` → the same CLI projection                            | snapshot/delta after reconnect does not re-expose the tail block; no new phone Gen UI sandbox or RPC allowlist     | invariant-only |
| SSH / WSL / Docker execution             | Desktop Host widget state → original input protocol → executor CLI                | state is not re-read from executor local files; workspace identity, session and path isolation                     | must-inspect   |
| fork / rewind / compact             | existing branch copy, truncation and effective history boundary                                   | only the snapshots of kept inputs are inherited; inputs deleted or compacted away cannot be revived by extra state storage                    | invariant-only |

The shared data is the same canonical input; the interaction of each exit, and the delivery of desktop continuous and phone replayable, stay as they are. Attachments, mode, model selection and other context are in the same input mapping, and care is needed so that adding a field does not lose them.

The code evidence comes from exact file/call searches; codegraph was unavailable this round, and call coverage of a graph index is not claimed to be complete. The feature graph has been supplemented with the Gen UI state context entry, current code seeds and ownership.

## Cases and pruning

The main dimensions are delivery (ordinary/queue/startNow/guide), lifecycle (hot state/cold recovery/retry/branch), isolation (workspace/session/path) and consumer (desktop/phone/share). Representative scenarios plus high-risk combinations are used, and the full product is not expanded.

| ID    | Setup and action                                                                         | Must assert                                                                                                                            | Evidence / status                                                     |
| ----- | ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| GUC01 | the page writes recognizable model/private state through the real bridge; send plain text                   | canonical `text` equals the user original; state is only in the separate field; the final provider request has one matching reminder and no private state; the UI has only one user message | Core/schema UT + Desktop E2E；accepted / planned                |
| GUC02 | controlled stream keeps executing; queue at state A, change to B and queue again; auto dequeue and send now respectively               | no tail block in the queue stage; inputs A/B are each frozen; send now does not re-read; a duplicate command is not admitted twice, and a failed retry does not inject extra                                        | Bootstrap/Core UT + Desktop E2E；accepted / planned             |
| GUC03 | submit a guide at a controlled tool boundary; separately a guide demoted to queue                                      | both paths keep the matching snapshot; consumed only at the existing safe boundary; attachments, mode and original text are unchanged                                                                  | Core/Bootstrap UT + Desktop E2E；accepted / planned             |
| GUC04 | an executed input closes the runtime; modify/delete the live widget state; restart recovers and continues                   | ledger/message roundtrip keeps the original snapshot; the related hot and cold history fragments are consistent; the unexecuted queue is still discarded by the old rule; no extra user row                                 | Storage/Core UT + Desktop restart E2E；accepted / planned       |
| GUC05 | retry, history edit, queue withdraw and resend on the same input; fork/rewind/compact                      | retry/edit keeps the original snapshot; a new submit after withdrawal recollects; a branch carries only kept inputs; after compact old state is not revived from a side path                                          | canonical replay/Core UT；snapshot strategy is fixed, see the matrix for the specific run coverage |
| GUC06 | same path with different workspace/session; switch chat while reading state; remote execution; phone reconnect observation         | no target leakage; the remote CLI does not read desktop paths; the clean queue/history sent by the desktop is also clean in the phone snapshot/delta; the phone has no new collection capability                            | service/Bootstrap UT + Desktop/mobile E2E；accepted / planned   |
| GUC07 | copy, edit, find, navigate, title/summary and publish share on queued and completed messages                  | the DOM, title attribute, clipboard, index and share data themselves have no system-appended tail block; the original text and attachments are not lost                                                     | UI/index UT + Desktop/share E2E；accepted / planned              |
| GUC08 | load old tail block records; input empty/null/over-limit state, illegal tail blocks and user text tags; run provider/MCS variants | bounded schema, JSON escaping, deterministic order; old format decoding does not lose model data; new format body is not deleted by mistake; no double state in the same history                                    | CLI/schema UT；the field-missing compatibility criterion and the two-hop capability gate are fixed             |

Pruning:

- `privateContent` entering the model, state changes automatically opening a turn, recollecting at execution time, building a separate context queue: pruned, violating the existing isolation or input identity.
- The first send of a new task, goal, and a unified large migration of all other context: pruned, this change does not widen production entries.
- Phone Gen UI interaction: pruned, the existing product has no sandbox; only the existing read/reconnect paths are tested.
- No full product across theme/language: this change does not alter layout. The desktop/phone E2E use the existing representative configuration, text and attribute assertions are reused, and full theme/language coverage is not counted.
- The new version writing back old shares, and batch rewriting the database: pruned, the minimal plan does not involve them. The exact ambiguity of the old format keeps the limitation above, and the version gate is checked by the two-hop capability.

## Implementation and test order

1. Finalize this spec with this plan, confirm the two compatibility boundaries and the snapshot strategy of GUC05; sync each Gen UI layer's CONTRACT, and record the root cause of the old splicing. First write failing tests that reproduce GUC01/GUC02/GUC03, then change production logic.
2. First connect the protocol field, the full canonical intent chain and the Core reminder. Extend the existing targeted suites such as `system-reminder-source`, `input-intent-persistence`, `runtime-reminders`, `queue-input-fidelity`, `v4-native-queue` and `v4-retry-reminder-persistence`, adding old decoding and cold recovery assertions.
3. The App switches to independent parameter passing, and after the CLI old-read compatibility is connected, delete the old production/strip calls. Re-check all explicit mappings, and do not patch omissions with per-exit filtering.
4. The new Desktop E2E goes in `conversation-session/manual-review/pending/`, grouped as "send and visible exits", "queue/guide" and "cold recovery/phone". The page fixture uses the real `window.forge.setWidgetState`; the existing `gen-ui-e2e.mjs` can only prove the sandbox/bridge and cannot replace the full App → CLI → provider verification.
5. Use a case-local provider fixture and `controlled-stream` with explicit barriers, waiting for a state or event before releasing, and do not create timing with sleep. Register both the main request and the title side path; save three layers of evidence: DOM/screenshot, command and canonical input, and the final HTTP request. The test must not inject an "already filtered" result into the UI store to pass for success.
6. Run the root `pnpm typecheck`, `pnpm lint`, `pnpm architecture:check --changed`; after `pnpm test:engineering:affected --base <实施起点> --dry-run` run the actual selected scope (<实施起点> = implementation start point). Run the CLI separately with `pnpm --dir apps/spark-cli typecheck`, `lint` and the tests of the affected Core/Bootstrap/Storage packages and callers. Use the finalized pending E2E to run the desktop and phone chains.
7. Complete the coverage matrix audit, fixture validation and diff self-check, and commit per repo rules after the necessary checks pass. The pending E2E is not promoted automatically; real SSH transport, real macOS/Windows/Linux machine coverage and environment blockers are reported by actual execution evidence.

## Verification record

Failing tests were added first, then the production path was connected. Targeted regression covers field admission, queue/guide metadata round trip, guide reminder, old tail block decoding, new-format literal labels, private state isolation, MCS order, SQLite cold recovery, only one state kept after retry/rewind, old Host/CLI rejecting input with state, and history/index snapshot sharing the decoding.

E2E candidate: `packages/desktop/test/e2e/conversation-session/sharing/manual-review/pending/conversation-session-gen-ui-context.test.ts`. A real page button saves state → queue while running → the page changes again → release the queue → capture the model request → restart recovery; the same case connects an actual Web phone viewport and checks the queue delta, the snapshot after refresh and the completed history. The fixture replaces only the external model/relay and does not write the UI session store.

CLI targeted regression passed 235 items. The desktop/phone E2E `desktop-e2e-20261020111709815-p82403-f4e763c93003e5b0` passed 1/1, with no skip or retry; all five model/title requests were 200. The dequeued request contains only the snapshot from enqueue time, cold recovery keeps one state per input, and no request has private state. The DOM/attributes and screenshots of the desktop and phone queues show only the user body.

Root affected unit tests selected 1461 files from the implementation start `ffb33ac0930f95591a5805e85659407768e52c4d`, 1460 passed, 1 skipped; 16414 items passed, 6 skipped. Root/CLI/E2E type checks, root/CLI lint, the architecture check, the format check on changed files, fixture validation and the conversation coverage matrix audit all passed.

The candidate is not promoted automatically. Real SSH, a physical phone and real Windows/Linux machines were not used as evidence in this round. The 4 unrelated dangling edges originally in the feature graph are kept and not widened into this fix.
