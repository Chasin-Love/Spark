# 03: Bot group chat: the next turn's reply carries the previous turn's streaming text

Status: done

## Symptom

In `session-control/conversation-session-bot-continuous-worker.test.ts`, the "promotes a group queue item…" case: the second delivery (replying to `om_queued`) has text `E2E_GROUP_RUNNING E2E_GROUP_FINISHEDE2E_GROUP_QUEUED_DONE`, containing the first turn's text with no separator between the two segments.

## Static analysis (not confirmed by runtime logs)

`packages/services/src/bots/botsService.ts`：

- The group chat path in `task_run_started` (`:5571-5584`) only resets `assistantParts` and `assistantReplyBuffer`, not `streamingCardBlocks`, `streamingCardHandle`, or `streamingCardStatus`.
- The persistent DM path (`:5449-5456`) does reset those fields.
- For the card path, `task_complete` only sets `status="completed"` and returns (`:5877-5879`), never clearing blocks.

## Handling direction (undecided)

First reproduce with logs to confirm the second turn reuses the previous turn's card state; then align the group chat path's reset rules with the DM path.

The same spec's "delivers an IM turn and a later desktop turn…" timeout cause is unlocated; on failure it needs a dump of `platform.requests` and the Bot stream events.

## Source

Failure triage of mac conversation job `ci-conversation-341152-1138993` (ff3ecc47).

## Comments

### Runtime evidence (mac rerun1, worker 0-41)

- In the failure info (`failures/0-41/e2a18e15cd27f676/attempt-0/case.json` in the mac runner `triage-rerun1` artifact), the Bot group state's deliveries have two `sent` entries:
  - the `om_running` one has `text = "E2E_GROUP_RUNNING E2E_GROUP_FINISHED"`;
  - the `om_queued` one has `text = "E2E_GROUP_RUNNING E2E_GROUP_FINISHEDE2E_GROUP_QUEUED_DONE"`, containing the first turn's full text with no separator between the segments.
    This matches the static analysis that "group chat `task_run_started` does not reset `streamingCardBlocks`": `appendStreamingCardMessageChunk` concatenates adjacent message blocks directly (`botsService.ts` 5175-5195), and the missing separator is exactly the result of concatenation.
- Re-checking the code: the group chat `task_run_started` branch (about 5560-5575) only resets `assistantParts`, `assistantReplyBuffer`, etc.; `streamingCardBlocks.length = 0` only appears in `sealStreamingCardReply` (5381) and the persistent DM `task_run_started` (5451), and the group chat path passes through neither.
- Note: both deliveries' `providerMessageId` are `om_e2e_card`, the fixed id the fixture `createRecordingFeishuFetch` returns for all `/im/v1/messages`; it cannot serve as evidence of "reusing the same card".
- These logs do not directly print Bot internal variables; the conclusion comes from "text in state" plus "code paths", and logs have not yet proven the second turn reused the first turn's `streamingCardHandle`. Classification: product issue (suspected); the fix direction remains "align the group chat path's reset rules with the DM path", pending product confirmation.

### Runtime facts for the same spec's second case (persistent DM)

- Agent log (`failures/0-41/957c57148bca5284/attempt-0/logs/agent/forge-2026-11-17.jsonl`, UTC): turn one `Turn started 04:12:27.144` / `Turn completed 04:12:27.889`; turn two `Turn started 04:12:27.913` / `Turn completed 04:12:28.050`.
- Network capture (`network-capture/conversation-session-bot-continuous-worker.json`): the second turn's main request with `x-forge-query-source=main_turn` hit fixture `private-next` and returned 200 with text `E2E_PRIVATE_NEXT_DONE`; the other 500s (`Missing Upstream e2e fixture`) are all `session_title` title requests, unrelated to delivery.
- So the model and Agent sides completed turn two; the failure is on the Bot platform side: there is no "exactly 1" platform POST containing `E2E_PRIVATE_NEXT_DONE`. The current logs have no `platform.requests` (the fake platform inside the test process), so "Bot never delivered" cannot be distinguished from "two POSTs landed in the same 500ms polling interval and the count jumped from 0 to 2".
- The root cause is in the next section; the spec needs no change.

### Root cause update (runtime evidence + offline repro): `turn.started` dropped by the App's strict schema

The two issues above (group text concatenation across turns, DM turn two not delivered) share one upstream cause, not per-path reset rule problems:

- The CLI added `isFirstMessage` to the `turn_started` event (commit `8172e49580`, `apps/spark-cli/packages/core/src/runtime/methods/turn.ts:536`, `contracts/.../session.events.ts:518`). The mapping layer `mapSessionEventPayload` passes `turn_started` through verbatim.
- The App side `forgeTurnStartedEventPayloadSchema` (`packages/shared/src/forge-protocol/index.ts:1615-1646`) is `.strict()` and does not declare `isFirstMessage`.
- Runtime evidence: in `failures/0-41/957c57148bca5284/attempt-0/logs/agent/forge-2026-11-17.jsonl`, the `session_event.sent` entries (`turn_started`, both turns at 04:12:27.146 and 04:12:27.915) all carry `isFirstMessage` in `payloadKeys`.
- Offline repro: parsing the same-shaped event with the repo's `forgeSessionEventSchema.safeParse` passes without the key and fails with `isFirstMessage: true/false`, giving `unrecognized_keys: ["isFirstMessage"]` (import `forgeSessionEventSchema` with tsx under `packages/shared` and construct a minimal `type: "turn.started"` event to reproduce).
- Consequence chain: `session/event` validation fails → `forgeAgentService.ts:2760-2777` drops the whole event → `forgeTaskServiceAdapter.ts:4056`'s `task_run_started` is never produced → the Bot never runs the state reset in the `task_run_started` branch.
  - Group chat: turn two does not reset `assistantParts`/`streamingCardBlocks` etc., so the delivery text concatenates turn one (this issue's symptom).
  - Persistent DM (inferred from code paths; the logs have no Bot internal variables): turn two's `resultSourceCommandId` is still turn one's inputId, so later chunk/complete events are dropped at `botsService.ts`'s `resultSourceCommandId !== event.inputId` check, and no `E2E_PRIVATE_NEXT_DONE` POST happens. Turn one passed because `resultRunId` was empty then, taking the `if (!resultRunId && runId)` fallback.
- The same cause also makes the App's `readAppLiveSummary` throw a ZodError while reading events (see the three plugin-extension-sessions-* cases), so all three failure classes share one source.

Suggestion (change only after product confirmation): add `isFirstMessage: z.boolean().optional()` to `forgeTurnStartedEventPayloadSchema` (consistent with similar historical fixes), plus a contract regression between CLI events and the App strict schema. Whether the group chat path should still get its reset rules completed can be judged by rerunning the original case after the upstream fix. Classification: product issue (protocol schema drift), not a test issue.

### Resolution (2026-11-17)

- The upstream cause got fixes on both sides, with different purposes:
  - Sending side (current CLI): staging's 148827e6dc makes the legacy protocol mapper strip `isFirstMessage`, so the current CLI no longer sends it (`docs/forge-protocol.md` "兼容回合开始事件" (compatible turn-start event), regression `session-mapper-legacy-strip.test.ts`).
  - Receiving side (compatible with old senders): this MR declares optional `isFirstMessage` in `forgeTurnStartedEventPayloadSchema`, so `turn.started` from old CLIs between 8172e49580 and 148827e6dc (such as old versions on remote devices) is not dropped wholesale; the regression in `session-mapper-turn-payload.test.ts` bypasses the mapper and parses wire-protocol events directly.
- The `Required<TurnStartedPayloadBase>` case guards separately: when the CLI adds other fields, compilation fails first, reminding to sync the App schema.
- Mac runner `triage-verify2`: both cases of `conversation-session-bot-continuous-worker.test.ts` pass, and group chat no longer concatenates across turns. With `task_run_started` restored, the group chat path's existing resets are sufficient, and `botsService.ts` needs no further change.
