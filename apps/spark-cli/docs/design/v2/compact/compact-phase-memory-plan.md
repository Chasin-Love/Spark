# Compact Phases and Memory Refactoring Plan

## Document Scope

Based on Spark's current compact implementation, this document lists what to change next: compact phase semantics, history replacement, context baseline and the memory read/write path. It is an incremental plan on top of `docs/design/v2/compact/README.md` and `plan.md` and does not replace the existing compact main route.

The current implementation already has:

- The `/compact` manual compression entry.
- The auto compact policy and failure circuit breaker.
- Reactive compact retry after a provider context overflow.
- The compact summary prompt, tool calls in the summary reply are not executed (see README "Summary Text Selection"), prompt-too-long retry.
- The compact timeline part, summary message and compact boundary event.
- On resume, restoring provider-visible history from after the latest compaction boundary.
- compact phase/compactReason metadata, covering the manual, pre-request, mid-turn and reactive paths.
- Memory read path: loads a lightweight summary from the project `memory_summary.md`, injects it as dynamic system context, and records skipped/loaded/failed logs.

The main gap is not "there is no compact", but:

- After compact it only replaces the in-memory provider messages, and lacks a stronger history replacement abstraction.
- The context prefix is rebuilt every time, and lacks a reference context baseline/diff.
- The memory write path does not yet have a background extraction/consolidation pipeline.
- Compact and memory do not yet have a clear boundary.

## Todo: Three Compact Phases

The three phases here mean the three core moments of compact: standalone manual compact, compact before a new turn's request, and compact before a follow-up request within an agent turn. Spark's existing reactive compact retry is a complementary capability, kept but labeled separately as `reactive/provider_overflow`.

- [x] T1: Add `CompactPhase` and `CompactReason` in the contract, and let the boundary/timeline payload optionally carry them.
- [x] T2: Mark the `/compact` manual entry as `standalone_turn/user_requested`.
- [x] T3: Mark auto compact after the user message and before the first provider request as `pre_request/context_limit`.
- [x] T4: Mark auto compact before the next provider request caused by a tool follow-up or pending input as `mid_turn/context_limit`.
- [x] T5: Mark the compact retry after a provider context overflow as `reactive/provider_overflow`, not mixed into the statistics of the three phases above.
- [x] T6: Add tests for `mid_turn` compact, proving that compact happens after one model response completes and before the next sampling, not midway through a streaming delta.
- [ ] T7: Converge summary persistence, the boundary event, timeline completed and in-memory replacement into the `HistoryReplacement` installation flow.
- [x] T8: Clarify the handling policy of the initial context after compact: in the first stage both `pre_request` and `mid_turn` keep the existing context prefix; the reference context baseline/diff is introduced later.
- [x] T9: The first stage implements only the memory read path, ensuring memory instructions can be kept or rebuilt by compact as a context prefix.
- [ ] T10: The memory write path does not directly consume the synthetic compact summary as a source of truth, and prefers the original user messages, tool results and verification evidence.

## 1. Comparison with the Existing Implementation

### 1.1 Runtime Trigger Points

Currently in a regular turn Spark first writes the user message and then enters the tool loop. `autoCompactIfNeeded` is called before every model request.

```text
user input persisted
-> messageHistory.addUser
-> while true:
     drain pending input if modelStepCount > 0
     autoCompactIfNeeded
     build model messages
     model request
     if tool calls:
       execute tools
       inject tool results
       continue
     else:
       complete turn
```

This means current auto compact may already happen at two moments:

- Before the first model request: after the user message, before the provider request.
- Before a tool follow-up: after the tool result is written into history, before the next provider request.

Both keep `trigger = auto` and are distinguished by `phase` as `pre_request` and `mid_turn`; Spark has already written this semantics into the boundary/timeline.

Related code:

- `executeTurn` in `packages/core/src/runtime.ts`
- `autoCompactIfNeeded` in `packages/core/src/runtime.ts`
- `reactiveCompactAfterContextExceeded` in `packages/core/src/runtime.ts`
- `compactActiveConversation` in `packages/core/src/runtime.ts`

### 1.2 Contract Layer

The current contract already has:

- `CompactTrigger`
- `CompactPhase`
- `CompactReason`
- `CompactStatus`
- `CompactTimelineStatus`
- `CompactFailureReason`
- `CompactBoundaryPayload`
- `CompactTimelinePayload`
- `buildPostCompactItems`
- `getItemsAfterLastCompactBoundary`

Missing:

- `initialContextStrategy`
- Source of the post-compact token estimate
- Follow-up metadata, such as `needsFollowUp` and `modelStepIndex`

### 1.3 Persistence and Resume

The current summary message is persisted as a user message, and written with:

- synthetic text part
- compaction part with `compactBoundary`

On resume the hydrator restores history from after the latest compaction boundary. This already satisfies the first version of active chain truncation.

Still to be strengthened:

- Atomicity semantics of compact timeline started/completed and the boundary.
- An auditable structure for replacement history.
- An actual recovery test for the preserved segment.
- Recompute token usage after compact, or explicitly state the source of the "estimated value".

### 1.4 Memory

The first-stage read path is implemented: bootstrap derives the project memory root from the CLI storage root and the current workspace, the runtime reads `memory_summary.md` during context initialization, and injects it into the dynamic system section through `ContextSource = "memory"`. The read behavior is controlled by `features.memory`, `memory.use` and `memory.summaryMaxBytes`; a missing or empty summary only records a skipped debug log.

The write path is not implemented yet. memory keeps being modeled as an independent capability and is not stuffed inside `packages/core/src/compact`. compact may later depend on memory as a summary source, but memory writing, indexing, citation and background consolidation still need independent design.

## 2. Target Design

### 2.1 Compact phase and compactReason

New contract:

```ts
export const CompactPhase = {
  StandaloneTurn: "standalone_turn",
  PreRequest: "pre_request",
  MidTurn: "mid_turn",
  Reactive: "reactive",
} as const;

export const CompactReason = {
  UserRequested: "user_requested",
  ContextLimit: "context_limit",
  ModelDownshift: "model_downshift",
  ProviderOverflow: "provider_overflow",
} as const;
```

Mapping:

| Current path | trigger | phase | compactReason |
| --- | --- | --- | --- |
| `/compact` | `manual` | `standalone_turn` | `user_requested` |
| auto compact after the user message, before the first request | `auto` | `pre_request` | `context_limit` |
| auto compact before a tool follow-up | `auto` | `mid_turn` | `context_limit` |
| compact retry after a provider overflow | `reactive` | `reactive` | `provider_overflow` |
| future model downshift / switch to a small-window model | `auto` | `pre_request` | `model_downshift` |

`CompactBoundaryPayload` and `CompactTimelinePayload` should both contain `phase` and `compactReason`. The old field `trigger` is kept, to avoid breaking the UI and reducer. The existing `reason` field on the Timeline is kept for the failure/display reason and is not reused as the compact trigger reason.

### 2.2 MidTurn compact

The current runtime already runs auto compact before the next request in the tool loop, but the phase needs to be identified explicitly.

Suggested addition:

```ts
type CompactRequestContext = {
  trigger: CompactTrigger;
  phase: CompactPhase;
  compactReason: CompactReason;
  modelStepIndex: number;
  hasToolFollowUp: boolean;
  hasPendingInput: boolean;
};
```

In the while loop:

```text
if modelStepCount === 0:
  phase = pre_request
else:
  phase = mid_turn
```

If `modelStepCount > 0` and tools were just executed or pending input was just drained, then after auto compact completes the next model request continues. This is the `mid_turn` semantics.

Acceptance:

- When a long task with tool calls triggers auto compact before the second model request, the event has `phase = mid_turn`.
- Mid-turn compact is not triggered after the final assistant text with no follow-up.
- Compact is not triggered during streaming deltas.

### 2.3 History Replacement Abstraction

Currently `messageHistory.replaceMessages(postCompactMessages)` is an in-memory replacement, and persistence relies on the summary message + compaction part. The next step should converge this into a clear interface:

```ts
interface HistoryReplacement {
  boundary: CompactBoundaryPayload;
  replacementMessages: ModelInputMessage[];
  summaryMessageId: MessageId;
  preservedSegment?: CompactPreservedSegment;
  tokenUsageEstimate: {
    value: number;
    method: "estimated" | "provider_usage" | "provider_count";
  };
}
```

`compactActiveConversation` does not write summary, boundary, timeline and messageHistory in scattered places, but produces a replacement, which a session history service then installs atomically.

In the short term the existing way of writing can be kept, but the spec and tests must be added first, to avoid later partial compact, memory compact and resume relink becoming complicated.

### 2.4 Reference context baseline

The purpose of a reference context baseline is to avoid injecting the full initial context repeatedly every round: a diff is injected only when the baseline changes. Spark's current context builder builds the full prefix at each initialization.

Suggested in two steps:

1. First do no diff, and only define `ContextBaseline` in the spec:

```ts
interface ContextBaseline {
  baselineId: string;
  turnId?: TurnId;
  modelRef: string;
  cwd: string;
  permissionMode: string;
  userInstructionsHash?: string;
  projectContextHash?: string;
  skillsHash?: string;
  memorySummaryHash?: string;
}
```

2. After compact/memory are stable, split the context builder into:

```text
buildInitialContext
buildContextDiff
recordContextBaseline
clearContextBaselineAfterCompact
```

If MidTurn compact is to continue the request immediately, it cannot rely on "the next round's initialization" to restore context; the necessary context prefix must be kept or reinserted in the replacement messages.

### 2.5 Memory read path

Do a lightweight read path first, with no background writes.

Directory:

```text
<storage.dir>/memories/
  memory_summary.md
  MEMORY.md
  skills/
  rollout_summaries/
```

Configuration:

- `features.memory` controls the master switch.
- `memory.use` controls whether read instructions are injected.
- `memory.root` is derived from `storage.dir` by default, with no new environment variable.
- `memory.summaryTokenLimit` defaults to 5000.

New context section:

- source: `memory`
- injection target: `system` or `meta_user`; the first version suggests `system`, injected as a developer-side instruction.
- The content contains only `memory_summary.md` and the retrieval rules, not all memory files.

The first version does not require the model to output XML citations, but an optional citation contract should be designed, for the TUI or debugging to later trace "which memory files were used this round".

### 2.6 Memory write path

Background generation comes in the second stage and cannot ship together with the read path.

In two stages:

```text
Phase 1:
  completed sessions/transcripts
  -> raw memory JSON/markdown
  -> state DB

Phase 2:
  raw memories
  -> memory workspace
  -> restricted consolidation agent
  -> MEMORY.md, memory_summary.md, skills/*, rollout_summaries/*
```

Limits:

- An ephemeral session does not generate memory.
- A subagent does not generate memory by default.
- The consolidation agent disables memory, to avoid recursion.
- The consolidation agent sandbox only allows writing to the memory root.
- A memory update needs to be auditable, retryable and pausable.
- When the user explicitly asks to update memory, write to `extensions/ad_hoc/notes/` and do not change `MEMORY.md` directly.

### 2.7 Relationship Between Compact and Memory

compact and memory are separate modules, but they relate through the initial context and the transcript evidence chain.

On the read path, memory instructions are part of the initial context. That is, if the replacement history drops the context prefix after compact, the next model request loses the rules of "how to look up memory and how to cite memory". The injection rule for the initial context differs by phase:

- Manual compact and `pre_request` compact: after compact the reference baseline is cleared, so that the next regular turn rebuilds the initial context in full, and it is not injected in the replacement history.
- `mid_turn` compact: the same turn still has to continue requesting the model right away, so the initial context must be inserted back into the replacement history immediately (before the last user message).

The first stage of Spark has no reference baseline/diff, and must still hold this constraint: after `mid_turn` compact completes, the context prefix of the next provider request must still contain system, project instructions, skills and memory read instructions.

On the write path, memory should not treat the compact summary as the only source of truth. memory extraction should trust the original user messages, tool calls/results and verification evidence in the transcript, and exclude synthetic content such as compaction products, developer messages and reasoning. When Spark later does memory write it should follow:

- The compact summary can serve as a navigation clue, helping to understand what happened in a long session.
- Facts for long-term memory must be recorded from the original transcript, tool results, test output or the user's explicit preferences.
- The consolidation agent disables memory read/write by default, to avoid the memory generation process recursively polluting itself.
- The compact boundary and replacement history still have to be persisted, because resume and later memory jobs may both depend on them to rebuild an explainable session trace.

## 3. Implementation Order

### M1: Phase/Reason Contract

Files:

- `packages/contracts/src/compact/index.ts`
- `packages/contracts/tests/compact.test.ts`
- `docs/design/v2/compact/README.md`

Work:

- Add `CompactPhase` and `CompactReason`.
- Add optional `phase` and `compactReason` to the timeline/boundary schema.
- Keep the reducer compatible.
- Test schema and old payload compatibility.

### M2: Runtime Annotates Phase

Files:

- `packages/core/src/runtime.ts`
- `packages/core/tests/runtime-compact.test.ts`

Work:

- Add `phase`/`compactReason` parameters to `autoCompactIfNeeded`.
- `modelStepCount === 0` is marked `pre_request`.
- `modelStepCount > 0` is marked `mid_turn`.
- Reactive compact is marked `reactive/provider_overflow`.
- Manual compact is marked `standalone_turn/user_requested`.

Acceptance:

- The auto compact event before the first request is `pre_request`.
- The auto compact event before a tool follow-up is `mid_turn`.
- The provider overflow retry event is `reactive`.

### M3: Complete MidTurn Tests

Files:

- `packages/core/tests/runtime-compact.test.ts`
- `packages/core/tests/runtime-tool-loop.test.ts`

Work:

- Construct a model returning a tool call.
- After the tool result enters history it exceeds the threshold.
- Compact before the next model request.
- Assert that the summary context contains the working state after the tool result and does not contain old history.

This step mainly proves that the existing mechanism can already carry the `mid_turn` semantics.

### M4: Memory Read Path (Done)

Files:

- `packages/contracts/src/config/index.ts`
- `packages/core/src/context/types.ts`
- `packages/core/src/context/builder.ts`
- `packages/core/src/context/sections/memory.ts`
- `packages/adapters/src/config/schema.ts`
- Add a memory file reading adapter or injection port

Work:

- Define the memory config.
- The context builder supports a memory section.
- Read the summary from `storage.dir/memories/memory_summary.md`.
- Do not inject when the summary does not exist or is empty.
- Skip entirely when `features.memory = false`.

Tests:

- Do not inject when there is no memory file.
- Inject the retrieval rules when there is a memory summary.
- Truncate when the summary exceeds the token limit.
- Do not read the file when memory is disabled.

Files landed currently:

- `packages/core/src/runtime/methods/context.ts`
- `packages/core/src/context/sections/memory.ts`
- `packages/core/tests/runtime-memory.test.ts`

### M5: History replacement service

Files:

- `packages/core/src/compact/*`
- `packages/core/src/agent/message-history.ts`
- `packages/core/src/agent/session-history-hydrator.ts`
- `packages/core/tests/runtime-compact.test.ts`
- `packages/core/tests/session-history-hydrator.test.ts`

Work:

- Converge summary persistence, the boundary event, timeline completed and in-memory replacement into one installation flow.
- Define the rollback behavior for installation failure.
- Reserve a real implementation for the preserved segment.

This step does not change user behavior, but paves the way for partial compact, session memory compact and replacement history installation.

### M6: Memory write pipeline spec

Write only the spec first, do not implement.

Files:

- `docs/design/v2/memory/README.md`
- `docs/design/v2/memory/write-pipeline.md`

Content:

- transcript/session selection strategy.
- raw memory schema。
- consolidation agent sandbox。
- state DB job claim/lease/retry。
- secret redaction。
- memory citation。
- ad-hoc user memory update。

## 4. What Is Not Done for Now

- Do not connect the provider-side remote compact interface.
- Do not compact midway through a streaming delta.
- Do not stuff all memory files into every provider request.
- Do not let compact automatically write long-term memory.
- Do not add `FORGE_` environment variables.
- Do not merge and launch the memory write path and read path all at once.

## 5. Risks

- If the MidTurn compact replacement context drops the tool call/result pairing, the next provider request will be invalid.
- If the memory summary is too broad it pollutes all tasks; if too narrow it cannot guide retrieval.
- If phase/compactReason is only written to logs and not into the contract, the TUI and the debug app still cannot consume it reliably.
- Implementing the context baseline/diff too early amplifies complexity; it is suggested to wait until phase and the memory read path are stable.
