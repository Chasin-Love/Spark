# ZCT-2096089929570893824 local acceptance record

> Historical source: staging `35ba050592` (2026-09-07). The acceptance facts of the original author at that time are kept below;
> this is not the current acceptance of the Todo103 integrated version, and it does not expand this round's fix scope.
> For this round's Bot reconnect and new evidence see `../working-memory/provider-refactor/research/todo103-staging-integration-ledger.md` section 20.

Date: 2026-09-07. Environment: macOS arm64, Spark Dev with the local production environment config, the acceptance bot's Feishu DM,
BigModel Coding Plan / GLM-5.3-Flash. Operations were done through Computer Use; no test messages were sent to group chats.

## Fix scope

- `65ad97769b`: deleted bot activity tasks are no longer reused.
- `3c53fe008f`: keep the Feishu send error's business code and log ID, show delivery failure beyond the connection state, and clear it after a successful send.
- `8e7fe75d0f`: the strict protocol schema accepts the CLI's existing optional `scheduled.assistantMessageId`.

DM sends keep open_id and never switch to chat_id on failure; group chats remain unsupported. Existing cards are updated via message_id.

## On-device results

| Verification      | Result                                                                                                          |
| ----------------- | --------------------------------------------------------------------------------------------------------------- |
| CUA60ROUND long task | 60 serial tool calls, each waiting 20 seconds and computing a checksum; all 60 start and finish markers present |
| Long task actual duration | model trace 04:35:21.232Z to 05:02:31.568Z, 27 min 10 s; the model's estimate in the card is not used for timing |
| Long task Feishu final state | after unlocking, Computer Use confirmed the round-60 result, CUA60ROUNDDONE and Completed all visible |
| Latest build regression | the old process exited normally, a dev build containing 8e7fe75d0f was rebuilt and launched; all six CUAFIX1405 rounds completed, desktop showed Worked for 1m 14s |
| Protocol runtime | CLI logs confirm 6 scheduled events with assistantMessageId were sent, and invalid session event drop warnings in the new process log are 0 |
| Follow-up message | both Feishu and desktop show CUAFIXFOLLOWUPOK, Feishu showing Completed |
| Connection state | Bots → 验收机器人 (acceptance bot) shows Feishu WebSocket is running / Connected, with no delivery error |

The session identifiers of the long task and the post-fix regression stay in the local acceptance evidence, not in public docs.

Local screenshots live in `/tmp/zct-closure-evidence/`, covering the long task's final state, the post-fix desktop/Feishu results and the bot connection state.
The post-fix log is `/tmp/zct-closure-runtime-final.log`. These are local temporary evidence, not portable repo test fixtures.

## Automated evidence and boundaries

- Before the protocol fix, the four new combinations all failed on unrecognized assistantMessageId; after the fix, 74 protocol/stdio tests passed and 1 was skipped per platform conditions.
- Type checks passed; lint had 0 errors and 43 pre-existing warnings.
- The existing BOT-E2E-DF-01 uses a synthetic Feishu business rejection to verify diagnostics, success clearing, open_id sending and no group-chat task creation; it cannot count as a real-tenant rejection reproduction.
- Feishu's `Sending messages to users is temporarily unavailable` was not observed this time. The client fix and local happy-path acceptance are done, but that does not claim the Feishu-side rejection root cause is gone.
- Not released or merged; Windows/Linux, physical phones and the original user's tenant are outside this acceptance. The protocol tests cover field validation for both deliveryKinds, which is not a full cross-end recovery test.
