# Subagent Claude Code Compatibility Spec

## 2026-09-14 Agent Listing Attachment Update

The current listing attachment contract is in [Agent listing attachment](subagent-listing-attachment.md): the listing
migrated from the tool description to the `agent_listing_delta` attachment (projected as MCS or user reminder by capability and position), and is backfilled from preserved history after compact.
A future add/remove is reserved through the read-only definitions entry; existing loading, override priority and execution snapshot keep the original contract.

> **Current state**: the runtime alias rules still hold; UI historical compatibility has migrated to V4 tool row adaptation and the unified ToolCall renderer.

## Background

Spark's subagent dispatch tool is named `Agent`; the Claude Code plugin ecosystem's subagent dispatch tool is named `Task`. Skill docs of `.claude-plugin` like Superpowers directly tell the model to call `Task`; if only a prompt mapping were appended at `SessionStart`, the model, hook matchers, background task resume and UI projection would each keep an inconsistent interpretation.

So Spark's compatibility goal is to wire `Task` in as a structured runtime alias, not to text-patch a single plugin. The provider-visible `tools[]` facing first-party models still exposes only canonical `Agent`; `Task` is only for historical calls, hook matchers and internal compatibility.

## Compatibility Principles

- `Agent` is Spark's canonical subagent tool.
- `Task` is a Claude Code compatibility runtime alias, delegating to `Agent`'s handler underneath, but by default not entering the provider-visible `tools[]`.
- The two share input/output schema, permission capabilities, result budget, timeout, cancellation and trace policy.
- The compatibility layer must not change the actual tool-call trajectory: when the model calls `Agent` the hook input stays `Agent`; when the model calls `Task` the hook input stays `Task`.
- No tool mapping is injected through Superpowers-specific additional context; all Claude Code plugins reuse the same runtime compatibility.

## Tool Registration

`Task` is registered as an independent `ToolEntry`, but reuses `agentToolEntry`'s handler and runtime declaration; `ToolRegistry.toContracts()` filters out `providerVisible: false` aliases. The registration boundary is exactly the same as `Agent`'s:

- The parent runtime registers the `Agent` / `Task` runtime entries only when a `subagentPort` exists.
- Without subagent capability, neither runtime entry is registered, avoiding historical/internal calls reaching a non-executable tool.
- The provider-visible `tools[]` contains only `Agent`, not `Task`.
- The allowlist still filters by actual tool name; an explicit allowlist not containing `Task` does not additionally pass `Task`.

Core implementation locations:

- `apps/spark-cli/packages/core/src/tool/handlers/agent.ts`
- `apps/spark-cli/packages/core/src/tool/handlers/index.ts`
- `apps/spark-cli/packages/core/src/tool/compat.ts`

## Sub-Runtime Recursion Prevention

The child agent runtime currently forbids recursively creating subagents. Previously only `Agent` was filtered; after adding `Task`, both must be treated as the same kind of subagent dispatch tool.

Rules:

- With `allowedTools: ["*"]`, available tools are inherited from the parent tool list, but `Agent` / `Task` are filtered.
- When `disallowedTools` exists, subagent dispatch tools are still filtered first, then the disallow is applied.
- Explicit `allowedTools` does not additionally extend the alias; the child runtime itself never registers `Agent` / `Task`, so even a miswritten profile cannot use them.
- The child runtime does not expose `EnterPlanMode` / `ExitPlanMode`. The reason: a subagent has no reliable user-approval recovery surface; once the child model enters plan mode, `ExitPlanMode` would request user confirmation and could leave the parent turn waiting forever. This limit must be enforced uniformly at the child provider-visible tool list layer, covering the built-in `general-purpose`, `Explore`, custom profiles' `tools: ["*"]` and explicit `tools`.

Core implementation locations:

- `apps/spark-cli/packages/core/src/runtime/methods/subagent.ts`
- `apps/spark-cli/packages/core/src/tool/compat.ts`

## Hook Matcher Compatibility

A Claude Code plugin hook may write `matcher: "Task"`, while a Spark native call may still be `Agent`. The Spark hook runner supports one actual `matchValue` plus a set of compatible `matchValues`:

- An `Agent` call matches both `Agent` and `Task` matchers.
- A `Task` call matches both `Task` and `Agent` matchers.
- The `toolName` in hook stdin always keeps the actual tool name that occurred.
- Other hook events are unaffected; without an alias, matching stays by the single matcher.

Core implementation locations:

- `apps/spark-cli/packages/core/src/hooks/types.ts`
- `apps/spark-cli/packages/core/src/hooks/runner.ts`
- `apps/spark-cli/packages/core/src/tool/executor/hook-flow.ts`
- `apps/spark-cli/packages/core/src/tool/compat.ts`

## Background Tasks and Permissions

`Agent` / `Task` always run in the background when the 「子智能体总在后台运行」 (Subagents Always Run in Background) toggle (runtime `subagents.alwaysBackground`) is on (the default), returning `async_launched` at launch; when off, a `run_in_background` background request returns `async_launched`. Background task tracking needs to treat `Task` as the same kind of subagent task:

- `Task`'s async launch resumes its snapshot via `subagentPort.getTask`.
- `Task` does not use ordinary execution background cancel; like `Agent`, it is managed by the subagent lifecycle.
- The permission service / scheduler classifies `Task` as a read-only, low-risk session-scope subagent tool; the permission declaration still comes from the shared `agentToolEntry.permission`.
- Toggle on (2026-11-18): the model-visible input has no `run_in_background`; when plugin instructions or the model still pass it, the runtime schema drops the field without erroring. Each call directly returns `async_launched` and enters the background snapshot lifecycle; executions forbidden from background (`modelOverride.background: "deny"`) switch to foreground, without erroring.
- Toggle off: `run_in_background` is a fixed capability of `Agent` / `Task`: a background request directly returns `async_launched` and enters the background snapshot lifecycle; foreground execution can automatically switch into the same background path after a timeout via `subagents.autoBackgroundMs`; when the user sends immediately during foreground execution, the waiting foreground execution also switches into the same background path; startup phase, finishing phase (child completed, failed or idle-timed-out) and background-forbidden executions are still cancelled (2026-10-29, see `apps/spark-cli/docs/design/v2/loop/turn-steering.md` foreground subagent to background).
- Toggle rules are in `apps/spark-cli/docs/design/v2/tool/07-subagent.md` "Spark Current Implementation".

Core implementation locations:

- `apps/spark-cli/packages/core/src/tool/executor/background-tasks.ts`
- `apps/spark-cli/packages/core/src/permission/service.ts`
- `apps/spark-cli/packages/core/src/tool/scheduler.ts`

## UI and Historical Data

The App/UI layer needs to recognize both the current `Task` and historical Spark Agent projections:

- `packages/shared/src/tool-identity.ts` classifies `Task` into the `agent` family.
- The service layer and UI message normalization accept `Task` when parsing agent activity results.
- `packages/ui/src/lib/toolIdentity.ts` keeps the legacy fallback: in historical data, `kind: "think"` + `title: "Task"` is still legacy agent identity, and must not be wrongly upgraded to non-legacy just because `Task` became a current tool name.

Core implementation locations:

- `packages/shared/src/tool-identity.ts`
- `packages/services/src/spark-agent/zcodeTaskServiceAdapter.ts`
- `packages/ui/src/v4/toolCallRowAdapter.ts`
- `packages/ui/src/ToolCallBlocks.tsx`
- `packages/ui/src/lib/toolIdentity.ts`

## Test Matrix

Key regression coverage:

- `apps/spark-cli/packages/core/tests/tool-contracts.test.ts`: `Agent` / `Task` are registered only when the subagent port is available, and share handler/schema/permission; provider-visible contracts contain only `Agent`.
- `apps/spark-cli/packages/core/tests/tool-hook-context.test.ts`: `Agent` / `Task` hook matcher alias matches both ways, hook input is not rewritten.
- `apps/spark-cli/packages/core/tests/main-tool-pool.test.ts`: the parent runtime has `Agent` runtime capability, `Task` kept only as a non-provider-visible alias.
- `apps/spark-cli/packages/core/tests/subagent-explore.test.ts`: the child runtime does not expose `Agent` / `Task`.
- `apps/spark-cli/packages/core/tests/tool-executor-trace.test.ts`: Superpowers `SessionStart` no longer appends a dedicated tool mapping.
- `packages/ui/test/toolIdentity.test.ts`: the boundary between the current `Task` and the historical `title: "Task"` legacy projection does not cross.

## Extension Rules

When adding a Claude Code tool compatibility alias, check at the same time:

- Whether tool registration should be exposed as a real provider-visible tool, or only as a runtime alias.
- Whether the hook matcher needs an alias, while hook input should still keep the actual tool name.
- Whether the child runtime allowlist / disallowlist needs to filter recursion or dangerous capabilities.
- Whether background tasks, permission, scheduler are handled as the same tool family.
- Whether shared/UI identity would wrongly hurt historical projection data.
- Whether `docs/plugin-hooks-compat.md` and the concrete plugin spec need updating.
