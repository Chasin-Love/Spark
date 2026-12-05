# Unclassified Shell Tool Rendering

## Feature/change summary

| Field                 | Value                                                                                                  |
| --------------------- | ------------------------------------------------------------------------------------------------------ |
| Change                | Fix the v4 conversation flicker where a Shell tool shows as a plain Bash/Shell before its command arrives, then merges into "Explore" |
| User-visible surfaces | Conversation work items on desktop `desktop-continuous`, plain Web, and phone `/remote` `web-remote-replayable` |
| State owner           | The CLI v4 projection owns `ToolCallRow`; the renderer only derives whether the current row is visible and whether it belongs to Explore |
| Out of scope          | No changes to the tool input protocol, delta cadence, tool execution timing, permission, relay/main, or snapshot schema |

## Clarification log

| Round | Question                                         | User answer     | Boundary fixed                                                | Follow-up needed |
| ----- | ------------------------------------------------ | --------------- | ------------------------------------------------------------- | ---------------- |
| 1     | Handle only Bash or the whole Shell family       | All Shell types | Handle uniformly by `resolveToolCallIdentity(...).family === "shell"` | no               |
| 1     | Show a row that ends failed or denied with no command ever | Show            | Error/denied results take precedence over the pending-classification hide rule | no               |
| 1     | Should desktop continuous and mobile replayable match | Yes             | Both delivery profiles use the same renderer visibility contract | no               |

## Domain scope and concept map

| Domain/concept                | Owner                                    | Contract                                                                                  |
| ----------------------------- | ---------------------------------------- | ----------------------------------------------------------------------------------------- |
| Conversation/session behavior | CLI ProductProjection                    | `tool_input_start` can first produce a `ToolCallRow` with only the tool name and no command |
| Rendering/performance         | renderer `buildAssistantWorkRenderItems` | An unclassified Shell is a transient input state, not a plain Shell's final product classification |
| Permission/tool               | shared tool identity                     | All Shell tools converge through family; Read/Write and other non-Shell tools are unaffected |
| Mobile replayable             | delivery profile + renderer              | Replayable may filter live `inputText` deltas, but uses the same classification rules once the final upsert/snapshot arrives |

```text
tool_input_start { toolName: Shell, command: absent }
  -> ToolCallRow(inputStreaming)
  -> renderer: defer

tool input becomes classifiable
  |-- readonly command -> Explore group
  `-- other command    -> Execute group

tool reaches error/denied without command
  -> visible error row
```

## Dimensions and candidate decisions

| Candidate ID | Row state                                  | Shell input          | Expected effect                                         | Status   |
| ------------ | ------------------------------------------ | -------------------- | ------------------------------------------------------- | -------- |
| USR01        | `inputStreaming` / `running`               | command absent       | Produce no visible work item, wait for later row updates | accepted |
| USR02        | nonterminal                                | readonly command     | Merge into the Explore group immediately per existing rules | accepted |
| USR03        | nonterminal                                | non-readonly command | Enter the Execute group immediately                  | accepted |
| USR04        | `error` / denied result                    | command absent       | Show the error Shell row, never swallowing the error body | accepted |
| USR05        | desktop continuous / web remote replayable | Any of the above end states | The same row input yields the same visible result; each delivery semantics unchanged | accepted |

## Pruning decisions

| Decision ID | Pruned combinations                    | Guard/invariant                                                                    | Representative coverage                      |
| ----------- | -------------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------- |
| USR-P01     | Full permutation of Bash/execute/shell tool names | `resolveToolCallIdentity` already converges them into the Shell family | family representative case + existing identity tests |
| USR-P02     | theme/locale/OS/workspace types        | The guard is a pure row derivation with no copy, no layout, no platform dependency | focused renderer unit test                   |
| USR-P03     | continuous/replayable physical network permutations | This change does not touch transport; the final row's renderer contract is identical | renderer unit + existing STIP03 profile closure tests |
| USR-P04     | permission UI behavior                 | permission/elicitation has its own blocker surface; this change only decides the conversation work item | existing permission tests                    |

## Accepted cases and evidence

| Case ID | Setup                                                                       | Action                                                       | Assertions                                                                      | Evidence layers                          | E2E status              |
| ------- | --------------------------------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------- | ---------------------------------------- | ----------------------- |
| STIP04  | A v4 running turn receives a Shell `tool_input_start`, input/inputText has no command yet | renderer builds work items; readonly and plain commands arrive separately later | No Bash/Shell in the first frame; after the readonly update only Explore appears; after the plain command update only the Execute group appears | UI row derivation + runtime log ordering | partial (focused unit) |
| STIP05  | Shell row has no command and state is error/denied                          | renderer builds work items                                     | The error row is visible, and the error body keeps showing through the tool error surface | UI adapter + tool error rendering        | partial (focused unit) |

## E2E handoff

- This round adds no conversation E2E; the core guard is a pure deterministic row-to-render-item function, regressed first by focused unit tests.
- If a formal E2E is added later, use the `controlled-stream` fixture to send `tool_input_start` and the command delta separately, asserting both that no Bash copy exists in the first frame and that exactly one stable work item appears after classification.
- Real phone gap/snapshot recovery still follows STIP03, never using a desktop continuous fixture to pose as physical replayable proof.
