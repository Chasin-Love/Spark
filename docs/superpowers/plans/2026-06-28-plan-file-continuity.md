# Plan Mode Plan File Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rework Spark Plan mode's `ExitPlanMode(plan)` design into a plan-file design: the plan body is written to a plan file, ensuring the complete plan can still be recovered from the plan file after compact / resume / pending approval replay.

**Architecture:** The plan-file contract composed of provider-visible tool schema, tool prompt, runtime injected input, tool output and plan-file reminder is the sole target. The model only sees `ExitPlanMode({ allowedPrompts? })`; the runtime injects `{ plan, planFilePath }` from the current plan file before permission/hook/handler; the post-approval tool output uses the `{ plan, isAgent, filePath, hasTaskTool?, planWasEdited?, awaitingLeaderApproval?, requestId? }` shape. The plan file itself is the source of truth for the plan body; session events only record plan file path/status to support compact, resume and snapshot.

**Tech Stack:** TypeScript, Zod, Vitest, `@spark/contracts`, Spark core runtime/tool executor, session events/reducer, provider-visible prompt trajectory, desktop continuous and web-remote replayable session projection.

## Global Constraints

- The behavior contract takes the "Target Contract" below and the `docs/plan-mode-plan-file.md` written in Task 0 as the sole source of truth.
- The target scope only includes the Plan mode plan-file design: `EnterPlanMode` / `ExitPlanMode` schema, prompt, plan file path, permission approval, tool result, compact/resume continuity, UI snapshot/replay. Do not casually change Read/PDF, Agent.model, TodoWrite.activeForm, Bash dynamic fragments, server compact, team/agent swarm, ultraplan, auto-mode gate or other deferred items.
- Do not keep a new provider-visible legacy `plan` parameter compatibility path. The new provider-visible `ExitPlanMode.inputSchema` may only contain `allowedPrompts?`, not `plan`, `planFilePath`, `filePath`.
- The Runtime may have an internal injected input schema: `allowedPrompts?` + `plan?` + `planFilePath?`. This schema is only used for normalize / permission / hooks / handler, and must not leak into `registry.toContracts()`.
- Output schema fields are fixed: `plan`, `isAgent`, `filePath`, `hasTaskTool?`, `planWasEdited?`, `awaitingLeaderApproval?`, `requestId?`. Do not add a `planFilePath` output field.
- The plan file path uses the `.claude/plans/plan-session-id.md` naming pattern under the workspace root. The actual implementation uses `plan-<sanitized session id>.md` and a numeric suffix for uniqueness; this is the repo's existing plan artifact location. Do not change it to `.spark/plans`, artifact store, session sqlite, docs/superpowers/plans or a temp directory.
- Plan file writes only allow the current reserved plan file. Plan mode still forbids ordinary non-read-only modifications; only `Write` / `Edit` on the exact current plan file path are let through. Do not allow Bash redirect, ApplyPatch, arbitrary workspace writes or arbitrary `.claude` writes.
- `EnterPlanMode` only reserves the plan file path, not pre-creating the file. This lets the model create the file with `Write` without tripping the Write stale guard for an existing file not yet Read.
- `ExitPlanMode` cannot read the plan file only in the handler, because permission, hooks and the pending approval UI all happen before the handler. Runtime input enrichment must complete before the PreToolUse hook, letting PreToolUse, PermissionRequest, broker, pending snapshot and PostToolUse all see the injected input.
- If the current plan file does not exist or its content is empty, `ExitPlanMode` returns a recoverable tool error and stays in plan mode; do not fall back on toolcall parameters, summary, read-state or the artifact store.
- Compact / resume must restore the plan file path and full content through the explicit `plan_file_reference` producer. Do not reuse the generic read-state reminder, and do not remove read-state's skip guard for `docs/superpowers/plans/`.
- The Desktop `desktop-continuous` and mobile `web-remote-replayable` boundaries stay unchanged: relay/main only pass through, not saving plan business state; the session snapshot/replay payload must carry the injected input needed by pending approval.
- Remote workspace file operations use `workspacePath` / the runtime working directory; identity isolation continues with the session/workspace owner using `workspaceIdentity?.trim() || workspacePath`; do not treat `workspaceIdentity` as a file path.
- Read the root `DESIGN.md` before modifying `packages/ui`. The UI only does field parsing and existing block display, no big new UI experience.
- New logging follows the existing logger rules: high-frequency provider/tool payload details only go to debug/model-io, never production info.
- Each implementation task writes a failing test first, then implements, then runs focused tests. Finally `pnpm typecheck` and `pnpm lint` must run.
- At the end of each task commit one small commit per Conventional Commits; do not push.

---

## Explicit Skip List

- Do not implement team lead / teammate mailbox / agent swarm approval: `awaitingLeaderApproval` and `requestId` stay only in the output schema, not set in the ordinary Spark main-agent flow.
- Do not implement the agent identity branch: ordinary Spark `ExitPlanMode` outputs `isAgent: false`.
- Do not implement the `Ctrl+G` plan editor UI; only implement that when the file exists the user can modify it via an external editor, with the runtime treating disk content as authoritative.
- Do not implement plan file content summaries, truncated approved snapshots or artifact fallback. The tool result passed to the model is still controlled by the existing result budget, but the plan file itself is not written truncated.
- Do not change the `ExitPlanMode` approval boundary: still follow the user confirmation, refusal-stops-turn, refusal-feedback-continues-revision semantics of `docs/plan-mode-approval-boundary.md`.
- Do not add `.gitignore` rules hiding `.claude/plans`. This repo already tracks `.claude/plans/*.md`; whether to version plan artifacts is an existing repo fact, not changed by this plan.
- Do not update the conversation E2E case catalog unless the implementation actually changes conversation/session E2E behavior. If only existing session snapshot/projection unit tests change, do not expand into a new conversation E2E matrix.

## Target Contract

These contracts are written into the spec in Task 0; later implementation must not deviate:

- The `ExitPlanMode` provider input schema is `strictObject({ allowedPrompts }).passthrough()`, without a provider-visible `plan`.
- The internal schema extends this with `{ plan?: string, planFilePath?: string }`, injected from disk by the runtime before permission / hooks.
- The output schema is `{ plan, isAgent, filePath, hasTaskTool?, planWasEdited?, awaitingLeaderApproval?, requestId? }`.
- The non-agent ordinary flow's tool result copy includes:
  - `User has approved your plan. You can now start coding. Start with updating your todo list if applicable`
  - `Your plan has been saved to: ${filePath}`
  - `You can refer back to it if needed during implementation.`
  - `## ${planWasEdited ? "Approved Plan (edited by user)" : "Approved Plan"}:`
- The `plan_file_reference` system reminder copy is:
  - `A plan file exists from plan mode at: ${planFilePath}`
  - blank line
  - `Plan contents:`
  - blank line
  - `${planContent}`
  - blank line
  - `If this plan is relevant to the current work and not already complete, continue working on it.`
- `plan_mode_exit` appends when a plan exists: ` The plan file is located at ${planFilePath} if you need to reference it.`
- This repo already has `.claude/plans/*.md` as the local location of plan-file artifacts.

## File Map

- Create: `docs/plan-mode-plan-file.md`
  - Semantic spec: plan file path, provider schema, runtime injected input, approval, compact/resume, UI/replayable boundaries.
- Modify: `apps/spark-cli/docs/design/v2/tool/16-plan-mode.md`
  - Delete the old "plan body passed directly via `ExitPlanMode.plan`, no plan file introduced" contract, replaced by the plan-file contract.
- Modify: `docs/plan-mode-approval-boundary.md`
  - Keep the approval boundary, adding that the approval content source changes from `input.plan` to injected plan file content.
- Modify: `apps/spark-cli/packages/contracts/src/tools/plan-mode.ts`
  - Split the provider input schema from the internal injected input schema; output gains plan-file fields.
- Modify: `apps/spark-cli/packages/contracts/src/events/session.events.ts`
- Modify: `apps/spark-cli/packages/contracts/src/events/event-reducer.ts`
- Modify: `packages/shared/src/zcode-protocol/index.ts`
  - Add plan file state / snapshot fields, keeping pending permission input.
- Modify: `apps/spark-cli/packages/core/src/tool/types.ts`
- Modify: `apps/spark-cli/packages/core/src/tool/executor/types.ts`
- Modify: `apps/spark-cli/packages/core/src/tool/executor/call-runner.ts`
- Modify: `apps/spark-cli/packages/core/src/tool/executor/validation.ts`
- Modify: `apps/spark-cli/packages/core/src/tool/executor/permission-flow.ts`
  - Add provider input validation, pre-hook input preparation, execution input validation, and let the permission request use the injected input.
- Modify: `apps/spark-cli/packages/core/src/permission/service.ts`
  - Add the exact current plan file write exception.
- Modify: `apps/spark-cli/packages/core/src/tool/handlers/write.ts`
- Modify: `apps/spark-cli/packages/core/src/tool/handlers/edit.ts`
  - Let Write/Edit through only in plan mode and on the exact current plan file path.
- Create: `apps/spark-cli/packages/core/src/runtime/helpers/plan-file.ts`
  - Plan file path generation, slug generation, cross POSIX/Windows path join, disk read, system reminder formatter.
- Modify: `apps/spark-cli/packages/core/src/runtime/internal.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/agent-runtime.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/session-mode-port.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/helpers/runtime-reminders.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/turn-loop.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/resume.ts`
  - Maintain current / approved plan file path, inject plan mode / exit reminders.
- Modify: `apps/spark-cli/packages/core/src/runtime/helpers/compact-post-reminders.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/compact-active.ts`
  - Explicit plan file reference after compact.
- Modify: `apps/spark-cli/packages/core/src/tool/handlers/plan-mode.ts`
- Modify: `apps/spark-cli/packages/core/src/tool/handlers/plan-mode-prompts.ts`
  - `ExitPlanMode` reads injected input, outputs `filePath`.
- Modify: `apps/spark-cli/packages/bootstrap/src/zcode-protocol/session-mapper.ts`
- Modify: `apps/spark-cli/packages/bootstrap/src/zcode-protocol/interaction-broker.ts`
- Modify: `packages/services/src/spark-agent/zcodeTaskServiceAdapter.ts`
- Modify: `packages/ui/src/lib/zcodeSessionProjection.ts`
- Modify: `packages/ui/src/lib/toolDisplay.ts`
- Modify: `packages/ui/src/ToolCallBlocks/ToolCallBody.tsx`
  - snapshot/replay/UI use `filePath`, pending approval schema keeps injected input.
- Test: `apps/spark-cli/packages/core/tests/tool-contracts.test.ts`
- Test: `apps/spark-cli/packages/core/tests/plan-mode-tool.test.ts`
- Test: `apps/spark-cli/packages/core/tests/permission-service.test.ts`
- Test: `apps/spark-cli/packages/core/tests/runtime-compact.test.ts`
- Test: `apps/spark-cli/packages/core/tests/runtime-persistence.test.ts`
- Test: `packages/ui/test/toolDisplay.test.ts`
- Test: `packages/ui/test/zcodeSessionProjection.test.ts`
- Test: `packages/services/test/zcodeAgentService.test.ts`
- Test: `packages/services/test/zcodeSessionService.test.ts`
- Test: prompt trajectory fixture under `apps/spark-cli/tools/prompt-trajectory/testcases/`

---

### Task 0: Write the Plan File Contract Spec

**Files:**
- Create: `docs/plan-mode-plan-file.md`

**Interfaces:**
- Produces: the `## Tool Contract` in `docs/plan-mode-plan-file.md`; later tasks may only reference the contract here.

- [ ] **Step 1: Write the spec document**

Create `docs/plan-mode-plan-file.md` with this content:

```markdown
# Plan Mode Plan File

## Target

Spark Plan mode keeps the plan body in a reserved plan file; `ExitPlanMode` reads the plan from disk instead of taking it as a tool parameter.

## Tool Contract

- Provider-visible `ExitPlanMode` input has only `allowedPrompts?`.
- Internal runtime input may include `plan?` and `planFilePath?`, injected from disk before permission and hooks.
- Output schema includes `plan`, `isAgent`, `filePath`, `hasTaskTool?`, `planWasEdited?`, `awaitingLeaderApproval?`, and `requestId?`.
- Normal main-agent approval output uses `isAgent: false`, `filePath`, and the plan content read from the plan file.
- `plan_file_reference` re-injects the plan file path and complete plan contents after compact/resume.
- `plan_mode_exit` tells the model that edits/tools are allowed and includes the plan file path when a plan exists.

## Spark Contract

- `EnterPlanMode` reserves a unique plan file path under the workspace root, using the `.claude/plans/plan-session-id.md` naming pattern.
- `EnterPlanMode` does not create the file.
- Plan mode allows only read-only tools plus `Write` or `Edit` targeting the exact reserved plan file path.
- `ExitPlanMode` provider input does not contain plan text.
- Before PreToolUse hooks, runtime reads the reserved plan file and injects `{ plan, planFilePath }`.
- User approval sees the injected plan content and plan file path.
- Approval exits plan mode and returns `{ plan, isAgent: false, filePath }`.
- Rejection without feedback stops the current turn and keeps plan mode.
- Rejection with `reasonSource: "plan_approval_feedback"` keeps plan mode and lets the model revise the same plan file.
- Compact and resume re-inject `plan_file_reference` from the plan file. If a referenced plan file is missing or empty, the operation fails explicitly instead of silently dropping the plan.
- Desktop continuous and web remote replayable both consume session events/snapshots; relay and main process do not own plan state.

## Out Of Scope

- Team lead / teammate mailbox approval.
- Agent swarm `isAgent: true` behavior.
- Ctrl+G or web UI plan editor.
- Plan summary fallback.
- Other postponed surfaces unrelated to plan files.
```

- [ ] **Step 2: Commit Task 0**

Run:

```bash
git add docs/plan-mode-plan-file.md
git commit -m "docs: record plan file contract"
```

Expected: commit succeeds.

---

### Task 1: Update the Existing Plan Mode Semantics Doc

**Files:**
- Modify: `apps/spark-cli/docs/design/v2/tool/16-plan-mode.md`
- Modify: `docs/plan-mode-approval-boundary.md`

**Interfaces:**
- Consumes: `docs/plan-mode-plan-file.md`.
- Produces: docs no longer claim `ExitPlanMode.plan` is current contract.

- [ ] **Step 1: Update `16-plan-mode.md`**

Replace the old first-version scope with:

```markdown
Spark's current version uses plan-file semantics: the plan body is written to `.claude/plans/plan-session-id.md` under the workspace root, `ExitPlanMode`'s provider-visible input only contains `allowedPrompts?`, and the runtime injects `plan` and `planFilePath` from the plan file before permission / hook / handler.
```

In the `ExitPlanMode` section, make the input/output bullets:

```markdown
- Provider-visible input:
  - `allowedPrompts?: { tool: "Bash"; prompt: string }[]`
- Runtime injected input:
  - `plan?: string`: read from the current plan file, for permission, hooks, approval UI and handler.
  - `planFilePath?: string`: absolute path of the current plan file.
- Output:
  - `plan: string | null`
  - `isAgent: false`
  - `filePath?: string`
  - `hasTaskTool?: boolean`
  - `planWasEdited?: boolean`
  - `awaitingLeaderApproval?: boolean`
  - `requestId?: string`
```

Remove all statements that say:

```text
The tool must receive the complete plan via the plan parameter
The model must not assume a plan file exists
ExitPlanMode's plan stays in tool input / result payload
Entering plan mode from yolo allows directly
```

Keep the current approval boundary from `docs/plan-mode-approval-boundary.md`: `ExitPlanMode` still asks user approval in plan mode.

- [ ] **Step 2: Update `docs/plan-mode-approval-boundary.md`**

Add this paragraph under `## Semantics`:

```markdown
The approval content source is the runtime injected `ExitPlanMode` input: the runtime reads the current plan file before entering the permission broker, injecting `{ plan, planFilePath }` into the tool input. UI, hooks, pending snapshot and tool result all consume this injected input, not the provider-visible toolcall parameters.
```

- [ ] **Step 3: Verify docs no longer contain stale contract**

Run:

```bash
rg -n 'DOES take the plan content|required plan parameter|计划正文通过 `ExitPlanMode.plan` 直接传入|不做 `ExitPlanMode` V2|保留 Spark 当前 `ExitPlanMode\\(plan\\)`|工具必须通过 `plan` 参数' apps/spark-cli/docs docs
```

Expected: no hits except historical completed-plan files under `apps/spark-cli/docs/plan/trajectory/completed/` if those files are explicitly describing old completed work. Do not edit completed historical plans.

- [ ] **Step 4: Commit Task 1**

Run:

```bash
git add apps/spark-cli/docs/design/v2/tool/16-plan-mode.md docs/plan-mode-approval-boundary.md
git commit -m "docs: align plan mode docs with plan files"
```

Expected: commit succeeds.

---

### Task 2: Split the Provider Schema from the Runtime Injected Schema

**Files:**
- Modify: `apps/spark-cli/packages/contracts/src/tools/plan-mode.ts`
- Modify: `apps/spark-cli/packages/core/src/tool/types.ts`
- Modify: `apps/spark-cli/packages/core/src/tool/executor/validation.ts`
- Modify: `apps/spark-cli/packages/core/src/tool/executor/call-runner.ts`
- Modify: `apps/spark-cli/packages/core/src/tool/executor/types.ts`
- Test: `apps/spark-cli/packages/core/tests/tool-contracts.test.ts`
- Test: `apps/spark-cli/packages/core/tests/plan-mode-tool.test.ts`

**Interfaces:**
- Produces: `ExitPlanModeInputSchema` for provider input: `{ allowedPrompts? }`.
- Produces: `ExitPlanModeInjectedInputSchema` for runtime input: `{ allowedPrompts?, plan?, planFilePath? }`.
- Produces: `ToolEntry.executionInputSchema?: JsonSchema`.
- Produces: `ToolEntry.prepareInput?: (input, context) => Promise<unknown>`.

- [ ] **Step 1: Write failing contract test**

In `apps/spark-cli/packages/core/tests/tool-contracts.test.ts`, replace the current ExitPlanMode contract test with:

```ts
it("matches the ExitPlanMode plan-file provider contract", () => {
  const registry = createToolRegistry();
  registerBuiltInTools(registry);
  const contract = registry.toContracts().find((item) => item.name === "ExitPlanMode");

  expect(contract?.description).toContain("finished writing your plan to the plan file");
  expect(contract?.description).toContain("does NOT take the plan content as a parameter");
  expect(contract?.description).toContain("read the plan from the file you wrote");
  expect(contract?.description).not.toContain("required plan parameter");
  expect(contract?.inputSchema).toHaveProperty("properties.allowedPrompts");
  expect(contract?.inputSchema).not.toHaveProperty("properties.plan");
  expect(contract?.inputSchema).not.toHaveProperty("properties.planFilePath");
});
```

Run:

```bash
pnpm --filter @spark/core exec vitest run tests/tool-contracts.test.ts -t "ExitPlanMode plan-file provider contract"
```

Expected: FAIL because current schema exposes `plan`.

- [ ] **Step 2: Write failing injected schema test**

In `apps/spark-cli/packages/core/tests/plan-mode-tool.test.ts`, add:

```ts
it("keeps injected ExitPlanMode plan fields out of provider schema", () => {
  expect(exitPlanModeToolEntry.inputSchema).toHaveProperty("properties.allowedPrompts");
  expect(exitPlanModeToolEntry.inputSchema).not.toHaveProperty("properties.plan");
  expect(exitPlanModeToolEntry.inputSchema).not.toHaveProperty("properties.planFilePath");
  expect(exitPlanModeToolEntry.executionInputSchema).toHaveProperty("properties.plan");
  expect(exitPlanModeToolEntry.executionInputSchema).toHaveProperty("properties.planFilePath");
});
```

Run:

```bash
pnpm --filter @spark/core exec vitest run tests/plan-mode-tool.test.ts -t "injected ExitPlanMode plan fields"
```

Expected: FAIL because `executionInputSchema` does not exist.

- [ ] **Step 3: Implement contract schemas**

In `apps/spark-cli/packages/contracts/src/tools/plan-mode.ts`, replace the current `ExitPlanModeInputSchema` with:

```ts
export const ExitPlanModeInputSchema = z
  .object({
    allowedPrompts: z
      .array(ExitPlanModeAllowedPromptSchema)
      .optional()
      .describe(
        "Prompt-based permissions needed to implement the plan. These describe categories of actions rather than specific commands.",
      ),
  })
  .strict()
  .catchall(z.unknown());
export type ExitPlanModeInput = z.infer<typeof ExitPlanModeInputSchema>;
export const ExitPlanModeInputJsonSchema = toToolJsonSchema(ExitPlanModeInputSchema);

export const ExitPlanModeInjectedInputSchema = ExitPlanModeInputSchema.extend({
  plan: z.string().optional().describe("The plan content (injected by the runtime from the plan file)"),
  planFilePath: z.string().optional().describe("The plan file path (injected by the runtime)"),
});
export type ExitPlanModeInjectedInput = z.infer<typeof ExitPlanModeInjectedInputSchema>;
export const ExitPlanModeInjectedInputJsonSchema = toToolJsonSchema(
  ExitPlanModeInjectedInputSchema,
);
```

Update output schema to the plan-file shape:

```ts
export const ExitPlanModeOutputSchema = z
  .object({
    plan: z.string().nullable().describe("The plan that was presented to the user"),
    isAgent: z.boolean(),
    filePath: z.string().optional().describe("The file path where the plan was saved"),
    hasTaskTool: z.boolean().optional().describe("Whether the Agent tool is available in the current context"),
    planWasEdited: z
      .boolean()
      .optional()
      .describe("True when the user edited the plan; determines whether the plan is echoed back in tool_result"),
    awaitingLeaderApproval: z
      .boolean()
      .optional()
      .describe("When true, the teammate has sent a plan approval request to the team leader"),
    requestId: z.string().optional().describe("Unique identifier for the plan approval request"),
  })
  .strict();
```

Do not export `PLAN_MODE_MAX_PLAN_CHARS`; it no longer applies to provider input.

- [ ] **Step 4: Add execution input schema plumbing**

In `apps/spark-cli/packages/core/src/tool/types.ts`, add:

```ts
export interface ToolInputPreparationContext {
  abortSignal: AbortSignal;
  fileSystemPort?: FileSystemPort;
  getCurrentPlanFilePath?: () => string | undefined;
  logger?: Logger;
  sessionId: SessionId;
  toolCallId: string;
  traceContext: TraceContext;
  workingDirectory: string;
  workspaceRoot: string;
}
```

Add to `ToolEntry`:

```ts
executionInputSchema?: JsonSchema;
prepareInput?: (
  input: unknown,
  context: ToolInputPreparationContext,
) => Promise<unknown>;
```

Add matching fields to `ToolExecutorOptions` / `ToolExecutorDeps` in `executor/types.ts`:

```ts
getCurrentPlanFilePath?: () => string | undefined;
```

- [ ] **Step 5: Split validation phases**

In `apps/spark-cli/packages/core/src/tool/executor/validation.ts`, change `validateInput` to:

```ts
export function validateInput(
  input: unknown,
  entry: ToolEntry,
  phase: "provider" | "execution" = "execution",
): Error | undefined {
  const schema = phase === "provider" ? entry.inputSchema : entry.executionInputSchema ?? entry.inputSchema;
  const validation = validateJsonSchemaValue(input, schema);
  if (validation.valid) return undefined;

  return createCoreError(
    CoreErrorType.ToolExecutionFailed,
    `Tool input failed ${phase} schema validation`,
    {
      context: {
        errors: validation.errors.slice(0, 20),
        toolName: entry.metadata.name,
      },
      recoverable: true,
    },
  );
}
```

- [ ] **Step 6: Call `prepareInput` before hooks and permission**

In `call-runner.ts`, use this order:

```ts
let executionInput = normalizeToolExecutionInput({ entry, input: toolCall.input, logger: deps.logger, source: "initial" });
const providerInputValidation = validateInput(executionInput, entry, "provider");
if (providerInputValidation) return createErrorResult(toolCall, providerInputValidation);

if (entry.prepareInput) {
  executionInput = await entry.prepareInput(executionInput, {
    abortSignal: options?.signal ?? new AbortController().signal,
    fileSystemPort: deps.fileSystemPort,
    getCurrentPlanFilePath: deps.getCurrentPlanFilePath,
    logger: deps.logger,
    sessionId: deps.sessionId,
    toolCallId: toolCall.id,
    traceContext,
    workingDirectory: deps.getWorkingDirectory(),
    workspaceRoot: deps.getWorkspaceRoot(),
  });
  executionInput = normalizeToolExecutionInput({ entry, input: executionInput, logger: deps.logger, source: "initial" });
}

const executionInputValidation = validateInput(executionInput, entry, "execution");
if (executionInputValidation) return createErrorResult(toolCall, executionInputValidation);
```

When PreToolUse or permission modify input, normalize and validate with phase `"execution"`.

- [ ] **Step 7: Wire ExitPlanMode entry**

In `plan-mode.ts`, set:

```ts
inputSchema: ExitPlanModeInputJsonSchema,
executionInputSchema: ExitPlanModeInjectedInputJsonSchema,
runtimeInputSchema: ExitPlanModeInjectedInputSchema,
```

Do not implement `prepareInput` yet; Task 3 adds it.

- [ ] **Step 8: Run focused tests**

Run:

```bash
pnpm --filter @spark/core exec vitest run tests/tool-contracts.test.ts tests/plan-mode-tool.test.ts
```

Expected: only tests that require actual plan file enrichment may still fail; schema tests pass.

- [ ] **Step 9: Commit Task 2**

Run:

```bash
git add apps/spark-cli/packages/contracts/src/tools/plan-mode.ts apps/spark-cli/packages/core/src/tool/types.ts apps/spark-cli/packages/core/src/tool/executor/types.ts apps/spark-cli/packages/core/src/tool/executor/validation.ts apps/spark-cli/packages/core/src/tool/executor/call-runner.ts apps/spark-cli/packages/core/src/tool/handlers/plan-mode.ts apps/spark-cli/packages/core/tests/tool-contracts.test.ts apps/spark-cli/packages/core/tests/plan-mode-tool.test.ts
git commit -m "feat: split plan mode provider and injected schemas"
```

Expected: commit succeeds.

---

### Task 3: Implement Plan File Path Lifecycle and the Plan Mode Write Exception

**Files:**
- Create: `apps/spark-cli/packages/core/src/runtime/helpers/plan-file.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/internal.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/agent-runtime.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/session-mode-port.ts`
- Modify: `apps/spark-cli/packages/core/src/tool/executor/types.ts`
- Modify: `apps/spark-cli/packages/core/src/tool/executor/impl.ts`
- Modify: `apps/spark-cli/packages/core/src/tool/executor/call-runner.ts`
- Modify: `apps/spark-cli/packages/core/src/permission/service.ts`
- Modify: `apps/spark-cli/packages/core/src/tool/handlers/write.ts`
- Modify: `apps/spark-cli/packages/core/src/tool/handlers/edit.ts`
- Test: `apps/spark-cli/packages/core/tests/plan-mode-tool.test.ts`
- Test: `apps/spark-cli/packages/core/tests/permission-service.test.ts`

**Interfaces:**
- Produces: `runtime.currentPlanFilePath?: string`.
- Produces: `runtime.approvedPlanFilePath?: string`.
- Produces: `buildPlanFilePath({ workspaceRoot, sessionId, now, exists })`.
- Produces: `PermissionToolCapability.allowInPlanMode?: boolean`.

- [ ] **Step 1: Write failing plan file path tests**

In `plan-mode-tool.test.ts`, add:

```ts
it("reserves a .claude/plans markdown file when entering plan mode", async () => {
  const result = await enterPlanModeHandler({}, createPlanModeToolContextWithFileSystem({
    mode: "build",
    workspaceRoot: "/workspace/project",
  }));

  expect(result.mode).toBe("plan");
  expect(testRuntime.currentPlanFilePath).toMatch(/^\/workspace\/project\/\.claude\/plans\/[a-z0-9-]+\.md$/u);
});

it("does not create the plan file when entering plan mode", async () => {
  await enterPlanModeHandler({}, createPlanModeToolContextWithFileSystem({
    mode: "build",
    workspaceRoot: "/workspace/project",
  }));

  expect(fakeFileSystem.writeTextFile).not.toHaveBeenCalled();
});
```

Run:

```bash
pnpm --filter @spark/core exec vitest run tests/plan-mode-tool.test.ts -t "plan file"
```

Expected: FAIL because no plan path is reserved.

- [ ] **Step 2: Implement plan file helper**

Create `apps/spark-cli/packages/core/src/runtime/helpers/plan-file.ts`:

```ts
import path from "node:path";
import type { FileSystemPort, SessionId } from "@spark/contracts";

export interface PlanFilePathInput {
  fileSystemPort: FileSystemPort;
  sessionId: SessionId;
  workspaceRoot: string;
}

export function workspacePathApi(workspaceRoot: string): typeof path.posix | typeof path.win32 {
  return /^[A-Za-z]:[\\/]/u.test(workspaceRoot) || workspaceRoot.includes("\\")
    ? path.win32
    : path.posix;
}

export function buildPlanFileCandidate(workspaceRoot: string, slug: string): string {
  const pathApi = workspacePathApi(workspaceRoot);
  return pathApi.join(workspaceRoot, ".claude", "plans", `${slug}.md`);
}

export function slugFromSessionId(sessionId: SessionId): string {
  return `plan-${String(sessionId).replace(/[^a-zA-Z0-9]+/gu, "-").replace(/^-+|-+$/gu, "").toLowerCase()}`;
}

export async function reservePlanFilePath(input: PlanFilePathInput): Promise<string> {
  const baseSlug = slugFromSessionId(input.sessionId);
  for (let index = 0; index < 100; index += 1) {
    const slug = index === 0 ? baseSlug : `${baseSlug}-${index + 1}`;
    const candidate = buildPlanFileCandidate(input.workspaceRoot, slug);
    const stat = await input.fileSystemPort.stat({ path: candidate }).catch((error) => {
      if (error && typeof error === "object" && "code" in error && error.code === "not_found") {
        return undefined;
      }
      throw error;
    });
    if (!stat || stat.kind === "missing") return candidate;
  }
  throw new Error("Unable to reserve a unique plan file path after 100 attempts");
}
```

Use deterministic `plan-<sessionId>.md` instead of whimsical random names. The invariant is the `.claude/plans/*.md` location; random word naming is cosmetic and not provider-visible.

- [ ] **Step 3: Add runtime state**

In `AgentRuntimeInternal` add:

```ts
currentPlanFilePath?: string;
approvedPlanFilePath?: string;
```

Initialize both as `undefined` in `agent-runtime.ts`.

Pass to `createToolExecutor`:

```ts
getCurrentPlanFilePath: () => runtime.currentPlanFilePath,
```

- [ ] **Step 4: Reserve path on enter**

In `session-mode-port.ts`, before switching mode to `plan`, require `runtime.fileSystemPort` and call `reservePlanFilePath`. Store:

```ts
runtime.currentPlanFilePath = reservedPath;
runtime.approvedPlanFilePath = undefined;
```

If already in plan mode and `currentPlanFilePath` exists, keep the same path.

- [ ] **Step 5: Write failing permission test for plan file write**

In `permission-service.test.ts`, add:

```ts
it("allows Write to the exact current plan file while in plan mode", () => {
  const service = new PermissionService();
  const decision = service.checkPermission(
    {
      input: { file_path: "/workspace/.claude/plans/plan-session.md", content: "# Plan" },
      mode: "plan",
      riskLevel: "medium",
      toolName: "Write",
    },
    {
      allowInPlanMode: true,
      destructive: false,
      needsApproval: false,
      readOnly: false,
      riskLevel: "medium",
      sideEffectScope: "workspace",
    },
  );

  expect(decision).toMatchObject({
    allowed: true,
    decision: "allow",
    ruleId: "mode.plan.planFileWrite",
  });
});

it("still denies non-plan-file writes while in plan mode", () => {
  const service = new PermissionService();
  const decision = service.checkPermission(
    {
      input: { file_path: "/workspace/src/app.ts", content: "x" },
      mode: "plan",
      riskLevel: "medium",
      toolName: "Write",
    },
    {
      destructive: false,
      needsApproval: true,
      readOnly: false,
      riskLevel: "medium",
      sideEffectScope: "workspace",
    },
  );

  expect(decision).toMatchObject({
    allowed: false,
    decision: "deny",
    ruleId: "mode.plan.nonReadOnly",
  });
});
```

Run:

```bash
pnpm --filter @spark/core exec vitest run tests/permission-service.test.ts -t "plan file"
```

Expected: FAIL because `allowInPlanMode` does not exist.

- [ ] **Step 6: Add permission capability field**

In `PermissionToolCapability` add:

```ts
allowInPlanMode?: boolean;
```

In `checkPlanMode`, before read-only allow:

```ts
if (capability.allowInPlanMode === true) {
  return this.allow(
    context,
    capability,
    "mode.plan.planFileWrite",
    "Plan mode allows writing the current plan file",
  );
}
```

- [ ] **Step 7: Add mode and current plan file to permission capability context**

In `ToolRuntimePermissionCapabilityContext`, add:

```ts
currentPlanFilePath?: string;
mode?: CollaborationMode;
```

In `resolveRuntimePermissionCapability`, pass:

```ts
currentPlanFilePath: deps.getCurrentPlanFilePath?.(),
mode: deps.getMode(),
```

- [ ] **Step 8: Mark Write/Edit exact plan path as allowed**

In `write.ts` and `edit.ts`, add `resolvePermissionCapability` to the tool entries:

```ts
resolvePermissionCapability: (input, context) => {
  const currentPlanFilePath = context?.currentPlanFilePath;
  if (context?.mode !== "plan" || !currentPlanFilePath) return undefined;
  const parsed = WriteInputSchema.safeParse(input);
  if (!parsed.success) return undefined;
  const filePath = resolveWorkspacePath({
    inputPath: parsed.data.file_path,
    operation: "write",
    workingDirectory: context.workingDirectory ?? ".",
    workspaceRoot: context.workspaceRoot ?? ".",
  });
  if (filePath !== currentPlanFilePath) return undefined;
  return {
    allowInPlanMode: true,
    needsApproval: false,
    permission: { needsApproval: false },
    riskLevel: "medium",
    sideEffectScope: "workspace",
  };
},
```

Use `EditInputSchema` in `edit.ts`. Do not add this to `ApplyPatch` or `Bash`.

- [ ] **Step 9: Run focused tests**

Run:

```bash
pnpm --filter @spark/core exec vitest run tests/plan-mode-tool.test.ts tests/permission-service.test.ts
```

Expected: PASS.

- [ ] **Step 10: Commit Task 3**

Run:

```bash
git add apps/spark-cli/packages/core/src/runtime/helpers/plan-file.ts apps/spark-cli/packages/core/src/runtime/internal.ts apps/spark-cli/packages/core/src/runtime/agent-runtime.ts apps/spark-cli/packages/core/src/runtime/session-mode-port.ts apps/spark-cli/packages/core/src/tool/executor/types.ts apps/spark-cli/packages/core/src/tool/executor/impl.ts apps/spark-cli/packages/core/src/tool/executor/call-runner.ts apps/spark-cli/packages/core/src/permission/service.ts apps/spark-cli/packages/core/src/tool/handlers/write.ts apps/spark-cli/packages/core/src/tool/handlers/edit.ts apps/spark-cli/packages/core/tests/plan-mode-tool.test.ts apps/spark-cli/packages/core/tests/permission-service.test.ts
git commit -m "feat: reserve plan files in plan mode"
```

Expected: commit succeeds.

---

### Task 4: Inject ExitPlanMode Input from the Plan File and Output the Plan-File Tool Result

**Files:**
- Modify: `apps/spark-cli/packages/core/src/tool/handlers/plan-mode.ts`
- Modify: `apps/spark-cli/packages/core/src/tool/handlers/plan-mode-prompts.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/session-mode-port.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/helpers/runtime-reminders.ts`
- Test: `apps/spark-cli/packages/core/tests/plan-mode-tool.test.ts`
- Test: `apps/spark-cli/packages/core/tests/tool-contracts.test.ts`

**Interfaces:**
- Produces: `prepareExitPlanModeInput(input, context)`.
- Produces: model result content for the normal main-agent flow.

- [ ] **Step 1: Write failing test for input enrichment before approval**

In `plan-mode-tool.test.ts`, add:

```ts
it("injects plan and planFilePath from disk before requesting approval", async () => {
  const permissionRequests: unknown[] = [];
  const executor = createPlanModeExecutor({
    fileSystemFiles: {
      "/workspace/.claude/plans/plan-session.md": "# Build plan\n\n1. Add tests.",
    },
    getCurrentPlanFilePath: () => "/workspace/.claude/plans/plan-session.md",
    mode: "plan",
    permissionBroker: {
      requestPermission: async (request) => {
        permissionRequests.push(request.input);
        return { decision: "allow", reason: "approved" };
      },
    },
  });

  const result = await executor.execute({
    id: "toolu_exit",
    name: "ExitPlanMode",
    input: { allowedPrompts: [{ tool: "Bash", prompt: "run tests" }] },
  });

  expect(permissionRequests[0]).toMatchObject({
    allowedPrompts: [{ tool: "Bash", prompt: "run tests" }],
    plan: "# Build plan\n\n1. Add tests.",
    planFilePath: "/workspace/.claude/plans/plan-session.md",
  });
  expect(result.output).toMatchObject({
    filePath: "/workspace/.claude/plans/plan-session.md",
    isAgent: false,
    plan: "# Build plan\n\n1. Add tests.",
  });
});
```

Run:

```bash
pnpm --filter @spark/core exec vitest run tests/plan-mode-tool.test.ts -t "injects plan"
```

Expected: FAIL because `prepareInput` is not implemented.

- [ ] **Step 2: Implement `prepareExitPlanModeInput`**

In `plan-mode.ts`, add:

```ts
async function prepareExitPlanModeInput(
  input: unknown,
  context: ToolInputPreparationContext,
): Promise<ExitPlanModeInjectedInput> {
  const parsed = ExitPlanModeInputSchema.parse(input);
  const planFilePath = context.getCurrentPlanFilePath?.();
  if (!planFilePath) {
    throw createCoreError(CoreErrorType.ToolExecutionFailed, "No plan file is registered for the current plan mode session.", {
      context: { toolCallId: context.toolCallId, toolName: EXIT_PLAN_MODE_TOOL_NAME },
      recoverable: true,
    });
  }
  if (!context.fileSystemPort) {
    throw createCoreError(CoreErrorType.ConfigurationError, "FileSystemPort is not configured for ExitPlanMode", {
      context: { toolCallId: context.toolCallId, toolName: EXIT_PLAN_MODE_TOOL_NAME },
      recoverable: false,
    });
  }
  const read = await context.fileSystemPort.readTextFile(
    { path: planFilePath, trace: context.traceContext },
    { signal: context.abortSignal },
  ).catch((error) => {
    throw createCoreError(
      CoreErrorType.ToolExecutionFailed,
      `No plan file found at ${planFilePath}. Please write your plan to this file before calling ExitPlanMode.`,
      { cause: error instanceof Error ? error : undefined, recoverable: true },
    );
  });
  const plan = read.content.trim();
  if (!plan) {
    throw createCoreError(CoreErrorType.ToolExecutionFailed, `No plan file found at ${planFilePath}. Please write your plan to this file before calling ExitPlanMode.`, {
      recoverable: true,
    });
  }
  return { ...parsed, plan, planFilePath };
}
```

Set on the entry:

```ts
prepareInput: prepareExitPlanModeInput,
```

- [ ] **Step 3: Update handler**

Change `exitPlanModeHandler` to parse `ExitPlanModeInjectedInputSchema`, require `parsed.plan?.trim()` and `parsed.planFilePath`, then return:

```ts
return {
  filePath: parsed.planFilePath,
  isAgent: false,
  plan: parsed.plan,
} satisfies ExitPlanModeOutput;
```

After transition, set:

```ts
context.sessionModePort.approvePlanFile?.({
  planFilePath: parsed.planFilePath,
  toolCallId: context.toolCallId,
  traceContext: { traceId: context.traceId, spanId: context.spanId, parentSpanId: context.parentSpanId, turnId: context.turnId },
});
```

If adding `approvePlanFile` to `SessionModePort` is too large, extend `exitPlanMode(input)` to accept `planFilePath?: string` and update runtime state there.

- [ ] **Step 4: Update result formatter**

Replace `formatExitPlanModeModelContent` with the normal main-agent content:

```ts
function formatExitPlanModeModelContent(output: unknown): string {
  const result = output as ExitPlanModeOutput;
  const plan = result.plan?.trim();
  if (!plan) {
    return "User has approved exiting plan mode. You can now proceed.";
  }

  const taskNote = result.hasTaskTool
    ? `\n\nIf this plan can be broken down into multiple independent tasks, consider using the Agent tool to create a team and parallelize the work.`
    : "";
  return `User has approved your plan. You can now start coding. Start with updating your todo list if applicable

Your plan has been saved to: ${result.filePath}
You can refer back to it if needed during implementation.${taskNote}

## ${result.planWasEdited ? "Approved Plan (edited by user)" : "Approved Plan"}:
${plan}`;
}
```

Use `Agent tool` only if `hasTaskTool` is true; otherwise omit `taskNote`.

- [ ] **Step 5: Update ExitPlanMode prompt text**

In `plan-mode-prompts.ts`, replace the current prompt with the plan-file prompt:

```text
Use this tool when you are in plan mode and have finished writing your plan to the plan file and are ready for user approval.

## How This Tool Works
- You should have already written your plan to the plan file specified in the plan mode system message
- This tool does NOT take the plan content as a parameter - it will read the plan from the file you wrote
- This tool simply signals that you're done planning and ready for the user to review and approve
- The user will see the contents of your plan file when they review it
...
```

Keep the trailing newline.

- [ ] **Step 6: Update plan mode exit reminder**

Change `buildPlanModeExitReminderBody` to accept `{ planFilePath?: string }` and emit:

```ts
export function buildPlanModeExitReminderBody(input: { planFilePath?: string } = {}): string {
  const suffix = input.planFilePath
    ? ` The plan file is located at ${input.planFilePath} if you need to reference it.`
    : "";
  return `## Exited Plan Mode

You have exited plan mode. You can now make edits, run tools, and take actions.${suffix}`;
}
```

Update `turn-loop.ts` to pass `this.approvedPlanFilePath`.

- [ ] **Step 7: Run focused tests**

Run:

```bash
pnpm --filter @spark/core exec vitest run tests/plan-mode-tool.test.ts tests/tool-contracts.test.ts
```

Expected: PASS.

- [ ] **Step 8: Commit Task 4**

Run:

```bash
git add apps/spark-cli/packages/core/src/tool/handlers/plan-mode.ts apps/spark-cli/packages/core/src/tool/handlers/plan-mode-prompts.ts apps/spark-cli/packages/core/src/runtime/session-mode-port.ts apps/spark-cli/packages/core/src/runtime/helpers/runtime-reminders.ts apps/spark-cli/packages/core/src/runtime/methods/turn-loop.ts apps/spark-cli/packages/core/tests/plan-mode-tool.test.ts apps/spark-cli/packages/core/tests/tool-contracts.test.ts
git commit -m "feat: read exit plans from plan files"
```

Expected: commit succeeds.

---

### Task 5: Restore Plan File State via Session Event / Snapshot

**Files:**
- Modify: `apps/spark-cli/packages/contracts/src/events/session.events.ts`
- Modify: `apps/spark-cli/packages/contracts/src/events/event-reducer.ts`
- Modify: `packages/shared/src/zcode-protocol/index.ts`
- Modify: `apps/spark-cli/packages/bootstrap/src/zcode-protocol/session-mapper.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/session-mode-port.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/resume.ts`
- Test: `apps/spark-cli/packages/core/tests/runtime-persistence.test.ts`
- Test: `packages/services/test/zcodeSessionService.test.ts`

**Interfaces:**
- Produces: `SessionEventType.PlanFileChanged`.
- Produces: `SessionProjection.planFile?: { currentPath?: string; approvedPath?: string; status: "none" | "draft" | "approved" }`.
- Produces: protocol snapshot field `planFile`.

- [ ] **Step 1: Write failing reducer test**

Add a reducer test near existing session event reducer tests:

```ts
it("projects current and approved plan file paths", () => {
  const reducer = new EventReducer();
  const projection = reducer.reduce([
    makeEvent(SessionEventType.PlanFileChanged, {
      planFilePath: "/workspace/.claude/plans/plan-session.md",
      status: "draft",
    }),
    makeEvent(SessionEventType.PlanFileChanged, {
      planFilePath: "/workspace/.claude/plans/plan-session.md",
      status: "approved",
    }),
  ]);

  expect(projection.planFile).toEqual({
    approvedPath: "/workspace/.claude/plans/plan-session.md",
    currentPath: undefined,
    status: "approved",
  });
});
```

Run the exact reducer test file. Expected: FAIL because event does not exist.

- [ ] **Step 2: Add event contract**

In `session.events.ts`:

```ts
PlanFileChanged: "plan_file_changed",
```

Payload:

```ts
export interface PlanFileChangedPayload {
  planFilePath: string;
  status: "draft" | "approved" | "cleared";
  toolCallId?: ToolCallId;
}
```

Add to payload union.

- [ ] **Step 3: Add projection state**

In event reducer projection types, add:

```ts
planFile?: {
  approvedPath?: string;
  currentPath?: string;
  status: "none" | "draft" | "approved";
};
```

Reducer behavior:

```ts
if (payload.status === "draft") {
  planFile = { currentPath: payload.planFilePath, approvedPath: p.planFile?.approvedPath, status: "draft" };
}
if (payload.status === "approved") {
  planFile = { approvedPath: payload.planFilePath, currentPath: undefined, status: "approved" };
}
if (payload.status === "cleared") {
  planFile = { approvedPath: undefined, currentPath: undefined, status: "none" };
}
```

- [ ] **Step 4: Emit events**

In `session-mode-port.ts`:

- After reserving path on enter, append `PlanFileChanged(status: "draft")`.
- On approved exit, append `PlanFileChanged(status: "approved")`.

Do not emit content in the event.

- [ ] **Step 5: Resume runtime state**

In `resume.ts`, after reducing projection:

```ts
this.currentPlanFilePath = projection.planFile?.currentPath;
this.approvedPlanFilePath = projection.planFile?.approvedPath;
```

- [ ] **Step 6: Map protocol snapshot**

In shared protocol schema and bootstrap session mapper, expose:

```ts
planFile: z.object({
  approvedPath: z.string().optional(),
  currentPath: z.string().optional(),
  status: z.enum(["none", "draft", "approved"]),
}).optional()
```

The UI and services must receive this under session projection, not as relay/main state.

- [ ] **Step 7: Run focused tests**

Run:

```bash
pnpm --filter @spark/contracts exec vitest run
pnpm --filter @spark/core exec vitest run tests/plan-mode-tool.test.ts tests/runtime-persistence.test.ts
pnpm vitest run packages/services/test/zcodeSessionService.test.ts
```

Expected: PASS.

- [ ] **Step 8: Commit Task 5**

Run:

```bash
git add apps/spark-cli/packages/contracts/src/events/session.events.ts apps/spark-cli/packages/contracts/src/events/event-reducer.ts packages/shared/src/zcode-protocol/index.ts apps/spark-cli/packages/bootstrap/src/zcode-protocol/session-mapper.ts apps/spark-cli/packages/core/src/runtime/session-mode-port.ts apps/spark-cli/packages/core/src/runtime/methods/resume.ts
git commit -m "feat: persist plan file session state"
```

Expected: commit succeeds.

---

### Task 6: Compact / Resume Inject `plan_file_reference`

**Files:**
- Modify: `apps/spark-cli/packages/core/src/runtime/helpers/plan-file.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/helpers/compact-post-reminders.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/compact-active.ts`
- Test: `apps/spark-cli/packages/core/tests/runtime-compact.test.ts`

**Interfaces:**
- Produces: `buildPlanFileReferenceEntry({ planFilePath, planContent })`.
- Produces: `buildPostCompactPlanFileReminderEntries(runtime)`.

- [ ] **Step 1: Write failing compact preservation test**

In `runtime-compact.test.ts`, add:

```ts
it("re-injects approved plan file contents after compact", async () => {
  const runtime = createRuntimeForCompactTest({
    approvedPlanFilePath: "/workspace/.claude/plans/plan-session.md",
    files: {
      "/workspace/.claude/plans/plan-session.md": "# Approved plan\n\n1. Keep this exact plan.",
    },
  });

  await runtime.compactActiveConversation({ trigger: CompactTrigger.Manual });
  const entries = runtime.messageHistory.toRuntimeEntries();
  const planReference = entries.find((entry) => entry.metadata?.source === "plan_file_reference");

  expect(planReference?.message.content).toContain("A plan file exists from plan mode at: /workspace/.claude/plans/plan-session.md");
  expect(planReference?.message.content).toContain("# Approved plan\n\n1. Keep this exact plan.");
});
```

Run:

```bash
pnpm --filter @spark/core exec vitest run tests/runtime-compact.test.ts -t "approved plan file"
```

Expected: FAIL because no plan reminder exists.

- [ ] **Step 2: Add formatter**

In `plan-file.ts`, add:

```ts
import { systemReminderAttachmentEntry } from "../../agent/message-history.js";
import type { RuntimeMessageEntry } from "../../agent/message-history.js";

export function formatPlanFileReference(input: {
  planFilePath: string;
  planContent: string;
}): string {
  return `A plan file exists from plan mode at: ${input.planFilePath}

Plan contents:

${input.planContent}

If this plan is relevant to the current work and not already complete, continue working on it.`;
}

export function buildPlanFileReferenceEntry(input: {
  planFilePath: string;
  planContent: string;
}): RuntimeMessageEntry {
  return systemReminderAttachmentEntry("plan_file_reference", formatPlanFileReference(input));
}
```

- [ ] **Step 3: Read plan file during compact**

In `compact-active.ts`, when building `postCompactReminderEntries`, append plan file reference before generic read-state reminders:

```ts
const postCompactPlanEntries = await buildPostCompactPlanFileReminderEntries.call(this, {
  traceContext: modelTraceContext,
});
const postCompactReminderEntries = [
  ...postCompactPlanEntries,
  ...buildPostCompactReadStateReminderEntries({
    preservedEntries,
    readFileState: this.readFileState,
  }),
];
```

Helper behavior:

```ts
async function buildPostCompactPlanFileReminderEntries(this: AgentRuntimeInternal, input: { traceContext: TraceContext }) {
  const planFilePath = this.currentPlanFilePath ?? this.approvedPlanFilePath;
  if (!planFilePath) return [];
  if (!this.fileSystemPort) {
    throw createCoreError(CoreErrorType.ConfigurationError, "FileSystemPort is required to restore plan file context after compact", { recoverable: false });
  }
  const read = await this.fileSystemPort.readTextFile({ path: planFilePath, trace: input.traceContext });
  const planContent = read.content.trim();
  if (!planContent) {
    throw createCoreError(CoreErrorType.ToolExecutionFailed, `Plan file is empty at ${planFilePath}`, { recoverable: true });
  }
  return [buildPlanFileReferenceEntry({ planFilePath, planContent })];
}
```

Do not catch and downgrade missing/empty file.

- [ ] **Step 4: Preserve existing read-state skip guard**

Keep `shouldSkipPostCompactReadStatePath()` unchanged for `.codex/memories`, `docs/superpowers/plans`, and `.git`. Do not add `.claude/plans` there; explicit plan-file producer owns plan file continuity.

- [ ] **Step 5: Add active plan mode compact test**

Add:

```ts
it("re-injects draft plan file contents when compact runs during plan mode", async () => {
  const runtime = createRuntimeForCompactTest({
    currentPlanFilePath: "/workspace/.claude/plans/plan-session.md",
    files: {
      "/workspace/.claude/plans/plan-session.md": "# Draft plan\n\nStill planning.",
    },
    mode: "plan",
  });

  await runtime.compactActiveConversation({ trigger: CompactTrigger.Manual });
  expect(runtime.messageHistory.toRuntimeEntries().some((entry) =>
    entry.metadata?.source === "plan_file_reference" &&
    String(entry.message.content).includes("# Draft plan")
  )).toBe(true);
});
```

- [ ] **Step 6: Run focused tests**

Run:

```bash
pnpm --filter @spark/core exec vitest run tests/runtime-compact.test.ts
```

Expected: PASS.

- [ ] **Step 7: Commit Task 6**

Run:

```bash
git add apps/spark-cli/packages/core/src/runtime/helpers/plan-file.ts apps/spark-cli/packages/core/src/runtime/helpers/compact-post-reminders.ts apps/spark-cli/packages/core/src/runtime/methods/compact-active.ts apps/spark-cli/packages/core/tests/runtime-compact.test.ts
git commit -m "feat: restore plan files after compact"
```

Expected: commit succeeds.

---

### Task 7: Fix Plan Payload in Pending Approval / UI / Replayable Snapshot

**Files:**
- Modify: `apps/spark-cli/packages/bootstrap/src/zcode-protocol/interaction-broker.ts`
- Modify: `packages/services/src/spark-agent/zcodeTaskServiceAdapter.ts`
- Modify: `packages/ui/src/lib/zcodeSessionProjection.ts`
- Modify: `packages/ui/src/lib/toolDisplay.ts`
- Modify: `packages/ui/src/ToolCallBlocks/ToolCallBody.tsx`
- Test: `packages/ui/test/zcodeSessionProjection.test.ts`
- Test: `packages/ui/test/toolDisplay.test.ts`
- Test: `packages/services/test/zcodeAgentService.test.ts`
- Test: `packages/services/test/zcodeSessionService.test.ts`

**Interfaces:**
- Produces: pending ExitPlanMode elicitation `schema` includes original injected input plus `{ interaction: "plan_approval", toolName }`.
- Produces: UI plan result reads `output.filePath`.

- [ ] **Step 1: Read DESIGN.md before UI edit**

Run:

```bash
sed -n '1,220p' DESIGN.md
```

Expected: file is read. Apply only field/display changes; do not redesign the plan block.

- [ ] **Step 2: Write failing pending snapshot test**

In `packages/ui/test/zcodeSessionProjection.test.ts`, update the pending ExitPlanMode approval test to assert:

```ts
expect(elicitation.schema).toMatchObject({
  interaction: "plan_approval",
  toolName: "ExitPlanMode",
  plan: "# Plan",
  planFilePath: "/workspace/.claude/plans/plan-session.md",
});
```

Run:

```bash
pnpm vitest run packages/ui/test/zcodeSessionProjection.test.ts -t "ExitPlanMode"
```

Expected: FAIL because schema currently drops `permission.input`.

- [ ] **Step 3: Preserve injected input in UI projection**

In `pendingExitPlanModeToElicitationEvent`, change schema to:

```ts
schema: {
  ...(isRecord(permission.input) ? permission.input : {}),
  interaction: "plan_approval",
  toolName: permission.toolName,
},
```

Use the existing local `isRecord` helper or add one in the file.

- [ ] **Step 4: Preserve injected input in services adapter**

Apply the same schema merge in `packages/services/src/spark-agent/zcodeTaskServiceAdapter.ts`.

- [ ] **Step 5: Update interaction broker**

In `interaction-broker.ts`, keep `input: request.input`, and change schema to:

```ts
schema: {
  ...(typeof request.input === "object" && request.input !== null && !Array.isArray(request.input)
    ? request.input as Record<string, unknown>
    : {}),
  interaction: "plan_approval",
  toolName: request.toolName,
},
```

This keeps approval replay self-contained.

- [ ] **Step 6: Update tool display to use `filePath`**

In `toolDisplay.ts`, change extraction:

```ts
const rawPlanFilePath = value["filePath"];
```

Keep the local display model property named `planFilePath` if that avoids component churn; the source field must be `filePath`.

Update `packages/ui/test/toolDisplay.test.ts`:

```ts
output: { plan: "# Plan", filePath: ".claude/plans/plan-session.md", isAgent: false }
```

Expected display path resolves to `/workspace/.claude/plans/plan-session.md`.

- [ ] **Step 7: Run focused UI/services tests**

Run:

```bash
pnpm vitest run packages/ui/test/zcodeSessionProjection.test.ts packages/ui/test/toolDisplay.test.ts
pnpm vitest run packages/services/test/zcodeAgentService.test.ts packages/services/test/zcodeSessionService.test.ts
```

Expected: PASS.

- [ ] **Step 8: Commit Task 7**

Run:

```bash
git add packages/ui/src/lib/zcodeSessionProjection.ts packages/ui/src/lib/toolDisplay.ts packages/ui/src/ToolCallBlocks/ToolCallBody.tsx packages/ui/test/zcodeSessionProjection.test.ts packages/ui/test/toolDisplay.test.ts packages/services/src/spark-agent/zcodeTaskServiceAdapter.ts packages/services/test/zcodeAgentService.test.ts packages/services/test/zcodeSessionService.test.ts apps/spark-cli/packages/bootstrap/src/zcode-protocol/interaction-broker.ts
git commit -m "fix: preserve plan approval payloads in snapshots"
```

Expected: commit succeeds.

---

### Task 8: Provider-Visible Trajectory and Request Acceptance

**Files:**
- Modify: `apps/spark-cli/tools/prompt-trajectory/testcases/system-reminder-sr9-runtime/expect.json`
- Create: `apps/spark-cli/tools/prompt-trajectory/testcases/plan-file-exit/fixture.json`
- Create: `apps/spark-cli/tools/prompt-trajectory/testcases/plan-file-exit/expect.json`
- Test: `apps/spark-cli/packages/core/tests/tool-contracts.test.ts`
- Test: prompt trajectory tests

**Interfaces:**
- Produces: provider-visible evidence that `ExitPlanMode` schema has no `plan`.
- Produces: provider-visible evidence that post-compact request includes `plan_file_reference`.

- [ ] **Step 1: Add prompt trajectory fixture**

Create a fixture that enters plan mode, writes `.claude/plans/plan-session-id.md`, calls `ExitPlanMode({ allowedPrompts })`, approves, then compacts.

Expected assertions in `expect.json`:

```json
{
  "mustContain": [
    "finished writing your plan to the plan file",
    "does NOT take the plan content as a parameter",
    "Your plan has been saved to:",
    "A plan file exists from plan mode at:"
  ],
  "mustNotContain": [
    "DOES take the plan content as the required plan parameter",
    "\"plan\":{\"type\":\"string\"",
    "required plan parameter"
  ]
}
```

- [ ] **Step 2: Rebuild trajectory dependencies**

Run:

```bash
pnpm --filter @spark/contracts build
pnpm --filter @spark/core build
pnpm --filter @spark/bootstrap build
```

Expected: all build commands exit `0`.

- [ ] **Step 3: Run trajectory tests**

Run:

```bash
pnpm --filter @spark/prompt-trajectory run:testcases -- plan-file-exit
```

Expected: new plan-file fixture passes and old SR9 runtime fixture is updated for plan file wording.

- [ ] **Step 4: Verify final provider tool contract directly**

Run:

```bash
pnpm --filter @spark/core exec vitest run tests/tool-contracts.test.ts -t "ExitPlanMode"
```

Expected: PASS and no provider-visible `properties.plan`.

- [ ] **Step 5: Commit Task 8**

Run:

```bash
git add apps/spark-cli/tools/prompt-trajectory/testcases/system-reminder-sr9-runtime apps/spark-cli/tools/prompt-trajectory/testcases/plan-file-exit apps/spark-cli/packages/core/tests/tool-contracts.test.ts
git commit -m "test: cover plan file provider trajectory"
```

Expected: commit succeeds.

---

### Task 9: Full Validation

**Files:**
- No planned source edits.

**Interfaces:**
- Produces: final validation evidence.

- [ ] **Step 1: Check working tree**

Run:

```bash
git status --short
```

Expected: no unrelated uncommitted changes from this plan. If user WIP exists, leave it untouched and mention it in final handoff.

- [ ] **Step 2: Run focused test suite**

Run:

```bash
pnpm --filter @spark/core exec vitest run tests/tool-contracts.test.ts tests/plan-mode-tool.test.ts tests/permission-service.test.ts tests/runtime-compact.test.ts
pnpm vitest run packages/ui/test/zcodeSessionProjection.test.ts packages/ui/test/toolDisplay.test.ts
```

Expected: PASS.

- [ ] **Step 3: Run required repo checks**

Run:

```bash
pnpm typecheck
pnpm lint
```

Expected: both commands exit `0`.

- [ ] **Step 4: Inspect provider-visible diff**

Run:

```bash
rg -n "DOES take the plan content|required plan parameter|properties\\.plan|planFilePath.*output|ExitPlanMode\\(plan" apps/spark-cli/packages apps/spark-cli/docs docs packages
```

Expected:

- No active code/provider prompt hits for stale `ExitPlanMode(plan)` contract.
- Historical completed docs may mention the old state only when clearly labeled completed/history.

- [ ] **Step 5: Confirm validation did not edit files**

Run:

```bash
git status --short
```

Expected: clean working tree except pre-existing user WIP. Task 9 must not introduce edits; if validation reveals a required fixture or doc update, stop and add a new focused task rather than committing ad hoc changes from this validation task.

---

## Acceptance Checklist

- [ ] Provider-visible `ExitPlanMode.inputSchema` has `allowedPrompts?` and no `plan`.
- [ ] `ExitPlanMode` prompt says the plan was written to the plan file and the tool reads it from file.
- [ ] Runtime injected input includes `plan` and `planFilePath` before PreToolUse hooks, PermissionRequest hooks, permission broker, and pending approval snapshot.
- [ ] `ExitPlanMode` fails in plan mode when the reserved plan file is missing or empty.
- [ ] `Write` / `Edit` can write only the exact reserved plan file while in plan mode.
- [ ] `Bash`, `ApplyPatch`, arbitrary `Write`, and arbitrary `Edit` remain blocked in plan mode.
- [ ] Approval output shape uses `filePath`, `isAgent: false`, and approved plan content.
- [ ] Tool result model content includes `Your plan has been saved to:`.
- [ ] `plan_mode_exit` includes plan file path when a plan exists.
- [ ] Compact after approval injects `plan_file_reference` with full plan file content.
- [ ] Compact during draft plan mode injects `plan_file_reference` with current draft content.
- [ ] Resume rehydrates current/approved plan file path from session projection.
- [ ] Pending approval replay in desktop and web-remote snapshot preserves plan and plan file path.
- [ ] UI plan block reads `filePath` and shows the existing plan display without redesign.
- [ ] `pnpm typecheck` passes.
- [ ] `pnpm lint` passes.
