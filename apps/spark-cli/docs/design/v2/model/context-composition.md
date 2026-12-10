# Context Composition

> Status: P1 part 1 is implemented (CLI generation, preview, protocol, App-side interface). For the overall design see [Extension host](../../../../../../docs/plugins/extension-host.md).
> Baseline: staging `2015563fc3`; at implementation time it was re-checked against the code, and the differences have been folded into this doc.

## 1. Goal

Let consumers outside the App (the first is the extension plugin) read "how much each part of the current model request takes".

- Give only categories, item names and sizes, not the body text.
- Before sending (draft), give a preview of the first request. The preview has no side effects.
- Notify on change; the notification carries only a revision number, and the consumer pulls on demand.

## 2. Current state (facts before implementation)

- Before each model request, the runtime already computes a breakdown: `buildContextUsageSnapshot` (`packages/core/src/runtime/methods/context-usage.ts:119-253`), called at `model.ts:147-149`. It has 7 categories, each with `chars`, `tokens`, `tokenMethod`, and details.
- This breakdown has two outputs:
  - The debug log `context_usage_snapshot` (`context-usage.ts:45-57`). By the definition in [debug-observability](../debug-observability.md), it is not a stable API.
  - Reduced to `{source, chars}` and sent down as `ModelComplete.contextUsageBreakdown`, only on the main-turn request (`turn-model-step.ts:749-751`). The App uses it to draw the segment bar of the input box usage ring ([segment bar spec](../../../../../../docs/superpowers/specs/2026-06-11-context-usage-breakdown-bar.md)).
- The `source` in the ring wire format is a strict enum with 7 values (`packages/shared/src/forge-protocol-legacy-types.ts:499-514`).
- There is no context preview API.

### 2.1 Gaps in the current breakdown

| Gap | Location |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------- |
| A user message starting with `<system-reminder>` is excluded from messages, so reminders such as environment, agent listing, ToolSearch announcement and todo are not counted; under MCS reminders become system messages, which are likewise not counted | `context-usage.ts:147-155` |
| `deferLoading` tools are still counted with the full schema | tool classification |
| `app__` tools are counted as built-in tools, because only the `mcp__` prefix is recognized | `runtime/helpers/tool-result.ts:144-157` |
| The compact summary has no separate category and falls under messages | the `compactBoundary` message at `compact-active.ts:624-627` |
| Skills and instructions are estimated by builder sections and do not read the real attachment text | `context-usage.ts:134-140` |

Source information is available: `buildProviderRequestMessages` returns `sourceEntries` with the same indexes as messages (`runtime/helpers/provider-request-messages.ts:33-43,106-113`), and `metadata.source` can tell apart the reminder source, real user input and `compactBoundary` (`agent/message-history.ts:63-96`). For system reminders projected by MCS, `sourceEntries` points back to the original attachment; system messages in the context prefix have no metadata and are attributed by `latestContextBuildResult.sections`.

## 3. Design

### 3.1 One breakdown, two outputs

`buildContextUsageSnapshot` is changed to call the classification pure function `classifyContextComposition`, with no second set built. It produces **fine categories**; the coarse categories the ring needs are projected from the fine categories by the pure function `projectContextCompositionToUsageSources`. There is only one computation.

| Fine category id | Content | Source | Coarse category projected to the ring |
| ----------------------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `system_prompt` | System prompt | sections: `system` injection, source is not `skills`/`tools` | `system_prompt` |
| `meta_user_context` | Instructions (AGENTS.md, memory index) | The real text announced by `context_prefix` in the request; the old `<system-reminder>` prefix with no metadata | `meta_user_context` |
| `skills` | Skill list | The real text of all `skills_listing` announcements in the request (first and incremental) | `skills` |
| `tool_prompt` | Tool descriptions | sections: source `tools` | `tool_prompt` |
| `system_tool_schemas` | Built-in tool definitions | Request tools, not `mcp__`/`app__`, not deferred | `system_tool_schemas` |
| `mcp_tool_schemas` | MCP tool definitions | Request tools, `mcp__` prefix | `mcp_tool_schemas` |
| `app_tool_schemas` | Page tool definitions (`app__` prefix) | Request tools, `app__` prefix | `system_tool_schemas` (same as before the change) |
| `deferred_tool_schemas` | Deferred tools, counting only `{name, description}` | Request tools, `deferLoading: true` | `mcp__` prefix goes to `mcp_tool_schemas`, the rest to `system_tool_schemas` |
| `reminders` | Other reminders (environment, model, date, Git, mode, subagent list, ToolSearch announcement, todo, etc.) | Messages from the other known reminder sources in the request | `meta_user_context` |
| `compact_summary` | Compact summary | Messages with `metadata.compactBoundary` | `messages` |
| `messages` | Conversation messages | The remaining messages; the new-turn notification with `inputPresentation: "task_notification"` is also here | `messages` |

- Each message is counted for `chars` by `JSON.stringify({role, content, toolCalls, toolCallId, toolName})`, and tokens are estimated with `estimateTokens` (the same basis as messages before the change). Tools are counted by the full contract JSON; deferred tools count only `{name, description}`.
- The existing 7 ids are not renamed. The ring wire-format enum is **not changed by a single character**; the new categories appear only in the query result of §3.3. Reason: the CLI version of a remote workspace can differ from the App; adding a value to a strict enum makes the old side fail to parse.
- After the gaps are fixed, the ring values are more accurate (reminders count into "other", instructions count by real text), with the shape and enum unchanged.
- Known limitation: when the model capability `foldRemindersIntoToolResults` is true, reminders right after a tool batch are merged into the tool message, and this part counts into `messages`. For the merged message `sourceEntries` keeps only a representative entry and cannot split it again.
- The types of the fine categories come from the shared wire format (§3.2), and `runtime/types.ts` is not changed (the original design planned to extend `ContextUsageCategory.source`; at implementation it was changed to two separate sets of types, coarse and fine, so that the 1048-line file does not grow).
- New CLI code goes in `packages/core/src/runtime/context-composition/` (classification, state, preview) and `packages/bootstrap/src/forge-protocol/context-composition/` (revision number and protocol handling). The two directories and the shared wire format belong to the managed module `context-composition`.

### 3.2 Wire format

Put in `packages/shared/src/forge-protocol-v4/context-composition/contract.ts` (managed module `context-composition`); the zod schema is the only definition, exported via `@spark/shared/forge-protocol-v4`.

```ts
interface ContextComposition {
  sessionId: string;
  revision: number; // monotonically increasing per session, see §3.4
  phase: "request" | "draft-preview";
  measuredAt: number; // millisecond timestamp
  model: { providerId: string; modelId: string; contextWindow: number | null };
  tokenMethod: "estimated";
  estimatedTokens: number; // sum of the tokens of all categories
  providerInputTokens?: number; // only in phase=request: the input tokens the provider reported for that request
  providerContextTokens?: number; // only in phase=request: the same value as the input box usage ring (input + this output)
  freeTokens: number | null; // max(0, contextWindow - estimatedTokens); null when contextWindow is unknown
  categories: Array<{
    id: ContextCompositionCategoryId; // the fine category of §3.1
    tokens: number;
    chars: number;
    items?: Array<{ name: string; tokens: number }>; // in descending token order, at most 50
  }>;
}
```

- Give only names and sizes: tool names, skill names, instruction file paths, reminder source names, section names, message roles. Do not give message body, tool schema or reminder body.
- Item names are at most 200 characters. Categories with value 0 are not returned.
- Tokens are estimates (`estimateTokens` at `context/utils.ts:12-18`); `providerInputTokens` is for comparison, taking `getModelUsageInputWindowTokens(usage)`.
- `providerContextTokens` takes `getModelUsageContextTokens(usage)`, the same function and the same usage as the V4 state `usage.contextWindow.usedTokens` (the input box usage ring), so the two are equal. It has this request's output tokens more than `providerInputTokens`: these tokens enter the context of the next request. A consumer that wants to align with the ring should use it, and not add input and output itself.
- Compatibility: the App-side schema is strict. New fields are optional; the query comes only from the local workspace (`context.get` of the extension host, see `docs/plugins/extension-host.md` §16), and the local CLI and the App are the same build, so a new CLI facing an old App does not occur. The CLI of a remote workspace can be newer than the App; when this query is later opened to remote sessions, a capability bit must be added first.

### 3.3 Protocol

- Query: `v4/conversation/contextComposition`, params `{ sessionId, modelSelection? }` (strict), returns `{ composition: ContextComposition | null }`.
  - Returns `null` when the session is not in memory, and does not cold-start or restore a session for the query (existing-only).
  - Returns `null` when the session has no model selection and none is given in the params.
  - The latest request composition is valid (§3.4) and the model has the same `providerId`/`modelId` as the queried model: return that request's composition, `phase: "request"`. The thinking level does not affect composition and is not compared.
  - Otherwise (draft, not yet sent, model just changed, request composition invalidated): return the next request previewed for the queried model, `phase: "draft-preview"`.
  - `modelSelection` is the full model selection (with thinking level); when omitted, the session's current model is used. When the queried model does not exist in the provider registry, the error of the model factory is returned to the caller as is.
- Notification: `v4/conversation/contextCompositionChanged`, params `{ sessionId, revision }`. Live-only, not in the snapshot.
- When an old CLI does not recognize the method it returns method-not-found (-32601). The App side treats it as `null`, and the UI shows "not supported by the current version".
- `V4_METHODS.conversationContextComposition` / `V4_NOTIFICATIONS.conversationContextCompositionChanged` of `transport.ts`; `bootstrap/src/forge-protocol/server.ts` only adds one case line, with the logic in `forge-protocol/context-composition/handler.ts`.

### 3.4 Change triggers and revision number

The only owner of the revision number is the bootstrap `ContextCompositionRevisionTracker` (one per protocol server).

- It starts from 0 per session and increases monotonically within the CLI process; runtime rebuild (cold resume) does not reset it. After a CLI process restart it starts again from 0, and the consumer refreshes on notifications and does not compare across processes.
- The query reads the revision number **before** measuring. If there is another change during measuring, the later notification carries a larger revision number, and the consumer discards the old result by revision number.
- The runtime calls listeners synchronously on the events below; the tracker uses `queueMicrotask` to merge multiple triggers of the same session within the same event loop turn into one "revision plus one + one notification", with no timer.

| Event | Location | Request composition |
| ------------------------------------- | ------------------------------------------------------------------------------------------------ | ----------------------------------------------------- |
| The main-turn request breakdown is computed | `runModelTextRequest` of `model.ts` | Recorded as the latest request composition |
| That request completes and the provider usage arrives (new) | same, before returning the result | Fill in `providerInputTokens` and `providerContextTokens` |
| Compact completes | `compact-active.ts`, after the history is replaced | Invalidated |
| Tool cache invalidated (MCP, page tool change) | `invalidateToolCache` of `config.ts` | Invalidated |
| Context prefix rebuilt | `rebuildContextPrefix` of `context-refresh.ts` | Invalidated |
| Model change | `setModel` of `bootstrap/src/app/session-facade.ts` calls `runtime.markContextCompositionChanged()` | Invalidated |

"Invalidated": after these events the composition of the next request will certainly differ, and returning the old request's composition would mislead, so the query becomes a preview until the next main-turn request's breakdown is computed. The prefix is also rebuilt at turn start, so a query before the first request of each turn is a preview.

Fact: MCP `list_changed` produces no event on its own between turns and is checked only at turn start (`mcp.ts:222-266`, `turn-loop.ts:94`). So an MCP tool change between turns is not reflected until the next turn. This version does not change it.

### 3.5 Draft preview

The runtime method `getContextComposition({ modelSelection?, traceContext? })` goes in the order below when a preview is needed, simulating on a **copy** of the entries:

1. `ensureContextInitialized(trace, model)`（`context.ts:43-100`）
2. `initializeMcp`
3. Create a new context builder for the queried model and `build()`, `persistEnvInfo: false`, without writing back to `contextBuilder`/`latestContextBuildResult`/history (not calling `rebuildContextPrefix`). The prefix is replaced by the new result, followed by the conversation part of the history.
4. Simulate the input attachments and pre-request announcements with pure functions, in the same order as `turn-loop.ts`: environment, model, output style instruction -> ToolSearch announcement (`buildToolSearchAnnouncement`) -> subagent list (`collectRuntimeAgentListing`) -> skill list (`collectSkillsListing`) -> plan mode reminder (`buildRuntimeModeReminderBody`) -> output style reminder -> instructions, Git, date (`buildRequestAnnouncements`).
5. `prepareRuntimeProviderRequest` (which contains `buildToolExposure`)
6. Produce the result with the same classification function of §3.1

**Not done**:

- Do not call `persistAnnouncements`. Fact: it writes to the DB, and calling it on a draft would promote the session from deferred to immediate persistence (`v4-bridge.ts:1273-1320`, `server-operations.ts:3213-3216`).
- Do not write history, send requests or run hooks.
- No IO probing: the environment announcement reuses the history or the startup snapshot (does not re-probe the repo properties of cwd), the Git announcement takes the startup snapshot (does not call `resolveGitContext`, and does not consume `sessionStartGitPrefetch`), and the reply language is not read from the Host (the preview undercounts one pending `language` announcement).
- Do not simulate reminders that need IO or consume one-time state: the todo reminder (reads todos), the plan mode exit reminder, the silent turn reminder (only on non-first steps), and the Memory update (consumed when taken).

**Acceptable side effects**: `ensureContextInitialized` starts MCP connections, creates the memory and gen-ui directories, and sets up the context prefix in memory (`context.ts:81,89,97,195`). There is precedent: the skills panel also goes through this path (`skill-reference-catalog.ts:21-24`). These would also happen on the first send of a draft anyway, and none is written to the DB.

### 3.6 App side

`ISparkAgentService` (`packages/services/src/spark-agent/sparkAgent.ts`) adds two optional methods, implemented in `contextCompositionClient.ts`, with `sparkAgentService.ts` only wiring them up:

```ts
getContextComposition?(
  params: SparkAgentContextCompositionParams, // { workspacePath, workspaceIdentity?, remoteSessionId?, sessionId, modelSelection? }
): Promise<ContextComposition | null>;
onDynamicContextCompositionChanged?(
  target: SparkAgentWorkspaceTarget,
): Event<ContextCompositionChangedEvent>; // { sessionId, revision }
```

- `getContextComposition` is existing-only: it returns `null` when the workspace has no running CLI, and does not start a CLI for the query. When the CLI returns method-not-found it returns `null` and does not throw. Other errors are thrown as usual.
- Notifications are routed to the workspace by `sessionId`; with invalid params they are dropped and a debug log is written.
- Serves only the local workspace. Remote workspaces do not connect to the extension data pump (decided by the Window Host in part 2).

## 4. Tests (write tests before implementing)

| # | Content | Test file |
| --- | ------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| 1 | Classification: reminders (including MCS system reminders), `app__` tools, deferred tools, compact summary, and the real text of instructions and skills each land in the right fine category | `packages/core/tests/context-composition/classifier.test.ts` |
| 2 | Projection: the coarse categories have only the existing 7 values, and each fine category projects to the coarse category in the §3.1 table | same as above |
| 3 | The preview has no side effects: before and after the call the session is still a draft (not persisted), the number of conversation history entries is unchanged, and there is no announcement written to the DB | `packages/core/tests/context-composition/runtime.test.ts` |
| 4 | Revision number: each §3.4 event triggers the listener; multiple triggers in the same turn send only one notification and add only one to the revision | same as above + `packages/bootstrap/tests/context-composition/tracker.test.ts` |
| 5 | Query: same model returns `request`; after a model change returns `draft-preview`; a session not in memory returns `null` | `packages/core/tests/context-composition/runtime.test.ts` + `packages/bootstrap/tests/context-composition/protocol.test.ts` |
| 6 | Item cap: more than 50 items keeps only the first 50; item names are truncated to 200 characters | `packages/core/tests/context-composition/classifier.test.ts` |

Protocol-layer integration: `packages/bootstrap/tests/context-composition/protocol.test.ts` goes through a real `ForgeProtocolAgentServer`: create a draft session -> call `v4/conversation/contextComposition` -> get `draft-preview`, with system prompt and built-in tools not 0 -> assert the session is still a draft (`record.persistence === "deferred"`, no session row in storage).
