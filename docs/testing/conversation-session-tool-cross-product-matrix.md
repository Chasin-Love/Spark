# Conversation Session Tool Cross Product Matrix

Goal: fill in conversation-session coverage of compact, fork and goal "with tool-call history". The old criterion only used `Read /tmp/zcode-e2e-readonly-tool.txt` to prove a single read-only tool exists, which cannot represent file editing, commands, network failure states, plan mode, user questioning, session-local state and failed tool blocks.

## Coverage Boundary

The strongly crossed tool names are bounded by `packages/shared/src/tool-identity.ts`, `apps/spark-cli/packages/core/src/tool/handlers/index.ts` and the plan-mode tools. Default-active tools must cover the success state; conditionally registered or currently unregistered tools also enter the UI cross-product, but may settle with a quick failure state, without mixing tool business success rates into the conversation UI spec. Tools not exposed to this chain are not part of this matrix.

| Tool                 | Default state                | E2E input strategy                                              | Result shape                 | Cleanup requirement               |
| -------------------- | ---------------------------- | --------------------------------------------------------------- | ---------------------------- | --------------------------------- |
| `Read`               | active                       | read the dedicated fixture file                                 | success                      | delete the dedicated directory    |
| `Write`              | active                       | create the dedicated file                                       | success                      | delete the dedicated directory    |
| `Edit`               | active                       | create the dedicated file with an empty `old_string`            | success                      | delete the dedicated directory    |
| `Bash`               | active                       | `printf` outputs a marker                                       | success                      | no file writes                    |
| `Glob`               | active                       | match fixture files under the dedicated directory               | success                      | delete the dedicated directory    |
| `Grep`               | search-branch conditional    | the direct branch searches the dedicated fixture; the embedded search branch fails fast with a registry miss | success / failed tool result | delete the dedicated directory |
| `WebFetch`           | active                       | use a legal but non-public loopback URL to trigger a controlled quick failure; the business success loop is covered by `WF/O10` | failed tool result | no external writes  |
| `TodoRead`           | active                       | read the current session's todos                                | success                      | session-local; after goal, assert history toolCalls via the renderer store |
| `TodoWrite`          | active                       | write the current session's todos                               | success                      | session-local                     |
| `GoalRead`           | currently unregistered       | empty input; if registered in the future, read the current session's goal | failed tool result / success | session-local     |
| `EnterPlanMode`      | active                       | empty input enters plan mode                                    | success                      | reset `yolo` before subsequent actions and the next case |
| `ExitPlanMode`       | active                       | called outside plan mode, verifying the quick-failure tool block | failed tool result           | none                              |
| `AskUserQuestion`    | active                       | one question with two options; the test auto-picks the first    | success                      | session-local                     |
| `SendMessage`        | conditional                  | point at a nonexistent `agent_*`, or fail fast when unregistered | failed tool result           | session-local                     |
| `Agent`              | conditional/default subagent | illegal `subagent_type`, avoiding really spawning a child agent | failed tool result           | none                              |
| `Skill`              | active                       | load a nonexistent skill, verifying the quick-failure tool block | failed tool result           | none                              |
| `Workflow`           | currently unregistered       | empty input; even if registered in the future it fails fast for missing script/name/resumeFromRunId | failed tool result | none              |

Quick-failure states are included in this matrix because what it verifies is the conversation UI's stability over tool block + subsequent compact/fork/goal, not the business success rate of external networks, child agents or the skill registry. A tool's own success semantics should be covered in the corresponding tool/service tests.

## Terminal-State Closure for Unregistered Tools

Whether a tool appears in the provider schema and in the execution-time registry are facts at two different points in time. The model may still return a tool name that was hidden by a capability
branch, invalidated by a config hot-switch, or self-generated; a registry miss must not only return a provider-visible error - it must also
close out the conversation projection.

```text
provider tool_use(id)
  -> projection tool row: inputStreaming
  -> executor registry lookup: missing
  -> ToolCallError(id)
  -> projection tool row: error
  -> TurnComplete(success)
  -> cold snapshot / replay profile: terminal
```

| Case ID | Representative state | Key assertion | Coverage layer |
| --- | --- | --- | --- |
| TLT-01 | `Grep` unregistered in the embedded search branch | failure before the handler still publishes a `ToolCallError` with the same `toolCallId` | core executor focused test |
| TLT-02 | a foreground tool still in `inputStreaming/pendingApproval/running` before terminal, or the parent turn ends before a background subagent child tool | `TurnComplete` closes out missed foreground rows as error/cancelled; explicit background child tools are not falsely closed, and a late terminal may close the same row | bootstrap projection/profile test |
| TLT-03 | a single turn over 60 lines, cold tail missing `turnHeader` | the terminal `session.phase` suppresses the row-level running fallback, never showing ChatLoading | UI focused test + desktop cold snapshot E2E |

Pruning: the desktop E2E uses 60 embedded-search `Grep` registry misses plus 1 definitely-unregistered Grep
sentinel to represent all unregistered tools, and uses 61 same-kind calls to stably cross the 60-line tail window; `Workflow` stays out of the formal
TX tool set. Phone replayable only reuses TLT-02's profile convergence, not duplicating GUI or relay-reconnect permutations.

## Cross-Product Scenarios

| Scenario             | Initial action                                                                    | Follow-up action                                 | Key assertion                                                                                                  |
| -------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| `compact-after-tool` | send a prompt with a tool marker; replay returns the specified tool_use, then `upstream-e2e-ok` | `/compact`                                       | the original tool block exists; the compact marker goes `started` -> `completed`; the compact request includes the tool marker |
| `fork-after-tool`    | same as above                                                                     | fork the assistant message containing `upstream-e2e-ok` | the new task/session id differs; the derived session keeps the original user prompt, assistant tokens and the corresponding tool block |
| `goal-after-tool`    | same as above                                                                     | `/goal E2E_TOOL_CROSS_PRODUCT_GOAL_*`            | the target objective updates; the original tool history still exists; `/goal` is not leaked as an ordinary visible user message for internal goal continuation; `EnterPlanMode` keeps plan-state semantics, asserting only the target update without requiring provider continuation; `TodoRead` empty results may be kept only as renderer store toolCalls |

## Guide x Tool Result Batch Coverage

guide's consumption guard depends on "whether one model step's complete tool result batch has been committed", not on the concrete
tool name. So the table above is not fully permuted with guide; three equivalence classes - one successful single tool, a successful parallel batch, and a failed tool
result - prove the shared invariant.

```text
tool calls emitted: T1, T2, ... Tn
  -> commit result(T1)
  -> ...
  -> commit result(Tn), success or failure
  -> batch terminal
  -> drain waiting guides (the 「Drain 边界」 (Drain Boundary) section of turn-steering.md)
  -> next provider request in the same product turn
```

| Case ID | Tool shape | Guide timing | Key assertion | Status |
| --- | --- | --- | --- | --- |
| GTB-01 | single readonly `Read` success | guide admitted before the tool call | `ToolCallResult` precedes `TurnSteerDrained`; the next provider request is sent only after drain | pending: GS/P06 controlled-stream |
| GTB-02 | two parallel readonly tool calls | a guide exists while the two siblings execute | a single sibling completing does not drain; after all results are committed, all waiting guides are taken at once in admission FIFO | missing |
| GTB-03 | deterministic failed tool result | a guide exists before or during the tool call | the failed result is still part of the batch terminal; the failure fact is committed first, then waiting guides are drained | missing |
| GTB-04 | text-only model step, no tool | guide admitted | the text-only assistant commits first; then all waiting guides are taken at once in admission FIFO, appended one by one with the user role, and the next provider request is issued in the same active turn | core covered; desktop pending: GS/P06 |
| GTB-05 | two guides + two tool batches | both guides admitted before the first batch terminal | after the first batch, both are taken at once in admission FIFO, becoming adjacent guided rows sharing the work segment the first opened; the second batch has no leftover guides | missing |

Pruning: concrete tools like `Write/Edit/Bash/WebFetch/AskUserQuestion/Agent` keep being covered by this matrix's existing
compact/fork/goal cross-product proving tool-block stability; guide only adds the batch-ordering invariant. An interaction
tool's user-waiting state is not permuted separately; it enters the same batch terminal once it forms a tool result. desktop
continuous proves timing with controlled-stream E2E, mobile replayable is represented by the cold/live
projection equivalence test over the same CLI facts, not duplicating the tool business matrix.

## Replay Constraints

`provider-conversation-tool-cross-product.json` uses the `response.toolUse` and `response.text` shorthands to generate Anthropic SSE. The first fixture segment matches `E2E_TOOL_CROSS_PRODUCT_<TOOL>` in the latest user message; the second generic final fixture matches `E2E_TOOL_CROSS_PRODUCT` + `toolu_e2e_tool_cross_product` and excludes compact/title/goal continuation. This avoids being misfired by `tool_result` copy in the system prompt, and each tool name can be reused across the compact, fork and goal scenarios without depending on `maxMatches` counts.

## Cleanup Constraints

All filesystem side effects must land in:

```text
/tmp/zcode-e2e-tool-cross-product
```

The test creates fixtures before each tool turn, and both `afterEach` and `after` run recursive cleanup. Any newly added file-writing tool or shell-writing case must first enter this directory, then add its cleanup note to the matrix.
