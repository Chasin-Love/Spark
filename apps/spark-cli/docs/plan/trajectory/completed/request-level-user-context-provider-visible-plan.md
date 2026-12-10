# Request-level UserContext Provider-visible Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Do not move from one phase to the next without user confirmation after tests, code review, and prompt-trajectory e2e. Do not create a commit unless the user explicitly asks after review.

**Goal:** Without refactoring the `MessageHistory` prefix lifecycle, determine the final provider-visible content, order and key request surfaces of the request-level `userContext`.

**Status:** ✅ Complete for the provider-visible active scope. Full request prefix projection / `MessageHistory` structural split remains a future reference, not part of this completed plan.

**Architecture:** Keep the current `ContextBuilder -> MessageHistory` prefix model: the system prompt blocks, skills listing and context meta-user still enter the in-memory `MessageHistory` at initialization, and reset/compact still depend on `countContextPrefixMessages(...)` to keep the prefix. This plan only changes the wording structure, field order, custom/compact/Explore behavior and verification coverage of the request-level userContext finally sent to the model provider. The full request prefix projection split (moving system / skills / userContext out of `MessageHistory` and projecting them before each request) is not in this plan, and is a possible future refactoring direction.

**Tech Stack:** TypeScript, Vitest, `@spark/core`, prompt-trajectory.

---

## Scope

This plan is responsible for:

- Keep the current `MessageHistory` prefix state, and do not split system / skills / userContext out of history.
- Keep Spark's existing provider-visible title `# user_instructions`, and fix the front structure and relative order of the request-level userContext.
- Keep Spark's current `AGENTS.md -> CLAUDE.md` single-file priority, as an explicit product decision.
- Append `project_context` as Spark extra content to the end of the `# user_instructions` block, no longer as an independent provider-visible field.
- Lock the userContext order: the `# user_instructions` block first, `# currentDate` after; when there is no instruction/project context, no empty `# user_instructions` is generated.
- Re-check the final provider body of custom system prompt, compact/reset and the Explore subagent, and make small targeted fixes as needed.
- Each phase verifies the final request body with focused tests + prompt-trajectory e2e.

This plan is not responsible for:

- Moving system / skills / request-level userContext out of `MessageHistory`.
- Deleting `countContextPrefixMessages(...)` or refactoring the request assembly segments.
- Full multi-layer `CLAUDE.md` / `.claude/rules` / include / conditional discovery.
- user-message `content[]` merge、attachment bubble-up、ToolSearch、MCP instructions。
- Exact wording; the goal is to fix the provider-visible structure, order and semantics, while keeping Spark's own section titles.

## Current Baseline

- `ContextBuilder.build()` currently outputs system messages, the skills listing meta-user and the context meta-user.
- The context meta-user currently contains `# currentDate`, `# user_instructions`, `project_context`, and is written into the in-memory `MessageHistory` at initialization.
- The custom `systemPrompt` currently keeps skills/currentDate/userInstructions, but `project_context` is still dropped by the custom path; this plan restores it to be kept by default along with its belonging to `# user_instructions`.
- The `date_change` reminder was already completed by the system-reminder slice; this plan does not redesign the cross-day logic.
- The full prefix projection scheme (request-time insertion, not written into history) was once discussed as a separate scheme; the current active plan does not execute that structural split for now.

## Product Decisions

| ID | Decision | Current plan stance |
| --- | --- | --- |
| PVC-D1 | Internal structure | Keep the status quo: the prefix stays in the in-memory `MessageHistory`. |
| PVC-D2 | provider-visible title | Temporarily keep Spark's existing `# user_instructions` title; do not switch to another section name, and do not dynamically generate `# agentMd` by file name. |
| PVC-D3 | instruction source | Keep the `AGENTS.md -> CLAUDE.md` priority, as an explicit product decision. |
| PVC-D4 | project context | Appended by default to the end of the `# user_instructions` block, as Spark extra content; no independent `# projectContext` is added. |
| PVC-D5 | custom system prompt | The custom body skips the default system/systemContext, but keeps userContext; `project_context` should also be kept because it belongs to `# user_instructions`. |
| PVC-D6 | compact/reset | First keep the existing prefix retention mechanism; only verify the final provider body, and do not refactor to request-time projection. |
| PVC-D7 | Explore subagent | read-only omit semantics: the Explore child request omits the instruction/project userContext block, and keeps `currentDate`. |
| PVC-D8 | full discovery | Postpone: do not implement multi-layer `CLAUDE.md` / `.claude/rules` / local / include / conditional discovery. |

## Phase PVC0: Normalize Plan State

**Phase goal:** Switch the active plan to the provider-visible-only route, and mark the old full projection plan as a future reference.

**User confirmation gate:** After the PVC0 doc update is complete, stop and wait for the user to confirm before entering PVC1.

### Checklist

- [x] The old full prefix projection plan is marked as a future structural split reference, not as the current active plan.
- [x] The stance is changed to "dual path": the current active one is provider-visible formatting, and the full request prefix projection is postponed/reference.
- [x] The worklog merges and updates the same request-level userContext record, without adding a duplicate action block.
- [x] The old UC1 split runtime code was reverted by the user; the current implementation baseline is restored to prefix-in-MessageHistory.

### Verification

```bash
rg -n "UC1 expanded|完整 request prefix assembly" apps/spark-cli/docs/plan/trajectory apps/spark-cli/worklogs/trajectory-align-log.md
```

Expected: the old full projection plan appears only as a reference; the active plan points to `request-level-user-context-provider-visible-plan.md`.

## Phase PVC1: UserContext Content And Order Formatting

**Phase goal:** While keeping the `MessageHistory` prefix lifecycle unchanged, adjust the provider-visible text of the context meta-user.

**User confirmation gate:** After PVC1 completes tests + prompt-trajectory e2e, stop and wait for user review.

### Checklist

- [x] Before writing this phase's RED tests, first confirm with `git status --short` that no old UC1 split runtime code remains.
- [x] `# user_instructions` continues as the provider-visible title.
- [x] The instruction/project content goes into the same `# user_instructions` block.
- [x] `project_context` is appended to the end of the `# user_instructions` block; when there is no instruction but there is project context, `# user_instructions` is still generated.
- [x] When there is no instruction and no project context, no empty `# user_instructions` is generated.
- [x] `# user_instructions` is placed before `# currentDate`.
- [x] The `AGENTS.md -> CLAUDE.md` priority stays unchanged.

### Target Shape

```text
<system-reminder>
As you answer the user's questions, you can use the following context:
# user_instructions
Codebase and project instructions are shown below.

Source: /path/to/AGENTS.md
...

Project context:
...

# currentDate
Today's date is YYYY-MM-DD.

IMPORTANT: this context may or may not be relevant to your tasks. You should not respond to this context unless it is highly relevant to your task.
</system-reminder>
```

### Files

- Modify: `apps/spark-cli/packages/core/src/context/builder.ts`
- Modify: `apps/spark-cli/packages/core/src/context/types.ts`
- Add: `apps/spark-cli/packages/core/src/context/sections/request-user-context.ts`
- Test: `apps/spark-cli/packages/core/tests/context-builder.test.ts`
- Testcase: `apps/spark-cli/tools/prompt-trajectory/testcases/request-user-context/`

### Tests

- [x] ContextBuilder: no instruction/project -> only `# currentDate`.
- [x] ContextBuilder: AGENTS.md + CLAUDE.md -> provider body contains `# user_instructions` with AGENTS.md content and not CLAUDE.md content.
- [x] ContextBuilder: only CLAUDE.md -> provider body contains `# user_instructions` with CLAUDE.md content.
- [x] ContextBuilder: projectContext only -> provider body contains `# user_instructions` and no empty instruction source.
- [x] ContextBuilder: instruction + projectContext -> project context appears at the end of `# user_instructions`, before `# currentDate`.

### Verification

```bash
pnpm --filter @spark/core exec vitest tests/context-builder.test.ts --run
pnpm --filter @spark/core typecheck
pnpm --filter @spark/core build
pnpm --filter @spark/prompt-trajectory run:testcases -- --cases testcases/request-user-context --out-root out/request-user-context-pvc1
```

Expected: final request body has \`# user_instructions\` before \`# currentDate\`; no other instruction section title; no standalone \`# projectContext\` / \`## 项目信息\` outside \`# user_instructions\`.

## Phase PVC2: Custom And Compact Surface Verification

**Phase goal:** Keep the existing prefix lifecycle, and verify that after custom/compact/reset the provider body has no loss, duplication or misordering; only make targeted fixes.

**User confirmation gate:** After PVC2 completes tests + prompt-trajectory e2e, stop and wait for user review.

### Checklist

- [x] The custom `systemPrompt` path keeps the context meta-user.
- [x] In the custom `systemPrompt` path `project_context` is kept along with `# user_instructions`.
- [x] When asking a follow-up after compact/reset, the userContext prefix in the provider body is neither duplicated nor missing.
- [x] If the compact auxiliary request sends a provider request, it includes userContext per the current product decision; if the existing path lacks this capability, record it as a targeted follow-up, and do not expand it into a prefix projection refactor.

### Files

- Modify as needed: `apps/spark-cli/packages/core/src/context/builder.ts`
- Modify as needed: `apps/spark-cli/packages/core/src/runtime/helpers/compact.ts`
- Modify as needed: `apps/spark-cli/packages/core/src/runtime/methods/compact-active.ts`
- Test: `apps/spark-cli/packages/core/tests/runtime-trace.test.ts`
- Testcase: `apps/spark-cli/tools/prompt-trajectory/testcases/request-user-context/`

### Tests

- [x] Runtime trace: custom system prompt + projectContext -> request body contains CLI prefix + custom system + context meta-user with `# user_instructions` and `# currentDate`, no default dynamic system.
- [x] Runtime trace: reset/compact-like history preservation -> context meta-user appears once.
- [x] Prompt-trajectory: custom-system-project case exports expected request body.
- [x] Prompt-trajectory: multi-round/compact case exports no duplicate context meta-user.

### Verification

```bash
pnpm --filter @spark/core exec vitest tests/context-builder.test.ts tests/runtime-trace.test.ts tests/runtime-compact.test.ts --run
pnpm --filter @spark/core typecheck
pnpm --filter @spark/core build
pnpm --filter @spark/prompt-trajectory run:testcases -- --cases testcases/request-user-context --out-root out/request-user-context-pvc2
```

Evidence: `apps/spark-cli/tools/prompt-trajectory/out/request-user-context-pvc2/test20260605-142700`; the derived request bodies of `custom-system-project` and `compact-prefix` are both `# user_instructions -> Project context -> # currentDate`, and the userContext prefix appears only once in each provider request.

## Phase PVC3: Explore Subagent Context Trimming

**Phase goal:** Implement the userContext trimming semantics of the read-only agent: the Explore child request omits the instruction/project userContext block, and keeps `currentDate`.

**User confirmation gate:** After PVC3 completes tests + prompt-trajectory e2e, stop and wait for user review.

### Checklist

- [x] Find the Spark Explore subagent request construction path.
- [x] The Explore child request does not contain `# user_instructions`.
- [x] The Explore child request keeps `# currentDate`.
- [x] The main session request is unaffected.
- [x] The prompt-trajectory can express the subagent child request, and focused runtime tests have been added to cover it.

### Files

- Modify as needed: `apps/spark-cli/packages/core/src/runtime/methods/subagent.ts`
- Modify as needed: `apps/spark-cli/packages/core/src/context/builder.ts`
- Test: `apps/spark-cli/packages/core/tests/runtime-trace.test.ts`
- Test as available: `apps/spark-cli/packages/core/tests/subagent-explore.test.ts`

### Tests

- [x] Explore child request: no `# user_instructions`.
- [x] Explore child request: has `# currentDate`.
- [x] Parent main request: still has both `# user_instructions` and `# currentDate` when instruction/project context exists.

### Verification

```bash
pnpm --filter @spark/core exec vitest tests/subagent-explore.test.ts tests/runtime-trace.test.ts --run
pnpm --filter @spark/core typecheck
pnpm --filter @spark/core build
pnpm --filter @spark/prompt-trajectory run:testcases -- --cases testcases/request-user-context --out-root out/request-user-context-pvc3
```

Evidence: `apps/spark-cli/tools/prompt-trajectory/out/request-user-context-pvc3/test20260605-144412`; `explore-trim/0002-non-incremental-change.openai_request_body.json` is the Explore child request, containing `# currentDate` and not containing `# user_instructions` / `Project context:`; the parent initial/final requests still keep the complete request-level userContext.

## Final Acceptance

- [x] Final provider body keeps Spark `# user_instructions` title with the request-level userContext order/structure defined above.
- [x] Spark `AGENTS.md -> CLAUDE.md` priority remains intact and documented as a deliberate product decision.
- [x] `project_context` is appended inside `# user_instructions`, not a standalone provider field.
- [x] `# user_instructions` precedes `# currentDate`.
- [x] Empty `# user_instructions` is not emitted.
- [x] custom system prompt keeps userContext.
- [x] compact/reset does not duplicate or drop userContext.
- [x] Explore child request omits instruction/project userContext but keeps currentDate, with focused test and prompt-trajectory evidence.
- [x] Full prefix projection / MessageHistory cleanup remains future reference, not current active scope.
