# Responses with tool calls: entry time after cold restore is later than live

Status: needs-triage

## Symptom

Silent reminders time by entry time; the rules are in [Silent-turn reminder](../../../apps/spark-cli/docs/design/v2/loop/meta-user-context.md).
For assistant responses with tool calls, the live and cold-restored entry times differ:

```text
t=0      request start         → the row's time.created
t=50     response ends, entry committed → live entry time
t=50~150 tool execution (including waiting for user answers, waiting for permission)
t=150    tool batch settlement  → the row's time.completed → cold-restored entry time
```

Plain-text responses, user input, hidden reminders and compaction records are identical on both sides, or differ by a few milliseconds.

## Impact

- Only one situation changes the judgment: this response is the silent segment's anchor, and the silent segment spans a cold
  restore with no new user turn in between (for example a goal continuation).
- After cold restore the anchor is later, so the reminder only fires later, never extra. Already-sent reminders replay at their original positions with original bytes; request bytes are unchanged.

## Root cause evidence

- live：`commitTurnRequestEntries`（`apps/spark-cli/packages/core/src/runtime/methods/turn-output-token-continuation.ts`）
  records the time at commit. An assistant with tool calls must commit before tool execution: tool results must follow its tool-call
  (the comment before the `commitAssistantToTurnRequest` call in `turn-model-step.ts`).
- Cold restore: `session-history-hydrator.ts` takes `time.completed ?? time.created` for assistant rows. `time.completed` is written by
  `persistToolModelStepFinish` (`turn-step-finish.ts`) after `settleToolResults`.
- `time.created` is the request start time (`assistantCreatedAt = modelStartedAt` in `turn-model-step.ts`).
- The db has no field recording the "response ended, before tool execution" moment.

## Options

| option                          | live vs cold restore | cost                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A status quo                    | differ as above | none                                                                                                                                                                                                                                                                                                                                                                                                  |
| B new persisted field recording entry time | same | add one field to assistant rows; must confirm old Apps and old runtimes do not error reading the new field                                                                                                                                                                                                                                                                                                                            |
| C live and cold restore both use `created` | same | the value is known before commit (`assistantCreatedAt`), no going back to edit entries; the hydrator reads `created` for all rows, less code. The anchor moves earlier to request start: model generation time also counts as silent time, reminders fire earlier                                                                                                                                                                                                                           |
| D live and cold restore both use `completed` | same | the value does not exist at commit time, so the committed entry must be edited after tool settlement: both MessageHistory's clone and this turn's request state need changes, MessageHistory needs a new mutation API; every `completed` write site must sync (3 branches of `turn-tools.ts`, `turn-stop.ts`, `streaming-recovery.ts`, `turn-execution-fallback.ts`, plus error and both discard paths in `turn-model-step.ts`). The anchor response's whole tool batch (long Bash, foreground subagents) stops counting as silent time, reminders fire later |

## Decision record

- 2026-11-15: keep A for now, no code change. In-code marker: `TODO(silent-reminder-entry-time)` in `session-history-hydrator.ts`.

## Tests

In `apps/spark-cli/packages/core/tests/runtime-tool-loop.test.ts`,
`collects and restores timed silent reminders only for main continuations` asserts this known difference: for a response with tool calls,
the cold-restored time is one tool batch later (`toolMs`). After B, C or D is chosen, change it to "cold restore equals live".
