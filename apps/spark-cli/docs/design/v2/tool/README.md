# Spark CLI Tool Design v2

## Document positioning

This directory records the tool contracts and the implementation checklist of Spark v2. The current public tool contract has moved from the early `L1 Candidate Contract` to the runtime consumption stage: fields, behavior, permission boundaries and failure paths still take this document as the design baseline, but a stable shared TypeScript contract, built-in tool declarations, registry projection and an executor/scheduler consumption loop already exist.

The document order follows the current priority:

1. [Read](01-read.md)
2. [Write](02-write.md)
3. [Edit](03-edit.md)
4. [Bash](04-bash.md)
5. [Glob](08-glob.md)
6. [Grep](09-grep.md)
7. [WebFetch](05-webfetch.md)
8. [AskUserQuestion](06-ask-user-question.md)
9. [Subagent](07-subagent.md)
   - [Background Subagent first-version implementation plan (history)](07-subagent-background-plan.md)
   - [RespondToCoordinator current contract](../../../../../../docs/subagent-respond-to-coordinator.md)
10. [TodoRead / TodoWrite](10-todo.md)
11. [Tool Input Normalization](12-input-normalization.md)
12. [WebSearch](13-websearch.md)
13. [Workflow](15-workflow.md)
14. [EnterPlanMode / ExitPlanMode](16-plan-mode.md)
15. [ToolSearch](19-tool-search.md)
16. [node_repl call ledger: trusted facts in results](20-node-repl-call-ledger.md)

## Public tool shape

Each tool is an object with a runtime schema and lifecycle hooks, with core fields including:

- `name`、`searchHint`、`description`、`prompt`
- `inputSchema`、`outputSchema`
- `validateInput`
- `checkPermissions`
- `call`
- `mapToolResultToToolResultBlockParam`
- `isReadOnly`、`isConcurrencySafe`、`isDestructive`
- `requiresUserInteraction`
- `maxResultSizeChars`
- `getPath`、`preparePermissionMatcher`
- UI rendering related summary, activity, result, rejected, error hooks

UI details do not belong to the tool contract; the tool layer needs a stable schema, permission metadata, side-effect declarations, cancellation semantics, output budget, result persistence policy, observable events and a serialization policy for model-visible results.

The asynchronous client negotiation of permission `ask` is in [Permission Broker](../permission-broker.md). The tool layer only produces the permission intent and displayable context, and whether to continue is decided by the broker after waiting for the client result.

## Unified lifecycle

The Spark v2 tool runtime should schedule in the following order:

1. `parseInput`: validate and normalize the input with the runtime schema.
2. `backfillObservableInput`: fill derived fields only for input visible to observation, hooks and permission judgment, and must not modify the original input sent to the model.
3. `validateInput`: before the `PreToolUse` hook, run tool-specific input validation that needs no user authorization or is low risk;
   on failure return a structured error code and an actionable hint, and no longer run
   `PreToolUse`, the permission judgment, the handler or `PostToolUseFailure`.
4. `checkPermissions`: decide allow, ask, deny by combining the tool declaration, permission mode, allow/deny/ask rules, and workspace and path safety policy; `ask` must enter the permission broker and wait for the client reply, and cannot be treated as an immediate rejection.
5. `call`: execute the tool. The business layer only expresses intent, and actual file, process and network I/O must go through an adapter.
6. `recordState`: update first-class state such as the read cache, file history, task state, trace span and artifact references.
7. `serializeResult`: convert the internal output into a model-visible tool result; a large result goes into artifact/storage, and only a preview and a reference are returned.
8. `renderProjection`: the UI renders from the projection or event stream, and does not read the tool's internal state.

When the handler finds an expected tool-specific failure at the existing execution position, it returns the internal
`{ result: false, errorCode, message }`; successful output and the normal lifecycle are unaffected. Error codes and the bare
message are maintained by the specific tool module, and the executor only assembles the structured error and
the provider-visible `<tool_use_error>` uniformly, and must not branch on the tool name or parse the English message. I/O, cancellation,
races and other unexpected exceptions continue along the generic exception path.

A stable semantic error that must be rejected before the hook is returned by `ToolEntry.validateInput` in the same
`{ result: false, errorCode, message }` shape. A handler that depends on mutable runtime state must still re-check at the actual execution
position, to handle races where state changes after validation or a hook modifies the input.

## Public contract requirements

Every Spark tool must declare:

- `inputSchema`: runtime-validatable; across the LLM, SDK, MCP and session storage boundaries it must not rely on TypeScript types alone.
- `outputSchema`: describes the structure of a successful result. The failure path uses stable error types, not mixed into ordinary strings.
- `capability`: a one-sentence description of the capability, used for tool search and permission explanation.
- `readOnly`: whether it is read-only. A dynamically read-only tool must compute it from the input.
- `destructive`: whether it may delete, overwrite, send or produce irreversible side effects.
- `sideEffectScope`: distinguishing at least `none`, `workspace`, `git`, `network`, `system`, `session`, `userInteraction`.
- `concurrencySafe`: whether it can run concurrently with other tools.
- `timeout`: the default timeout, the maximum timeout and whether caller override is supported.
- `cancellation`: how external side effects stop, are cleaned up or marked after cancellation.
- `permission`: the permission rule matching content, suggested rules, deny priority and the user-visible reason.
- `resultBudget`: inline result size, persistence policy and preview policy.
- `trace`: all validate, permission, adapter I/O, state update and result serialization must carry the same `traceId`.

### Implementation check (2026-05-07)

This round's check confirmed that the L0-L3 main line of the public tool contract has landed, and later these capabilities should not be implemented again as pure plan items:

- The shared contract is at `packages/contracts/src/tools/contract.ts`, covering `capability`, `inputSchema`, `outputSchema`, `permission`, `resultBudget`, `timeout`, `cancellation` and `trace`.
- The core entry type is at `packages/core/src/tool/types.ts`, and `ToolEntry` inherits the shared contract and adds the handler, runtime schema and metadata.
- Built-in tools declare the complete public contract in `packages/core/src/tool/handlers/`, and also mount `runtimeInputSchema` / `runtimeOutputSchema` as the sole Zod source of the JSON Schema; `packages/core/tests/tool-contracts.test.ts` covers declaration completeness, runtime schema presence, provider-compatible JSON Schema and registry projection.
- `toContracts()` in `packages/core/src/tool/registry.ts` already projects `outputSchema`, permissions, budget and runtime metadata to the model contract.
- `packages/core/src/runtime/methods/tools.ts` and `packages/core/src/tool/scheduler.ts` already prefer `permission.sideEffectScope` and the concurrency metadata to schedule tools, avoiding reliance on the old tool-name read-only table alone.
- `packages/core/src/tool/executor.ts` already consumes `timeout`, `cancellation`, `resultBudget`, `outputSchema` and the artifact store, and the failure path returns to a structured tool error, without injecting an illegal output into the model context.
- `packages/core/tests/tool-executor-trace.test.ts` covers resultBudget truncation, artifact writing and outputSchema fail-closed; `packages/adapters/tests/tool-artifact-store.test.ts` covers the Node artifact store.

### L0/L1 landing constraints (implemented, still the gate for new tools)

The current implementation has landed L0/L1: the public contract types and the declaration completeness of built-in tools. Later new tools may not register only `handler` and `inputSchema`, and must also complete the following three kinds of declarations:

The "declaration" here is not a whole block of prompt text sent to the model, but a structured contract. The provider adapter projects out only the parts the model needs, for example `name`, `description`, `capability`, `inputSchema`, `outputSchema`; `permission`, `resultBudget`, `timeout`, `cancellation`, `trace` are mainly consumed by the Spark runtime, executor, permission, scheduler, artifact/storage and the observability chain.

1. Model-visible projection:
   - `name`
   - `description`
   - `capability`
   - `inputSchema`
   - `outputSchema` (even if the current provider does not consume it, it must exist in the Spark contract)

2. Runtime-consumable declarations:
   - `runtimeInputSchema`
   - `runtimeOutputSchema`
   - `readOnly`
   - `destructive`
   - `sideEffectScope`
   - `concurrentSafe`
   - `timeout`
   - `cancellation`
   - `resultBudget`
   - `trace`

3. Permission declarations:
   - `permission.permission`
   - `permission.reason`
   - `permission.riskLevel`
   - `permission.sideEffectScope`
   - `permission.needsApproval`
   - `permission.patternSources`
   - `permission.denyPriority`

`inputSchema` and `outputSchema` are provider-neutral JSON Schema, not Zod objects; but the JSON Schema of built-in tools should no longer be maintained by hand. Built-in tools must take the Zod runtime schema as the sole source, and derive the provider-neutral JSON Schema through the unified conversion entry of `packages/contracts/src/tools/json-schema.ts`. This avoids problems such as `enum` missing `type`, optional fields drifting to required, and inconsistent nested object constraints.

External tools (for example MCP, dynamic tools) may carry native JSON Schema, but before entering the registry or the provider adapter they must go through the same kind of schema normalization: fill in object `properties`, infer an explicit `type` for `enum` / `const`, and remove generation details the provider does not consume such as `$schema` / `$ref` / `definitions`. The provider adapter may only consume the normalized JSON Schema, and does not pass through a schema of unknown origin directly.

Zod, Effect Schema or other runtime schemas may be kept as `runtimeInputSchema` / `runtimeOutputSchema` for the executor's later validation; the current built-in tools use Zod uniformly first. It is forbidden to maintain a hand-written JSON Schema and a Zod schema in parallel for the same built-in tool over the long term.

### L2 Runtime consumption constraints (implemented, coverage continues to expand)

L2 has made the public contract more than registration and display, and the runtime actually reads these declarations. Later changes must keep the following closed loop:

- The executor uses `timeout.defaultMs`, `timeout.maxMs` and `timeout.allowCallOverride` to compute the outer timeout of each tool call.
- The executor creates a child `AbortSignal` for each tool call, and both timeout and user cancellation must propagate to the handler and the later adapter I/O.
- The executor uses `resultBudget` to generate the model-visible `modelContent`; the complete `output` may be left to internal state, the UI or an artifact, but must not be fed straight back into the model message history.
- The scheduler prefers `permission.sideEffectScope` to judge the concurrency safety boundary, avoiding continuing to schedule on old information after the metadata and permission declarations diverge.
- The tool result event should contain the truncation status, original size, returned size, budget strategy and available artifact references, to make it easy for the later UI, audit and recovery chains to take over.
- A handler's failure return is not a successful output, and must not enter output schema validation, successful serialization,
  `PostToolUse` or background task tracking; it should follow the existing `PostToolUseFailure`, `ToolCallError` and failure log chain.
- When the handler returns normally but the result is an error result (`isToolOutputError`, the same judgment as the tool_result `is_error`,
  for example a non-zero Bash exit, MCP `isError: true`), the result is validated, serialized and emitted as `ToolCallResult` as usual,
  and the Hook runs `PostToolUseFailure` instead, and does not run `PostToolUse` ("Definition of failure" in `hooks.md`).

### L3 Artifact and Output validation constraints (implemented, strengthened incrementally by schema needs)

L3 has completed two runtime closed loops:

- A successful tool output must pass `outputSchema` validation. A validation failure is a tool contract violation, returned as a structured `tool_execution_failed`, and the illegal result is not injected into the model context.
- The first version of JSON Schema validation covers the subset used by the current tool contract: `type`, `anyOf`, `oneOf`, `const`, `enum`, `required`, `properties`, `additionalProperties`, `items`, `minItems`, `maxItems`, `minimum`, `maximum`, `minLength`, `maxLength`. `anyOf` matches at least one branch, `oneOf` matches exactly one branch, and both report `invalid_union` when not satisfied; when both are written on the same node each is checked once and both must be satisfied; the other keywords of the same node are checked as usual (2026-11-14 added `anyOf`: the union and nullable of the tool schema switched to `anyOf`; 2026-11-16 fixed skipping `oneOf` when both coexist, see the root `docs/model-tool-call-validation.md`). If a later schema uses more keywords, the validator and tests must be extended first.
- When `resultBudget.strategy: "artifact"` and `artifact.enabled: true`, a complete serialized result exceeding the model budget must be written to artifact/storage through `ToolArtifactStorePort`. The executor may only depend on the port, and must not call the file system or session sqlite directly.
- An artifact write must carry `sessionId`, `turnId`, `toolCallId`, `toolName` and `trace`, and the returned `uri` or `path` goes into the tool result event and the truncation hint.
- If no artifact store is configured, the executor still truncates the model content per `resultBudget`, but does not forge an artifact reference.

### New Tool Checklist

When adding a tool, land it in the following order:

1. First write out in `docs/design/v2/tool/` the capability, input, output, permissions, failure paths, side-effect scope, cancellation semantics, result budget and trace propagation.
2. Define the Zod runtime input/output schema and TypeScript types in `packages/contracts/src/tools/`; `*InputJsonSchema` / `*OutputJsonSchema` must be derived from the Zod schema by the unified helper, and not written by hand except for external tool schema normalization.
3. Register the `ToolEntry` in `packages/core/src/tool/handlers/`, which must contain `capability`, `inputSchema`, `outputSchema`, `runtimeInputSchema`, `runtimeOutputSchema`, `permission`, `resultBudget`, `timeout`, `cancellation`, `trace`.
4. All file, child process, network, skill and storage I/O inside the handler must go through an adapter/port, and keep passing `traceId`.
5. A tool with side effects must declare `needsApproval: true` or give a clear read-only proof; a write-type tool defaults to `sideEffectScope: "workspace"`, and a child process defaults to at least `"system"`.
6. A large result must not be stuffed back into the model context unconditionally; the inline limit, preview strategy and artifact strategy must be made explicit through `resultBudget`.
7. After adding or modifying a tool, tests must be added, covering at least contract declaration completeness, the registry `toContracts()` projection, key success paths and key failure paths.

## Tool matrix

| Tool | Model-visible name | Model-visible scope | Main side effects | Read-only by default | Concurrency safe | Result budget |
| --- | --- | --- | --- | --- | --- | --- |
| Read | `Read` | Main agent, Explore | File read, read cache update, can attach image/PDF meta messages | Yes | Yes | Not persisted, self-limited internally |
| Write | `Write` | Main agent | Create or fully overwrite a file, update read cache, file history, LSP/IDE notification | No | No | 100000 chars |
| Edit | `Edit` | Main agent | Exact string replacement, update read cache, file history, LSP/IDE notification | No | No | 100000 chars |
| Bash | `Bash` | Main agent | Child process, sandbox, cwd, background tasks, may read and write the network and system | Judged dynamically by command | Safe only for read-only commands | 30000 chars |
| Glob | `Glob` | Main agent, Explore (temporary) | File name and path pattern matching | Yes | Yes | 100000 chars |
| Grep | `Grep` | Main agent, Explore (temporary) | Regex search of file content | Yes | Yes | 100000 chars |
| WebFetch | `WebFetch` | Main agent | Network GET, secondary model processing, binary persisted to disk | Yes | Yes | 100000 chars |
| WebSearch | `WebSearch` / internal `web_search` | Main agent, Explore | An internal model request triggers provider-side server-side web search | Yes | Yes | 100000 chars |
| AskUserQuestion | `AskUserQuestion` | Main agent | User interaction, the permission UI collects the answer | Yes | Yes | 100000 chars |
| Subagent | `Agent` / `Task` | Main agent | Agent runtime, background tasks, worktree, transcript, side effects of delegated tools | Yes at the orchestration layer, read-only-ness computed dynamically per sub-tool | Yes at the orchestration layer, write conflicts managed by sub-tools and the task runtime | 100000 chars |
| Workflow | `Workflow` | Main agent (called only after explicit user opt-in) | Workflow run, child session, background runner, session-scoped script copy, workspace side effects of the orchestrated agent | No | No | Small result, state goes through workflow tables |
| EnterPlanMode | `EnterPlanMode` | Main agent | Ask for user consent and switch the session mode to plan | No | No | 100000 chars |
| ExitPlanMode | `ExitPlanMode` | Main agent | Submit the plan, ask for user consent and exit plan mode | No | No | 100000 chars |
| TodoRead | `TodoRead` | Main agent | Read the session todo state | Yes | Yes | 100000 chars |
| TodoWrite | `TodoWrite` | Main agent | Replace the session todo state | Yes, session-only | No | 100000 chars |

## Spark implementation orientation

These documents only define the semantics of the tool layer, and do not require implementing all capabilities at once. When landing, implement the stable contracts and tests first:

- File tools first implement the read-before-write constraint of `Read -> Edit/Write` and mtime/content protection against concurrent modification.
- The search tools keep the two direct tool implementations `Glob/Grep`. The current default uses the
  embedded search branch: the tool pools of both the main agent and the `Explore` sub-agent hide direct `Glob/Grep`,
  and repository search is taken over by the Bash `find` / `grep` functions. Only when the Windows CMD or legacy shell fallback
  cannot inject Bash functions does it go back to the non-embedded/direct branch and expose `Glob/Grep`.
- Bash first implements the argument array, cross-platform shell adapter, permission declarations, timeout, cancellation, output truncation and sandbox interface, and then gradually adds complex parsing.
- WebFetch first implements the explicit network adapter, domain permissions, redirect safety policy, cache and large-content budget.
- WebSearch currently uses a client tool wrapper: the main request exposes only the ordinary `WebSearch` client tool, the handler internally issues another model request containing only the provider-native `web_search`; the adapter is only responsible for the internal native helper mapping, and does not restore HTML scraping.
- AskUserQuestion first implements non-blocking session state, a recoverable pending prompt and unified SDK/TUI output.
- Subagent first implements the agent definition registry, tool pool resolver, isolated execution context, background task, transcript/resume and trace propagation, and then considers fork, worktree, remote and teammate.
- Todo has implemented session store persistence, the tool contract, the TUI/Spark app-server plan projection, resume context injection and the compact summary carrying todo state; later changes should keep these projections consuming only runtime/session events, and not read storage directly.
