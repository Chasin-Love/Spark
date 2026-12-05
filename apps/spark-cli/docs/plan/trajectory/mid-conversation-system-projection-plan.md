# Mid-conversation System Projection Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Do not move from one phase to the next without user confirmation after tests, code review, and prompt-trajectory evidence. Do not create a commit unless the user explicitly asks after review.

**Goal:** Without modifying the Anthropic beta/header and without a provider capability gate, adjust the shape of Spark provider-visible messages according to the `mid-conversation-system-2026-04-07` capability of the Anthropic Messages API: except for the request-level userContext / real-user / tool-result boundaries, the source-owned internal meta reminder is projected from a user `<system-reminder>` to a mid-history `role: "system"` message.

**Architecture:** Adopt the meta attachment -> request normalize -> system render chain, introducing a structured runtime attachment entry inside Spark. The producer expresses the semantics and the raw body, and provider request finalization decides whether the final output is `role: "system"` or the user `<system-reminder>` fallback; `RuntimeMessageMetadata` stays source-only. MCS1 has completed the provider-visible proof, but its implementation still uses a wrapped user message as the intermediate state; MCS1.5 changes the main path to a structured attachment entry, so that the request finalizer no longer takes the body from the `<system-reminder>` string. The current `ContextBuilder` also no longer produces a wrapped meta-user message, but produces `systemMessages` and a raw `metaUserAttachments`, which the runtime layer converts uniformly into a source-aware attachment entry. A system-reminder already persisted as a user synthetic text in a historical session/hydrate is not upgraded to an attachment entry, nor projected as a mid-conversation system; it continues to be sent in the old role:user provider-visible shape. Because `prompt_attachment` is currently embedded inside the real user `content[]` block, a separate block-level split is needed, to avoid misjudging real user text as a meta reminder.

**Tech Stack：** TypeScript, Vitest, `@spark/core`, `@spark/contracts`, prompt-trajectory, model-io trajectory converter.

---

## Scope

This plan is responsible for:

- Projecting the following existing Spark provider-visible reminders as `role: "system"` in the final provider request:
  - `skills_listing`
  - `todo_reminder`
  - `runtime_mode`
  - `hook_context`
  - `relevant_memory`
  - `referenced_session_context`
  - `task_status`
  - `queued_system_notification`
  - `resume_todo_state`
  - `resume_goal_state`
  - `rewind_notice`
  - `model_anomaly`
  - `output_style`
  - `date_change`
  - `plan_mode_exit`
  - `diagnostics`
  - If it is split into an independent runtime attachment entry in the future, `prompt_attachment` also goes `role: "system"`.
- Keep the user `<system-reminder>` shape for the request-level userContext/currentDate/user instructions/project context, and do not migrate it to `role: "system"`.
- `target_continuation` keeps the model-only user input semantics, and `tool_result_warning` / `goal_completion_verification` keep the tool-result / auxiliary-result boundary, and are not treated as ordinary MCS meta reminders.
- The final provider projection merges adjacent user messages unconditionally, to avoid consecutive user shape drift; no longer only merging in the MCS fallback.
- Keep the runtime metadata from leaking into the provider body.
- Keep the cache-control landing point at the last non-system message after the final projection.

This plan is not responsible for:

- Does not add, modify or automatically inject `anthropic-beta` / provider headers.
- Does not do a provider/model capability gate; this round's assumption is fixed as first-party + Opus 4.8 with mid-conversation system already enabled.
- The reminder copy continues to use Spark's own tool names and product name; this plan only adjusts the channel and shape, and does not change the copy semantics.
- Does not implement ToolSearch/deferred tools, MCP instructions, or full skills/compact reinjection.
- Does not refactor the session persistence schema.
- Does not migrate or rewrite the synthetic user system-reminder messages already persisted in historical sessions; hydrate/replay keeps the old role:user shape.

## Feature-complete Follow-up

| ID | Type | Record | Timing |
| --- | --- | --- | --- |
| MCS-FU1 | legacy bugfix | Fixed: when a text/file attachment read fails, the text placeholder with `metadata.errorCode === "attachment_read_failed"` does not enter the provider-visible user content. The filter covers only the failed text stub, and does not affect an intentional `local_ref` binary/large-file handle, a URL/resource link, a pasted image placeholder or a source-less inline text attachment reminder. | ✅ Done, focused regression covered |
| MCS-FU2 | provider wire shape | A mid-conversation system message should keep `{ role: "system", content: string }` in the final `messages[]`; Spark Core produces a string, but the AI SDK Anthropic serializer converts it to a single-element text-block array. The fix only restores a single pure text block of `messages[].role === "system"` to a string at the Anthropic final fetch boundary; the prompt-trajectory export keeps the recorded MCS content as is; it does not modify the top-level `system[]`, other roles, cache-control or other providers. The formal regression uses a deterministic Anthropic / Opus 4.8 SR12 fixture, directly asserting that the MCS `content` of the final provider request is a string; the SR11 fixture syncs the current Agent background-start copy, `<task-notification>` and the automatic parent continuation timing. | ✅ Done, the formal trajectory fixture has passed |

## Current code facts

- `RuntimeMessageMetadata` currently only has `{ source }`, located in `apps/spark-cli/packages/core/src/agent/message-history.ts`.
- In the current MCS1.5 branch, `RuntimeMessageEntry` already supports message entries and attachment entries; an attachment entry stores the raw body, and a legacy message entry does not take part in the mid-conversation system projection.
- `SystemReminderSource` has been split into prefix / persisted / per-request, located in `apps/spark-cli/packages/core/src/system-reminder/source.ts`.
- `ContextBuildResult` currently only exposes `systemMessages` and a raw `metaUserAttachments`; `ContextBuilder` no longer pre-wraps the skills/context prefix into a user `<system-reminder>`.
- The provider-visible request finalization entry is `buildProviderRequestMessages(...)` in `apps/spark-cli/packages/core/src/runtime/helpers/provider-request-messages.ts`.
- `buildProviderRequestMessages(...)` already uses the raw body to project the source-owned meta reminders, other than `context_prefix`, `target_continuation`, `tool_result_warning` and `goal_completion_verification`, to `role: "system"` for attachment entries; a legacy wrapped message keeps the old role:user shape even if it carries source metadata.
- `skills_listing` / `context_prefix` are currently handed by the `metaUserAttachments` of `ContextBuilder` to `buildContextHistoryEntries(...)` to create attachment entries; `skills_listing` is projected as `role: "system"`, and `context_prefix` still falls back to a user `<system-reminder>`.
- `todo_reminder` / `output_style` / `plan_mode_exit` are currently added to `MessageHistory` as attachment entries in `runRegularTurnLoop(...)`; `todo_reminder` still persists a wrapped synthetic notice as the resume/cadence marker.
- `date_change` is currently added to `MessageHistory` as an attachment entry at the entry of `executeTurn(...)`.
- `prompt_attachment` is currently split by `buildRuntimeUserEntriesFromTurn(...)` from the attachment source boundary of the live turn / hydrate into an independent raw attachment entry; the provider projection projects it as `role: "system"`, and the real user entry only keeps the user prompt and non-prompt-attachment context such as URL/resource and image.
- The AI SDK adapter already allows the system role to appear inside `messages[]`; the Anthropic final fetch boundary is responsible for restoring its pure-text `content` to a string, and this plan does not change the adapter header.

## Product Decisions

| ID | Decision | Impact |
| --- | --- | --- |
| MCS-D1 | By default treat `mid-conversation-system-2026-04-07` as enabled, with no header/capability gate | The implementation only focuses on the provider-visible shape |
| MCS-D2 | Only migrate the source-owned runtime attachment entry; the MCS source uses an exclusion table, not a global migration by the `<system-reminder>` literal tag | Avoid hurting user text and the request-level userContext |
| MCS-D3 | `context_prefix` keeps the user `<system-reminder>` | The request-level userContext keeps the user context shape |
| MCS-D4 | `skills_listing` moves in the provider body to after the first real user prompt, and is converted to `role: "system"` | The skills listing follows the first real user prompt closely as meta context |
| MCS-D5 | Except for `context_prefix`, `target_continuation`, `tool_result_warning` and `goal_completion_verification`, the provider-visible meta sources keep the current trigger cadence/content, and only the channel/wrapper/position is migrated | Lower behavior risk |
| MCS-D6 | `prompt_attachment` is split preferentially through the source/runtime entry approach; if the implementation finds that hydrate/replay can only get the old content block, a fallback is applied only to the strict shape Spark generated itself | Avoid a generic tag heuristic |
| MCS-D7 | cache-control is finalized after the mid-system projection, skipping all `role: "system"` messages | The cache anchor always lands on the last non-system message |
| MCS-D8 | At the end of each phase, focused unit tests + prompt-trajectory e2e must be run, and the output placed in `apps/spark-cli/out/` | The acceptance surface is the final provider request body |
| MCS-D9 | hydrate/replay does not bridge a historical synthetic user system-reminder into an attachment entry, nor upgrade it to mid-conversation system through an exact unwrap | Old sessions keep the old role:user shape; only a new runtime attachment entry takes part in the mid-system projection |
| MCS-D10 | The projection unconditionally merges adjacent user messages at the end | The main path and the fallback finish with the same merge, avoiding consecutive user shape drift |

## File Map

| File | Responsibility |
| --- | --- |
| `apps/spark-cli/packages/core/src/agent/message-history.ts` | Add the runtime attachment entry type and the clone/render helpers; keep metadata source-only |
| `apps/spark-cli/packages/core/src/context/builder.ts` | Assemble the stable/dynamic `systemMessages` and the raw `metaUserAttachments`, with no system-reminder wrap inside the builder |
| `apps/spark-cli/packages/core/src/context/types.ts` | Define the `ContextBuildResult.systemMessages` / `metaUserAttachments` boundary |
| `apps/spark-cli/packages/core/src/runtime/helpers/provider-request-messages.ts` | Main entry of the provider request projection; does the mid-conversation system projection based on attachment entries |
| `apps/spark-cli/packages/core/src/system-reminder/source.ts` | Provide the mid-conversation source helper, the body sanitizer and the fallback wrapper; provides no unwrap helper, and a historical wrapped message is not upgraded to an attachment or mid-conversation system |
| `apps/spark-cli/packages/core/src/runtime/helpers/conversation.ts` | Candidate entry for splitting a `prompt_attachment` runtime entry out of the real user content |
| `apps/spark-cli/packages/core/src/runtime/methods/turn.ts` | The call site that writes the real user + prompt attachment runtime entries in a regular user turn |
| `apps/spark-cli/packages/core/src/runtime/methods/turn-loop.ts` | Confirm the provider request shape after the todo/output/plan-exit projection; in principle only change call parameters or comments |
| `apps/spark-cli/packages/core/tests/provider-request-messages.test.ts` | Main file of the projection unit tests |
| `apps/spark-cli/packages/core/tests/prompt-attachments.test.ts` | prompt attachment content split tests |
| `apps/spark-cli/packages/core/tests/runtime-reminders.test.ts` | Reminder copy/cadence regression tests |
| `apps/spark-cli/packages/core/tests/runtime-trace.test.ts` | provider request event / metadata stripping regression tests |
| `apps/spark-cli/worklogs/trajectory-align-log.md` | Add a brief record according to the current worklog rules |

## Phase MCS0: Baseline Lock

**Phase goal:** First lock down the current provider-visible differences and the test entry points, so that after implementation we can tell whether a change is a behavior change or fixture drift.

**User confirmation gate:** After MCS0 is complete, stop, report the baseline evidence, and wait for user confirmation to enter MCS1.

### Checklist

- [x] Confirm that the current workspace has no uncommitted implementation changes that would affect the plan.
- [x] Use the existing prompt-trajectory to run a first-turn case that contains a skills listing.
- [x] Run a multi-turn/fixture case that can trigger `todo_reminder`; if the existing prompt-trajectory cannot trigger it conveniently, cover it with a focused unit test and record the runner gap in the doc.
- [x] Run a case that contains a text file attachment, and confirm that in the current provider body the attachment reminder is still inside the user content.
- [x] Record the baseline output path in the "Execution Notes" of this plan.

### Steps

- [x] **Step 1: Check the workspace**

Run:

```bash
git status --short
```

Expected: only the changes known to the user / related to the current task are seen; if there are unrelated changes, do not modify them.

- [x] **Step 2: Run the provider projection tests baseline**

Run:

```bash
pnpm --filter @spark/core exec vitest run tests/provider-request-messages.test.ts tests/prompt-attachments.test.ts tests/runtime-reminders.test.ts
```

Expected: PASS. If it fails, first locate whether there is already local drift, and it must not be covered up in passing during the mid-system implementation.

- [x] **Step 3: Run the prompt-trajectory baseline**

Run existing prompt-trajectory fixture that covers first-turn skills and attachment. If no existing fixture covers it, add a minimal fixture under `apps/spark-cli/tools/prompt-trajectory/testcases/` before implementation.

Expected provider-visible baseline:

```json
[
  { "role": "user", "content": "<system-reminder>...skills...</system-reminder>" },
  { "role": "user", "content": "<system-reminder>...# currentDate...</system-reminder>" },
  { "role": "user", "content": "real user prompt or content[]" }
]
```

For text file attachment, expected current baseline includes a user text block shaped like:

```json
{
  "type": "text",
  "text": "<system-reminder>\nCalled the Read tool with the following input: ...\n</system-reminder>"
}
```

## Phase MCS1: Entry-level Mid-conversation System Projection

**Phase goal:** Do a source-aware projection of the meta reminders that already exist as independent `RuntimeMessageEntry`s, without handling a prompt attachment embedded in the real user content[].

**User confirmation gate:** After MCS1 completes tests + prompt-trajectory + code review, stop and wait for user confirmation to enter MCS2.

### Checklist

- [x] Add a mid-conversation system candidate source helper, using an explicit exclusion table.
- [x] `skills_listing` moves from the prefix user message to after the first real user prompt, and the `<system-reminder>` wrapper is removed.
- [x] Provider-visible meta attachments such as `todo_reminder` / `runtime_mode` / hook/memory/resume/rewind/background notification / `output_style` / `date_change` / `plan_mode_exit` are converted to `role: "system"`.
- [x] `context_prefix` / `target_continuation` / `tool_result_warning` / `goal_completion_verification` are not migrated.
- [x] The projection finalization unconditionally performs the adjacent user merge.
- [x] The latest real user diagnostics still point to the real user provider message after the projection.
- [x] cache-control lands on the final last non-system message.
- [x] The provider body does not contain `runtimeMessage` / metadata.

### Task MCS1.1: Add candidate helper

**Files:**

- Modify: `apps/spark-cli/packages/core/src/system-reminder/source.ts`
- Test: `apps/spark-cli/packages/core/tests/system-reminder-source.test.ts`

- [x] **Step 1: Write failing tests**

Add tests covering:

```ts
const excluded = new Set([
  "context_prefix",
  "target_continuation",
  "tool_result_warning",
  "goal_completion_verification",
]);
for (const source of SYSTEM_REMINDER_SOURCES) {
  expect(isMidConversationSystemSource(source)).toBe(!excluded.has(source));
}
```

- [x] **Step 2: Run failing tests**

Run:

```bash
pnpm --filter @spark/core exec vitest run tests/system-reminder-source.test.ts
```

Expected: FAIL because helpers do not exist.

- [x] **Step 3: Implement helpers**

Add source-level mid-conversation system candidate helper only. Do not add an unwrap helper; legacy wrapped messages must keep their original role:user shape, and structured attachment entries already carry raw body content.

```ts
const MID_CONVERSATION_SYSTEM_SOURCES = new Set<SystemReminderSource>([
  "skills_listing",
  "todo_reminder",
  "output_style",
  "date_change",
  "plan_mode_exit",
]);

export function isMidConversationSystemSource(source: SystemReminderSource): boolean {
  return MID_CONVERSATION_SYSTEM_SOURCES.has(source);
}
```

Do not add `prompt_attachment` here yet unless Phase MCS2 has changed it into an independent runtime entry.

- [x] **Step 4: Run tests**

Run:

```bash
pnpm --filter @spark/core exec vitest run tests/system-reminder-source.test.ts
```

Expected: PASS.

### Task MCS1.2: Project entry-level candidates to `role: "system"`

**Files:**

- Modify: `apps/spark-cli/packages/core/src/runtime/helpers/provider-request-messages.ts`
- Test: `apps/spark-cli/packages/core/tests/provider-request-messages.test.ts`

- [x] **Step 1: Add tests for entry-level projection**

Add tests with expected provider messages:

```ts
it("moves skills listing after the first real user as a system message", () => {
  const entries = [
    entry({ role: "system", content: "prefix" }),
    entry(user("<system-reminder>\nskills\n</system-reminder>"), "skills_listing"),
    entry(user("<system-reminder>\n# currentDate\nToday\n</system-reminder>"), "context_prefix"),
    entry(user("real prompt"), "real_user"),
  ] satisfies RuntimeMessageEntry[];

  const result = buildProviderRequestMessages({ entries, applyCacheControl: true });

  expect(result.messages).toEqual([
    { role: "system", content: "prefix", cacheControl: { type: "ephemeral" } },
    { role: "user", content: "<system-reminder>\n# currentDate\nToday\n</system-reminder>" },
    { role: "user", content: "real prompt", cacheControl: { type: "ephemeral" } },
    { role: "system", content: "skills" },
  ]);
});

it("projects todo and output style reminders to system without moving context prefix", () => {
  const entries = [
    entry(user("follow up"), "real_user"),
    entry(user("<system-reminder>\ntodo\n</system-reminder>"), "todo_reminder"),
    entry(user("<system-reminder>\nstyle\n</system-reminder>"), "output_style"),
    entry(user("<system-reminder>\nmode\n</system-reminder>"), "runtime_mode"),
  ] satisfies RuntimeMessageEntry[];

  const result = buildProviderRequestMessages({ entries, applyCacheControl: true });

  expect(result.messages).toEqual([
    { role: "user", content: "<system-reminder>\nmode\n</system-reminder>" },
    { role: "user", content: "follow up", cacheControl: { type: "ephemeral" } },
    { role: "system", content: "todo\n\nstyle" },
  ]);
});
```

If cache-control should land before the projected trailing system, expected `cacheControlIndex` must point at the real user message. This is intentional because system messages are skipped.
The `runtime_mode` message remains user `<system-reminder>` and can still be reordered by the existing attachment-like projection because this plan does not migrate plan-mode-active reminders.

- [x] **Step 2: Run failing tests**

Run:

```bash
pnpm --filter @spark/core exec vitest run tests/provider-request-messages.test.ts
```

Expected: FAIL because candidate reminders remain user messages.

- [x] **Step 3: Implement projection pass**

Implementation shape:

```ts
interface PendingMidSystemEntry {
  entry: RuntimeMessageEntry;
  text: string;
}

function projectMidConversationSystemEntries(
  entries: readonly RuntimeMessageEntry[],
): RuntimeMessageEntry[] {
  const projected: RuntimeMessageEntry[] = [];
  const delayedUntilNextRealUser: PendingMidSystemEntry[] = [];
  const trailingCurrentUser: PendingMidSystemEntry[] = [];

  const emitSystem = (pending: PendingMidSystemEntry[]) => {
    if (pending.length === 0) return;
    projected.push({
      message: {
        role: "system",
        content: pending.map((item) => item.text).join("\n\n"),
      },
    });
    pending.length = 0;
  };

  const emitOriginalEntries = (pending: PendingMidSystemEntry[]) => {
    for (const item of pending) {
      projected.push(item.entry);
    }
    pending.length = 0;
  };

  const flushTrailingBefore = (nextEntry: RuntimeMessageEntry) => {
    if (trailingCurrentUser.length === 0) return;
    if (canKeepMidConversationSystemBefore(nextEntry)) {
      emitSystem(trailingCurrentUser);
      return;
    }

    // When a "user -> system -> assistant/end/system" structure cannot be formed,
    // keep the original user reminder, to avoid changing semantics or losing content just to adjust the shape.
    emitOriginalEntries(trailingCurrentUser);
  };

  const lastProjectedEntry = () => projected[projected.length - 1];
  const lastProjectedCanAnchor = () => {
    const entry = lastProjectedEntry();
    return entry ? isRealUserAnchorEntry(entry) : false;
  };

  for (const entry of entries) {
    const projectedText = midConversationSystemText(entry);
    if (projectedText !== undefined) {
      const pending = { entry, text: projectedText };
      if (lastProjectedCanAnchor()) {
        trailingCurrentUser.push(pending);
      } else {
        delayedUntilNextRealUser.push(pending);
      }
      continue;
    }

    flushTrailingBefore(entry);
    projected.push(entry);

    if (isRealUserAnchorEntry(entry)) {
      emitSystem(delayedUntilNextRealUser);
    }
  }

  if (trailingCurrentUser.length > 0) emitSystem(trailingCurrentUser);
  if (delayedUntilNextRealUser.length > 0) emitOriginalEntries(delayedUntilNextRealUser);

  return projected;
}
```

Use the actual imports/types available in the file. The important behavior is:

- candidate source + exact wrapper + pure string content becomes system text when a real user anchor exists;
- `skills_listing` before the first real user is delayed until that first real user is emitted;
- unsupported, invalid-shape, or invalid-position candidates remain original user reminders;
- no fallback path should create fake metadata or rely on literal tag alone.

Helper semantics to implement in the same file:

```ts
function isRealUserAnchorEntry(entry: RuntimeMessageEntry): boolean {
  if (entry.message.role !== "user" || isToolResultUserMessage(entry.message)) return false;
  return entry.metadata?.source === "real_user" || entry.metadata === undefined;
}

function canKeepMidConversationSystemBefore(nextEntry: RuntimeMessageEntry): boolean {
  const next = nextEntry.message;
  return (
    next.role === "assistant" ||
    next.role === "system" ||
    next.role === "tool" ||
    isToolResultUserMessage(next)
  );
}

function midConversationSystemText(entry: RuntimeMessageEntry): string | undefined {
  if (entry.kind !== "attachment") return undefined;
  const source = entry.metadata?.source;
  if (!source || !isKnownSystemReminderSource(source)) return undefined;
  if (!isMidConversationSystemSource(source)) return undefined;
  return entry.content;
}
```

`canKeepMidConversationSystemBefore(...)` intentionally returns false before another ordinary user message. This keeps the placement invariant: projected system messages should sit after a user anchor and before assistant/tool/system/end, not between two unrelated user prompts.

- [x] **Step 4: Prevent candidate entries from old bubble-before-prompt behavior**

Update `isAttachmentLikeUserEntry(...)` so `isMidConversationSystemSource(source)` returns false there. Candidate entries should not be bubbled before the user prompt; they are handled by the new projection pass.

- [x] **Step 5: Wire order inside `buildProviderRequestMessages(...)`**

Required order:

```ts
const entries = input.entries.map(cloneRuntimeMessageEntry);
const reorderResult = reorderAttachmentLikeEntries(entries);
const midSystemEntries = projectMidConversationSystemEntries(reorderResult.entries);
const latestRealUserMessageIndex = findLatestRealUserEntryIndex(midSystemEntries);
const cacheControlIndex = input.applyCacheControl === true
  ? finalizeLatestNonSystemCacheControl(midSystemEntries)
  : undefined;
const messages = midSystemEntries.map((entry) => cloneModelInputMessage(entry.message));
```

- [x] **Step 6: Run focused tests**

Run:

```bash
pnpm --filter @spark/core exec vitest run tests/provider-request-messages.test.ts tests/system-reminder-source.test.ts
```

Expected: PASS.

### Task MCS1.3: Runtime source regression coverage

**Files:**

- Test: `apps/spark-cli/packages/core/tests/runtime-reminders.test.ts`
- Test: `apps/spark-cli/packages/core/tests/runtime-trace.test.ts`

- [x] **Step 1: Add/adjust tests proving reminder builders still return wrapped text**

The builders should still produce `<system-reminder>` internally:

```ts
expect(buildDateChangeReminder("2026-06-16", "2026-06-17")).toContain("<system-reminder>");
expect(buildPlanModeExitReminder()).toContain("## Exited Plan Mode");
expect(buildTodoReminder([])).toContain("TodoWrite");
```

Projection, not producer text, owns the channel migration.

- [x] **Step 2: Add runtime trace expectation**

Use an existing trace/helper test to assert final `ModelRequest.payload.messages` contains:

```ts
expect(messages.some((message) => message.role === "system" && includesText(message, "TodoWrite"))).toBe(true);
expect(JSON.stringify(messages)).not.toContain("runtimeMessage");
```

- [x] **Step 3: Run focused tests**

Run:

```bash
pnpm --filter @spark/core exec vitest run tests/runtime-reminders.test.ts tests/runtime-trace.test.ts
```

Expected: PASS.

### MCS1 Prompt-trajectory E2E

- [x] Build required packages before prompt-trajectory:

```bash
pnpm --filter @spark/core build
pnpm --filter @spark/prompt-trajectory build
```

- [x] Run a first-turn case with skills enabled.
- [x] Run or synthesize a due todo reminder case.
- [x] Inspect output under `apps/spark-cli/out/`.

Expected provider-visible shape:

```json
[
  { "role": "user", "content": "<system-reminder>...# currentDate...</system-reminder>" },
  { "role": "user", "content": "real prompt" },
  { "role": "system", "content": "The following skills are available..." }
]
```

For todo/output/date/plan-exit:

```json
{ "role": "system", "content": "..." }
```

No migrated message should still include `<system-reminder>`.

## Phase MCS1.5: Structured Runtime Attachment Entry

**Phase goal:** Keep the provider-visible behavior of MCS1 unchanged, but change the internal representation from the wrapped user message main path to a structured attachment entry. A producer/test can directly create `{ kind: "attachment", content, metadata: { source } }`, and the provider finalizer then chooses `role: "system"` or the user `<system-reminder>` fallback.

**User confirmation gate:** After MCS1.5 completes tests + prompt-trajectory + code review, stop and wait for user confirmation to enter MCS2.

### Checklist

- [x] `RuntimeMessageEntry` supports `kind: "message"` and `kind: "attachment"`.
- [x] `MessageHistory.addAttachment(...)` and `systemReminderAttachmentEntry(...)` can add a source-aware attachment entry, whose raw body does not contain `<system-reminder>`.
- [x] `toModelMessages()` / the legacy APIs use the user `<system-reminder>` fallback for an attachment entry, ensuring compatibility with existing callers and stock sessions.
- [x] `buildProviderRequestMessages(...)` uses the raw body to project an attachment entry to `role: "system"`, no longer relying on request-time unwrap as the main path.
- [x] The producers of the MCS1 sources are migrated to attachment entries: `skills_listing`, `todo_reminder`, `output_style`, `date_change`, `plan_mode_exit`.
- [x] `context_prefix`, `runtime_mode`, hook/memory/resume/rewind/background notification keep the user `<system-reminder>`, and are not migrated in this phase.
- [x] A legacy wrapped synthetic entry can still fall back and be sent normally as role:user; no attachment is recovered from old data, and no exact unwrap upgrade is done.
- [x] The provider body does not leak `kind`, `metadata.source` or attachment internal fields.

### Task MCS1.5.1: Add runtime attachment entry type

**Files:**

- Modify: `apps/spark-cli/packages/core/src/agent/message-history.ts`
- Test: `apps/spark-cli/packages/core/tests/message-history.test.ts` or `apps/spark-cli/packages/core/tests/provider-request-messages.test.ts`

- [x] **Step 1: Write failing tests**

Add tests proving:

```ts
const history = createMessageHistory();
history.addAttachment("output_style", "style body");
expect(history.toRuntimeEntries()[0]).toMatchObject({
  kind: "attachment",
  metadata: { source: "output_style" },
  content: "style body",
});
expect(history.toModelMessages()[0]).toEqual({
  role: "user",
  content: "<system-reminder>\nstyle body\n</system-reminder>",
});
```

Expected: FAIL because attachment entry API/type does not exist.

- [x] **Step 2: Implement minimal type + clone/render helpers**

Target shape:

```ts
export type RuntimeMessageEntry =
  | {
      kind: "message";
      message: ModelInputMessage;
      metadata?: RuntimeMessageMetadata;
    }
  | {
      kind: "attachment";
      content: string;
      metadata: RuntimeMessageMetadata;
    };
```

Rules:

- `metadata.source` remains the only metadata field.
- Attachment entry `content` is raw body, never wrapped.
- `cloneRuntimeMessageEntry(...)` preserves `kind`.
- A helper such as `entryToModelInputMessage(...)` renders attachment entry to user `<system-reminder>` fallback for `toModelMessages()` and legacy provider paths.
- `countContextPrefixMessages(...)` treats prefix attachments with `source === "skills_listing"` the same as the old prefix user message.

- [x] **Step 3: Run focused tests**

Run:

```bash
pnpm --filter @spark/core exec vitest run tests/message-history.test.ts tests/provider-request-messages.test.ts
```

Expected: PASS.

### Task MCS1.5.2: Project attachment entries without request-time unwrap

**Files:**

- Modify: `apps/spark-cli/packages/core/src/runtime/helpers/provider-request-messages.ts`
- Test: `apps/spark-cli/packages/core/tests/provider-request-messages.test.ts`

- [x] **Step 1: Write failing tests**

Update MCS1 projection tests to use attachment entries:

```ts
attachment("skills_listing", "skills")
attachment("todo_reminder", "todo")
attachment("output_style", "style")
```

Add explicit regression tests that use legacy message entries with `source: "output_style"` / `source: "todo_reminder"`; both non-wrapped and wrapped `<system-reminder>` content must stay as role:user. This proves mid-conversation system projection only accepts structured attachment entries.

- [x] **Step 2: Implement projection**

Update projection helpers:

- `midConversationSystemText(entry)` returns `entry.content` for `kind: "attachment"` + candidate source.
- For `kind: "message"`, do not project to mid-conversation system. Keep it provider-visible as its original message shape.
- `isAttachmentLikeUserEntry(...)`, `isRealUserAnchorEntry(...)`, `isToolResultUserMessage(...)`, cache-control finalization, and diagnostics must branch on `kind`.
- Provider-clean output maps attachment entry through final projection; unprojected attachment fallback becomes user `<system-reminder>`.

- [x] **Step 3: Run focused tests**

Run:

```bash
pnpm --filter @spark/core exec vitest run tests/provider-request-messages.test.ts tests/system-reminder-source.test.ts
```

Expected: PASS.

### Task MCS1.5.3: Migrate MCS1 producers to attachment entries

**Files:**

- Modify: `apps/spark-cli/packages/core/src/runtime/methods/context.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/turn.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/turn-loop.ts`
- Test: `apps/spark-cli/packages/core/tests/runtime-reminders.test.ts`
- Test: `apps/spark-cli/packages/core/tests/runtime-trace.test.ts`

- [x] **Step 1: Write failing runtime trace tests**

Expect final provider body unchanged from MCS1:

- `skills_listing` appears as `role: "system"` after first real user.
- `todo_reminder` / `output_style` / `date_change` / `plan_mode_exit` appear as `role: "system"` when triggered.
- `runtime_mode` remains user `<system-reminder>`.
- No metadata/attachment internal fields leak.

- [x] **Step 2: Migrate producer calls**

Convert only the MCS1 white-list producers to attachment entries. Keep wrapper builders available for fallback and legacy paths.

- [x] **Step 3: Run focused tests + prompt-trajectory**

Run focused tests and regenerate:

```bash
pnpm --filter @spark/core exec vitest run tests/provider-request-messages.test.ts tests/runtime-reminders.test.ts tests/runtime-trace.test.ts
pnpm --filter @spark/prompt-trajectory ...
```

Expected: provider-visible request bodies match MCS1 outputs; only internal implementation changed.

## Phase MCS1.6: Centralize Standalone System-reminder Wrapping

**Phase goal:** Continue the structured attachment main path of MCS1.5, migrating the system-reminder sources still injected as independent synthetic/runtime user messages to raw attachment entries. The producer only produces the raw body; the final provider projection / legacy fallback uniformly decides whether to wrap it as a user `<system-reminder>` or project it as `role: "system"`.

**User confirmation gate:** After MCS1.6 completes tests + prompt-trajectory + code review, stop and wait for user confirmation to enter MCS2.

### Checklist

- [x] Migrate the independent message sources: `context_prefix`, `runtime_mode`, `hook_context`, `relevant_memory`, `referenced_session_context`, `model_anomaly`, `resume_todo_state`, `resume_goal_state`, `rewind_notice`, `task_status`, `queued_system_notification`.
- [x] Keep `prompt_attachment` for separate handling in MCS2, and do not split the real user `content[]` in this phase.
- [x] Keep the wrapped formatter as the legacy/test/session fallback; add a raw body formatter for attachment producers.
- [x] Session persistence / the UI transcript keeps saving the raw notification payload for `task_status` and `queued_system_notification`, without changing the displayed text.
- [x] The provider-visible shape stays consistent with MCS1.5: a non-mid-system source is still a user `<system-reminder>`; a mid-system source is still `role: "system"`.
- [x] `wrapSystemReminderForSource` is no longer scattered across the above producer injection points, and is kept only in the final fallback render, the legacy wrapped formatter, and the tool-result/real content block special cases.
- [x] `ContextBuilder` no longer generates wrapped meta-user messages; the context prefix / skills listing enter the runtime attachment projection through the raw `metaUserAttachments`.

### Task MCS1.6.1: Raw Body Builders for Standalone Sources

**Files:**

- Modify: `apps/spark-cli/packages/core/src/runtime/helpers/runtime-reminders.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/hooks.ts`
- Modify: `apps/spark-cli/packages/core/src/memory/recall.ts`
- Modify: `apps/spark-cli/packages/core/src/session-context/references.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/helpers/model-anomaly.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/helpers/rewind.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/resume.ts`
- Test: existing focused tests plus new entry-shape assertions.

- [x] **Step 1: Write RED tests**

Add focused tests proving standalone producers store raw attachment entries while `toModelMessages()` keeps the same wrapped fallback.

- [x] **Step 2: Add raw body builders**

For each wrapped formatter used by a standalone producer, add a `*Body(...)` helper and keep the old wrapped function delegating to `wrapSystemReminderForSource(source, body)`.

- [x] **Step 3: Run focused tests**

Expected: body builders preserve existing provider-visible wording after fallback wrapping.

### Task MCS1.6.2: Migrate Injection Sites to `addAttachment`

**Files:**

- Modify: `apps/spark-cli/packages/core/src/runtime/methods/context.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/turn-loop.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/turn.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/hooks.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/background-notifications.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/steering.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/memory-recall.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/resume.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/turn-tool-warnings.ts`

- [x] **Step 1: Replace standalone `addUser(wrappedReminder, metadata)` with `addAttachment(source, rawBody)`**

Do not migrate `prompt_attachment`.

- [x] **Step 2: Preserve persistence payloads**

`task_status` and `queued_system_notification` continue persisting raw notification text, not wrapped provider fallback.

- [x] **Step 3: Run focused tests + prompt-trajectory**

Expected: provider-visible request body unchanged from MCS1.5 for non-mid sources, and no runtime metadata leaks.

## Phase MCS1.7: Single Canonical Provider-visible Assembly Boundary

**Phase goal:** Delete the model-visible render exits in `MessageHistory` / the entry helpers that bypass the provider projection. All messages finally sent to the model provider, recorded as the provider request body, or used for provider-visible token estimates must be generated through `buildProviderRequestMessages(...)`; logic that writes back to `MessageHistory` must stay `RuntimeMessageEntry[]`, and must not write projected model messages back into history.

**User confirmation gate:** After MCS1.7 completes tests + prompt-trajectory + code review, stop and wait for user confirmation to enter MCS2.

### Checklist

- [x] Delete the public `entryToModelInputMessage`, and fold the fallback render into private logic inside `provider-request-messages.ts`.
- [x] Delete the side-path provider render APIs `MessageHistory.toModelMessages()` / `getCacheableMessages()` / `getIncrementalMessages()`.
- [x] All provider-visible request message generation goes uniformly through `buildProviderRequestMessages(...)`.
- [x] microcompact becomes runtime-entry aware: both input and output are `RuntimeMessageEntry[]`, and when cleaning tool result content the attachment source metadata is kept.
- [x] If the compact token / enough-history judgment needs model messages, it may only use the read-only projection of the canonical builder, and must not write back to history.
- [x] Tests no longer assert provider-visible behavior through `toModelMessages()`; they use `toRuntimeEntries()` or `buildProviderRequestMessages(...)` instead.

### Task MCS1.7.1: Lock API Boundary with RED Tests

**Files:**

- Modify: `apps/spark-cli/packages/core/tests/message-history.test.ts`
- Modify: `apps/spark-cli/packages/core/tests/microcompact.test.ts`

- [x] **Step 1: Write RED tests**

Add tests proving:

- `MessageHistory` no longer exposes model-message render helpers (`toModelMessages`, `getCacheableMessages`, `getIncrementalMessages`).
- runtime-entry microcompact keeps structured attachment entries intact while clearing old tool result content.

- [x] **Step 2: Run focused tests**

Expected: FAIL before implementation because old APIs still exist and microcompact only accepts projected model messages.

### Task MCS1.7.2: Move Fallback Render into Canonical Builder

**Files:**

- Modify: `apps/spark-cli/packages/core/src/agent/message-history.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/helpers/provider-request-messages.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/helpers/conversation.ts`
- Modify: affected tests.

- [x] **Step 1: Remove public render APIs**

Keep `MessageHistory` focused on runtime entries: `init`, `addUser`, `addAttachment`, `addAssistant`, `addToolResult`, `toRuntimeEntries`, `replaceMessages`, cache stats/reset.

- [x] **Step 2: Add private projected-entry renderer inside provider builder**

`buildProviderRequestMessages(...)` remains the only final provider-visible renderer and owns fallback user `<system-reminder>` wrapping.

- [x] **Step 3: Migrate tests**

Tests that need provider-visible output call `buildProviderRequestMessages({ entries: history.toRuntimeEntries() })`.

### Task MCS1.7.3: Runtime-entry-aware Compact/Microcompact

**Files:**

- Modify: `apps/spark-cli/packages/core/src/runtime/methods/microcompact.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/compact.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/helpers/compact.ts`
- Test: compact/microcompact focused suites.

- [x] **Step 1: Add runtime-entry microcompact adapter**

Use canonical projection only for token estimates; keep mutation on cloned `RuntimeMessageEntry[]`.

- [x] **Step 2: Replace compact read-only `toModelMessages()` calls**

Use `buildProviderRequestMessages({ entries: this.messageHistory.toRuntimeEntries(), applyCacheControl: false }).messages`.

- [x] **Step 3: Replace compact helper role checks**

Use runtime-entry role helpers instead of rendering entries just to inspect role.

- [x] **Step 4: Run focused tests + prompt-trajectory**

Expected: provider-visible request body matches MCS1.6; no non-incremental trajectory; microcompact no longer destroys attachment source metadata.

## Phase MCS2: Prompt Attachment / Read-file Synthetic Context Projection

**Phase goal:** Split the plain-text attachment/read-file synthetic context that Spark generates itself out of the real user `content[]`, and convert it in the provider body into a `role: "system"` message after the user prompt.

**User confirmation gate:** After MCS2 completes tests + prompt-trajectory + code review, stop and wait for user confirmation to enter MCS3.

### Checklist

- [x] Do not use a generic `<system-reminder>` tag to judge real user input.
- [x] A plain-text Read-like attachment reminder is converted to `role: "system"`.
- [x] The real user prompt, images, local_ref and URL/resource text stay provider-visible.
- [x] A source-less inline text attachment is also split into a raw `prompt_attachment` entry from the new live/hydrate main path; the old persisted content-block shape stays compatible.
- [x] If a stock session/replay only has the old content block shape, it can still be sent normally without crashing.

### Task MCS2.1: Introduce runtime entry builder for user turn content

**Files:**

- Modify: `apps/spark-cli/packages/core/src/runtime/helpers/conversation.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/methods/turn.ts`
- Test: `apps/spark-cli/packages/core/tests/prompt-attachments.test.ts`

- [x] **Step 1: Write failing tests**

Add tests for a text file attachment:

```ts
const entries = buildRuntimeUserEntriesFromTurn("Summarize notes.", [textFileAttachment]);

expect(entries).toEqual([
  {
    message: { role: "user", content: "Summarize notes." },
    metadata: { source: "real_user" },
  },
  {
    kind: "attachment",
    source: "prompt_attachment",
    body: "Called the Read tool ...",
  },
]);
```

For pasted images:

```ts
expect(entries[0]!.message.content).toEqual([
  { type: "text", text: "Describe screenshot." },
  { type: "image", mediaType: "image/png", dataUrl: "data:image/png;base64,..." },
]);
expect(entries).toHaveLength(1);
```

- [x] **Step 2: Run failing tests**

Run:

```bash
pnpm --filter @spark/core exec vitest run tests/prompt-attachments.test.ts
```

Expected: FAIL because helper does not exist and attachment reminder is embedded in real user content.

- [x] **Step 3: Implement helper without changing persistence schema**

Add a helper that returns runtime entries for in-memory provider history. Build from `ResolvedTurnAttachment[]` directly instead of parsing the final `content[]`, so generated prompt attachment reminders carry `prompt_attachment` metadata from the source boundary.

Implemented shape:

- `buildRuntimeUserEntriesFromTurn(...)` returns one real-user message entry plus zero or more `systemReminderAttachmentEntry("prompt_attachment", rawBody)` entries.
- `prompt_attachment` raw bodies come from `buildPromptAttachmentReminderBodies(...)`; wrapping happens only in final provider projection fallback/legacy paths.
- `buildUserContentFromTurn(...)` remains a compatibility helper for existing persistence/model-only paths and keeps old provider-visible user content shape when called directly.

For hydrate/replay paths that only have old persisted `content[]` without attachment source metadata, do not block the main implementation. Add a narrow fallback only for exact Spark-generated prompt attachment text if tests reveal a real regression. The fallback must not classify arbitrary user text solely because it starts with `<system-reminder>`.

- [x] **Step 4: Wire regular turn in-memory history**

In `executeTurn(...)`, replace:

```ts
this.messageHistory.addUser(userContent, realUserRuntimeMetadata());
```

with explicit addition of entries from `buildRuntimeUserEntriesFromTurn(...)`. If `MessageHistory` lacks a bulk append API, add a narrow `addEntries(entries)` method or append via existing `addUser(...)` calls while preserving metadata.

Do not change `persistUserPrompt(...)`; persistent session store should still store user prompt and attachments as before.

- [x] **Step 5: Run focused tests**

Run:

```bash
pnpm --filter @spark/core exec vitest run tests/prompt-attachments.test.ts tests/runtime-trace.test.ts
```

Expected: PASS.

### Task MCS2.2: Project `prompt_attachment` entry to system

**Files:**

- Modify: `apps/spark-cli/packages/core/src/system-reminder/source.ts`
- Modify: `apps/spark-cli/packages/core/src/runtime/helpers/provider-request-messages.ts`
- Test: `apps/spark-cli/packages/core/tests/provider-request-messages.test.ts`

- [x] **Step 1: Add `prompt_attachment` to candidate tests**

Update source helper test:

```ts
expect(isMidConversationSystemSource("prompt_attachment")).toBe(true);
```

Add provider projection test:

```ts
const entries = [
  entry(user("Summarize notes."), "real_user"),
  entry(
    user("<system-reminder>\nCalled the Read tool with the following input: {\"file_path\":\"notes.md\"}\n</system-reminder>"),
    "prompt_attachment",
  ),
];

const result = buildProviderRequestMessages({ entries });

expect(result.messages).toEqual([
  { role: "user", content: "Summarize notes." },
  {
    role: "system",
    content: "Called the Read tool with the following input: {\"file_path\":\"notes.md\"}",
  },
]);
```

- [x] **Step 2: Run failing tests**

Run:

```bash
pnpm --filter @spark/core exec vitest run tests/system-reminder-source.test.ts tests/provider-request-messages.test.ts
```

Expected: FAIL until `prompt_attachment` candidate is enabled.

- [x] **Step 3: Enable candidate**

Add `"prompt_attachment"` to `MID_CONVERSATION_SYSTEM_SOURCES`.

- [x] **Step 4: Run tests**

Run:

```bash
pnpm --filter @spark/core exec vitest run tests/system-reminder-source.test.ts tests/provider-request-messages.test.ts tests/prompt-attachments.test.ts
```

Expected: PASS.

### MCS2 Prompt-trajectory E2E

Run a case with:

- real user prompt: `Summarize the attached notes and mention whether the URL is present.`
- text file attachment content
- URL/resource attachment if fixture supports it

Expected provider-visible shape:

```json
[
  {
    "role": "user",
    "content": [
      {
        "type": "text",
        "text": "Summarize the attached notes and mention whether the URL is present."
      },
      {
        "type": "text",
        "text": "[Resource: https://example.com/ref]"
      }
    ]
  },
  {
    "role": "system",
    "content": "Called the Read tool with the following input: {\"file_path\":\"notes.md\"}\n\nResult of calling the Read tool:\n..."
  }
]
```

If URL/resource remains inside the real user content, that is expected because URL/resource is not a synthetic attachment surface and Spark should not break it. The important part is that Read-like synthetic attachment context no longer appears as a user `<system-reminder>` block.

## Phase MCS3: Auxiliary Request Surface Audit

**Phase goal:** Confirm that the provider request surfaces outside the regular turn do not bypass the projection, especially compact, target completion verification, prompt enhance, session title and so on.

**User confirmation gate:** After MCS3 is complete, stop and report the remaining intentional gaps.

### Checklist

- [x] All paths that use `buildProviderRequestMessages(...)` get the same projection.
- [x] The paths that pass `historyEntriesToModelMessages(...)` or raw messages directly are audited; where necessary a projection is added, or the reason it is not needed is explained.
- [x] The session title sidecar is not affected.
- [x] If a compact active/manual request contains migrated sources, the final provider body is migrated too.
- [x] In target completion verification, `goal_completion_verification` is not migrated by mistake.

### Steps

- [x] **Step 1: Search the provider request construction**

Run:

```bash
rg -n "buildProviderRequestMessages|historyEntriesToModelMessages|runModelTextRequest\\(|messages:" apps/spark-cli/packages/core/src/runtime apps/spark-cli/packages/core/src/compact
```

Expected: lists the regular turn, compact, target verification, prompt enhance, session title and other paths.

- [x] **Step 2: Audit each path**

For each path, record:

| Path | Uses projection? | Should migrate mid-system? | Action |
| --- | --- | --- | --- |
| regular turn | yes | yes | covered by MCS1/MCS2 |
| compact active/manual | yes | yes if conversation history includes candidate sources | covered by `buildCompactSummaryRequestMessages(...)` / active compact projection |
| target completion verification | yes | history attachments yes; verifier prompt no | verifier prompt remains plain transient user entry; no `goal_completion_verification` source migration |
| session title | direct system prompt | no | no change |
| prompt enhance | direct short request | no | no conversation runtime attachment source; no change |

- [x] **Step 3: Add targeted regression tests**

Add tests only for paths that can carry migrated sources. Do not over-test auxiliary requests that never include these sources.

Run:

```bash
pnpm --filter @spark/core exec vitest run tests/compact-active.test.ts tests/runtime-tool-loop.test.ts tests/provider-request-messages.test.ts
```

Expected: PASS or adjust command to exact existing test files discovered in Step 1.

## Phase MCS4: Docs + Status Update

**Phase goal:** Update this plan's status, and make clear which sources have completed the projection and which are a deliberate gap/postponed.

### Checklist

- [x] Update the status of `skills_listing`, `todo_reminder`, `output_style`, `date_change`, `plan_mode_exit` and `prompt_attachment` in this plan.
- [x] Mark the completed items as completed, and list separately the items that a future feature can extend.
- [x] Add a brief to the worklog aggregated by day, without adding a fragmented action part.
- [x] Record the final prompt-trajectory out path in the plan.

### Steps

- [x] **Step 1: Update plan status**

Expected wording:

```md
Under the first-party Opus 4.8 / mid-conversation-system enabled assumption, Spark has projected the source-aware meta reminders to `messages[].role = "system"` at the provider request projection stage. The request-level userContext/currentDate/user instructions still stay as a user `<system-reminder>`, which is an intentionally kept shape.
```

- [x] **Step 2: Update worklog**

Append/update the current day section with one compact paragraph:

```md
- Mid-conversation system projection: without changing the provider header, project the provider-visible meta reminders such as skills/todo/output/date/plan-exit/prompt attachment from a user `<system-reminder>` to a mid-history `role: system`; the request-level userContext and the unconfirmed surfaces stay as they are.
```

- [x] **Step 3: Run docs diff check**

Run:

```bash
git diff -- apps/spark-cli/docs/plan/trajectory apps/spark-cli/worklogs/trajectory-align-log.md
```

Expected: only the docs related to this feature change.

## Final Verification

Before asking for user review, run:

```bash
pnpm --filter @spark/core exec vitest run tests/system-reminder-source.test.ts tests/provider-request-messages.test.ts tests/prompt-attachments.test.ts tests/runtime-reminders.test.ts tests/runtime-trace.test.ts
pnpm --filter @spark/core typecheck
pnpm --filter @spark/core lint
```

Then run prompt-trajectory e2e cases and place outputs under:

```text
apps/spark-cli/out/mid-conversation-system-projection-<timestamp>/
```

Final provider-visible acceptance checklist:

- [x] `skills_listing` appears as `role: "system"` after the first real user prompt.
- [x] request-level `context_prefix` remains user `<system-reminder>`.
- [x] `todo_reminder` appears as `role: "system"` and no longer includes `<system-reminder>`.
- [x] `output_style` appears as `role: "system"` when active and no longer includes `<system-reminder>`.
- [x] `date_change` appears as `role: "system"` on follow-up after local date changes and no longer includes `<system-reminder>`.
- [x] `plan_mode_exit` appears as `role: "system"` when triggered and no longer includes `<system-reminder>`.
- [x] text-file `prompt_attachment` / Read synthetic context appears as `role: "system"` after the real user prompt.
- [x] URL/resource and non-text attachments are not broken or dropped.
- [x] cache-control is on the final last non-system message.
- [x] provider body contains no `runtimeMessage`, `metadata.source`, or internal projection markers.
- [x] no Anthropic beta/header logic was added.

## Execution Notes

Fill this section during implementation:

| Phase | Tests | Prompt-trajectory output | Review result |
| --- | --- | --- | --- |
| MCS0 | `node node_modules/.pnpm/vitest@4.1.5_@opentelemetry+api@1.9.1_@types+node@24.12.3_@vitest+coverage-v8@4.1.5_vit_ab68c939272bc583e30e7d15e0f45a30/node_modules/vitest/vitest.mjs run packages/core/tests/provider-request-messages.test.ts packages/core/tests/prompt-attachments.test.ts packages/core/tests/runtime-reminders.test.ts` PASS: 3 files / 31 tests. `pnpm --filter @spark/core ... vitest` currently fails because the local `node_modules/.bin/vitest` points to a missing package, and the dependencies are not installed. `runtime-reminders.test.ts` covers the todo reminder cadence/copy; prompt-trajectory does not force a 10-turn TodoWrite cadence for now. | `apps/spark-cli/out/mid-conversation-system-projection-mcs0/sr9-runtime/trajectories/0001.anthropic_request_body.json`; `apps/spark-cli/out/mid-conversation-system-projection-mcs0/sr12-attachments/trajectories/0001.anthropic_request_body.json`. The temporary mock fixtures are in `apps/spark-cli/out/mid-conversation-system-projection-mcs0/fixtures/`, used only as baseline evidence. | Current baseline: in the Anthropic derived body, `skills_listing` / `currentDate` / `plan_mode active` / `output_style` are still user `<system-reminder>` content; in the follow-up, `output_style` is before the real follow-up prompt; the Read call/result of the text file attachment is still inside the real user `content[]`, and the URL resource is not broken. MCS0 does not change implementation code, and waits to enter MCS1. |
| MCS1 | RED/GREEN: `system-reminder-source.test.ts` failed on missing helpers, then PASS 12 tests; `provider-request-messages.test.ts` failed on user-wrapped candidates and delayed-prefix/current-turn anchor bug, then PASS 13 tests; `runtime-reminders.test.ts` + `runtime-trace.test.ts` PASS 33 tests. Final focused set: `node node_modules/.pnpm/vitest@4.1.5_@opentelemetry+api@1.9.1_@types+node@24.12.3_@vitest+coverage-v8@4.1.5_vit_ab68c939272bc583e30e7d15e0f45a30/node_modules/vitest/vitest.mjs run packages/core/tests/system-reminder-source.test.ts packages/core/tests/provider-request-messages.test.ts packages/core/tests/runtime-reminders.test.ts packages/core/tests/runtime-trace.test.ts` PASS: 4 files / 58 tests. Build/typecheck: `node node_modules/typescript/lib/tsc.js -p apps/spark-cli/packages/core/tsconfig.json` PASS. `pnpm --filter @spark/core lint` failed because local package bin could not resolve `oxlint`; direct root oxlint also matched 0 files under current ignore/path rules. | `apps/spark-cli/out/mid-conversation-system-projection-mcs1/sr9-runtime/trajectories/0001.openai_request_body.json`; `apps/spark-cli/out/mid-conversation-system-projection-mcs1/sr12-attachments/trajectories/0001.openai_request_body.json`; `apps/spark-cli/out/mid-conversation-system-projection-mcs1/todo-reminder-cadence/trajectories/0001.openai_request_body.json`. Temporary MCS1 todo fixture is under `apps/spark-cli/out/mid-conversation-system-projection-mcs1/fixtures/`. | `skills_listing`, `output_style` and `todo_reminder` are all `role: "system"` in the mock provider body and do not contain `<system-reminder>`; `context_prefix` / `runtime_mode` still stay as a user `<system-reminder>`; the Read attachment synthetic context within the MCS2 scope is still in the user `content[]`, and the URL resource stays visible; the provider body does not leak `runtimeMessage` / descriptor fields. |
| MCS1.5 | RED/GREEN: `message-history.test.ts` failed on missing `addAttachment`, then PASS 4 tests; `runtime-reminders.test.ts` failed on missing raw body builders, then PASS 16 tests. Final focused set: `node node_modules/.pnpm/vitest@4.1.5_@opentelemetry+api@1.9.1_@types+node@24.12.3_@vitest+coverage-v8@4.1.5_vit_ab68c939272bc583e30e7d15e0f45a30/node_modules/vitest/vitest.mjs run packages/core/tests/message-history.test.ts packages/core/tests/provider-request-messages.test.ts packages/core/tests/runtime-reminders.test.ts packages/core/tests/runtime-trace.test.ts packages/core/tests/system-reminder-source.test.ts` PASS: 5 files / 64 tests. `runtime-tool-loop.test.ts` PASS: 59 tests. Core typecheck: `node node_modules/typescript/lib/tsc.js -p apps/spark-cli/packages/core/tsconfig.json --noEmit` PASS. | `apps/spark-cli/tools/prompt-trajectory/out/mid-conversation-system-mcs15/system-reminder-sr9-runtime/trajectories/0001.openai_request_body.json`; no `*-non-incremental-change*` files. Because prompt-trajectory loads `@spark/core/dist`, e2e used direct `node ../../node_modules/typescript/lib/tsc.js -p packages/core/tsconfig.json` to refresh core dist; recursive pnpm build remains blocked by missing package-script `tsc` shim. | `skills_listing` and both `output_style` entries are `role: "system"` raw body; `runtime_mode` and request-level `context_prefix` remain user `<system-reminder>`; provider body does not leak `kind` / `metadata.source` / runtime descriptor fields. `todo_reminder` and `date_change` producer/body/projector paths are covered by focused tests; SR9 fixture does not naturally trigger them. |
| MCS1.6 | RED/GREEN: `runtime-reminders.test.ts` failed on unsafe raw rewind body containing literal system-reminder tags, then PASS after shared body sanitization; focused set `runtime-reminders.test.ts` / `read-session-context-tool.test.ts` / `message-history.test.ts` / `session-history-hydrator.test.ts` PASS: 4 files / 44 tests. Wider set `runtime-tool-loop.test.ts` / `runtime-trace.test.ts` / `provider-request-messages.test.ts` / `system-reminder-source.test.ts` / `subagent-explore.test.ts` PASS: 5 files / 112 tests. Core typecheck: `node ../../node_modules/typescript/lib/tsc.js -p packages/core/tsconfig.json --noEmit` PASS. `git diff --check` PASS. `pnpm --filter @spark/core lint` still fails because package script cannot resolve `oxlint`; direct `../../node_modules/oxlint/bin/oxlint packages/core/src` matches 0 files under current ignore/path rules. | `apps/spark-cli/tools/prompt-trajectory/out/mid-conversation-system-mcs16/system-reminder-sr9-runtime/trajectories/0001.openai_request_body.json`; no `*non-incremental*` files. Core dist refreshed with `node ../../node_modules/typescript/lib/tsc.js -p packages/core/tsconfig.json` before recording. | Standalone producer injection points now add raw attachment entries for `context_prefix`、`runtime_mode`、`hook_context`、`relevant_memory`、`referenced_session_context`、`model_anomaly`、`resume_todo_state`、`resume_goal_state`、`rewind_notice`、`task_status`、`queued_system_notification`; `prompt_attachment` remains MCS2. Provider body shape stays stable: `context_prefix` / `runtime_mode` remain user `<system-reminder>` fallback, `skills_listing` / `output_style` remain raw `role: "system"`, and request body does not leak `runtimeMessage` / `kind` / system-reminder source metadata. |
| MCS1.7 | RED/GREEN: `message-history.test.ts` failed while `toModelMessages` / `getCacheableMessages` / `getIncrementalMessages` still existed; `microcompact.test.ts` failed while runtime-entry microcompact helper did not exist. After implementation, focused set `message-history.test.ts` / `microcompact.test.ts` / `session-history-hydrator.test.ts` / `session-history-rewind.test.ts` PASS: 4 files / 32 tests. Wider set `message-history.test.ts` / `microcompact.test.ts` / `session-history-hydrator.test.ts` / `session-history-rewind.test.ts` / `provider-request-messages.test.ts` / `runtime-reminders.test.ts` / `runtime-trace.test.ts` / `runtime-tool-loop.test.ts` / `runtime-compact.test.ts` / `system-reminder-source.test.ts` / `subagent-explore.test.ts` PASS: 11 files / 186 tests. Core typecheck and dist build PASS with `node ../../node_modules/typescript/lib/tsc.js -p packages/core/tsconfig.json`. `git diff --check` PASS. `pnpm --filter @spark/core lint` still fails because package script cannot resolve `oxlint`; direct `../../node_modules/oxlint/bin/oxlint packages/core/src` matches 0 files under current ignore/path rules. | `apps/spark-cli/tools/prompt-trajectory/out/mid-conversation-system-mcs17/system-reminder-sr9-runtime/trajectories/0001.openai_request_body.json`; no `*non-incremental*` files. | `MessageHistory` no longer exposes provider-visible render helpers; public `entryToModelInputMessage` and `historyEntriesToModelMessages` are removed. Final provider-visible messages are generated only by `buildProviderRequestMessages(...)`. Microcompact now writes back `RuntimeMessageEntry[]` and preserves attachment source metadata while clearing old tool results. Provider body shape stays stable against MCS1.6: `context_prefix` / `runtime_mode` remain user `<system-reminder>` fallback, `skills_listing` / `output_style` remain raw `role: "system"`, and runtime metadata does not leak. |
| MCS1.7 follow-up | TDD RED: `session-history-hydrator.test.ts` failed while persisted `task_status` / `queued_system_notification` synthetic text still hydrated into attachment entries. GREEN: `provider-request-messages.test.ts` / `session-history-hydrator.test.ts` PASS: 2 files / 35 tests. Wider focused set `message-history.test.ts` / `provider-request-messages.test.ts` / `session-history-hydrator.test.ts` / `runtime-reminders.test.ts` / `runtime-trace.test.ts` / `runtime-tool-loop.test.ts` / `system-reminder-source.test.ts` / `subagent-explore.test.ts` PASS: 8 files / 154 tests. Core typecheck PASS with `node ../../node_modules/typescript/lib/tsc.js -p packages/core/tsconfig.json --noEmit`; dist refresh PASS with `node ../../node_modules/typescript/lib/tsc.js -p packages/core/tsconfig.json`; `git diff --check` PASS. `pnpm --filter @spark/core lint` still fails because package script cannot resolve `oxlint`. | `apps/spark-cli/tools/prompt-trajectory/out/mid-conversation-system-no-hydrate-bridge/system-reminder-sr9-runtime/trajectories/0001.openai_request_body.json`; no `*non-incremental*` files. Direct `tsx` path was used because package script could not resolve local `tsx` bin. | Latest decision: hydrate/replay does not bridge old synthetic user system-reminder text into runtime attachment entries and provider projection does not exact-unwrap legacy message entries into mid-conversation system. Only new runtime attachment entries participate in mid-system projection; old session data keeps role:user shape. |
| MCS1.7 context-builder cleanup | TDD RED: `context-builder.test.ts` / `message-history.test.ts` failed while `ContextBuilder` still exposed meta-user context through wrapped user messages. GREEN focused set `context-builder.test.ts` / `message-history.test.ts` / `skill-tool.test.ts` PASS: 3 files / 33 tests. Wider focused set `message-history.test.ts` / `context-builder.test.ts` / `skill-tool.test.ts` / `provider-request-messages.test.ts` / `runtime-reminders.test.ts` / `runtime-trace.test.ts` / `runtime-tool-loop.test.ts` / `session-history-hydrator.test.ts` / `subagent-explore.test.ts` PASS: 9 files / 170 tests. Core typecheck and dist refresh PASS with `node ../../node_modules/typescript/lib/tsc.js -p packages/core/tsconfig.json`; `git diff --check` PASS. `pnpm --filter @spark/core lint` still fails because package script cannot resolve `oxlint`. | `apps/spark-cli/tools/prompt-trajectory/out/mid-conversation-system-context-builder-raw-attachments/system-reminder-sr9-runtime/trajectories/0001.openai_request_body.json`; no `*non-incremental*` files. | `ContextBuilder` now returns `systemMessages` plus raw `metaUserAttachments`; runtime converts those attachments with `systemReminderAttachmentEntry(...)`. This removes the old context-prefix metadata shift and prevents builder-level wrapped reminder producers from becoming a parallel projection path. Provider body shape stays expected: `context_prefix` remains user `<system-reminder>`, while `skills_listing` / `output_style` remain `role: "system"`. |
| MCS1.8 source expansion + generic adjacent user merge | TDD RED: `provider-request-messages.test.ts` / `system-reminder-source.test.ts` failed while MCS source set still excluded `runtime_mode`/hook/memory/history/meta-event sources and adjacent user merge only ran on fallback. GREEN focused set `provider-request-messages.test.ts` / `system-reminder-source.test.ts` PASS: 2 files / 31 tests. Wider focused set `provider-request-messages.test.ts` / `system-reminder-source.test.ts` / `message-history.test.ts` / `context-builder.test.ts` / `runtime-reminders.test.ts` / `runtime-trace.test.ts` / `microcompact.test.ts` / `session-history-hydrator.test.ts` PASS: 8 files / 117 tests. Core typecheck PASS with `node /Users/dev/Desktop/Z/z-code/apps/spark-cli/node_modules/.pnpm/typescript@6.0.3/node_modules/typescript/bin/tsc --noEmit -p packages/core/tsconfig.json`; dist refresh PASS with the same TypeScript entry without `--noEmit`; `git diff --check` PASS. | `apps/spark-cli/tools/prompt-trajectory/out/mcs-expanded-sources-adjacent-merge-single/test20260618-030559/system-reminder-sr9-runtime/trajectories/0001.openai_request_body.json`; no `*non-incremental*` files. | `context_prefix` remains merged into the current user message as user `<system-reminder>`; `skills_listing`、`runtime_mode`、`output_style` project as `role: "system"` after the first user prompt; final projection now always merges adjacent user messages. |
| MCS2 | RED/GREEN: `prompt-attachments.test.ts` failed while `buildRuntimeUserEntriesFromTurn(...)` did not exist, then PASS after adding source-owned runtime entries; follow-up RED/GREEN covered source-less inline text live turn and hydrate drift. Focused set `provider-request-messages.test.ts` / `prompt-attachments.test.ts` / `runtime-persistence.test.ts` PASS: 3 files / 57 tests; `prompt-attachments.test.ts` / `session-history-hydrator.test.ts` / `runtime-persistence.test.ts` PASS after the source-less fix: 3 files / 55 tests. Additional focused set `provider-request-messages.test.ts` / `prompt-attachments.test.ts` / `system-reminder-source.test.ts` and runtime reminder/trace/persistence sets pass in this phase. Core dist refreshed with `node ../../node_modules/typescript/lib/tsc.js -p packages/core/tsconfig.json` before recording. | `apps/spark-cli/out/mid-conversation-system-mcs2-20260619-015308/sr12-attachments/trajectories/0001.openai_request_body.json`; `apps/spark-cli/out/mid-conversation-system-mcs2-20260619-015308/sr12-attachments/trajectories/0001.anthropic_request_body.json`; no `*non-incremental*` or diff artifact files. | New regular turns and session hydrate split Read-like text file attachments and source-less inline text attachments into raw `prompt_attachment` attachment entries. Final provider-visible shape: real user message keeps prompt + URL/resource placeholder, followed by `role: "system"` attachment context without `<system-reminder>` wrapper. Pasted inline images remain in the real user entry; legacy/persisted old content-block shape is not upgraded and remains compatible. |
| MCS3 | Focused set `../../node_modules/.bin/vitest run --config vitest.config.ts packages/core/tests/system-reminder-source.test.ts packages/core/tests/provider-request-messages.test.ts packages/core/tests/prompt-attachments.test.ts packages/core/tests/runtime-reminders.test.ts packages/core/tests/runtime-trace.test.ts packages/core/tests/runtime-persistence.test.ts packages/core/tests/session-history-hydrator.test.ts` PASS: 7 files / 123 tests. Core typecheck `../../node_modules/.bin/tsc -p packages/core/tsconfig.json --noEmit` PASS. `git diff --check` PASS. Recursive `pnpm --filter @spark/bootstrap^... build` remains blocked by local package-script `tsc` resolution under Node v25.6.0, so core dist was refreshed directly with `../../node_modules/.bin/tsc -p packages/core/tsconfig.json` before prompt-trajectory. | `apps/spark-cli/out/mid-conversation-system-mcs3-audit/sr12-attachments/trajectories/0001.anthropic_request_body.json`; no `*non-incremental*` files. | Auxiliary request audit complete. The regular turn, compact active/manual, compact helper and target completion verification all go through `buildProviderRequestMessages(...)`; the session title sidecar and prompt enhance are independent short requests, and do not carry runtime attachment entries. Added a compact migrated-source regression and a target verifier plain-user regression; this phase needs no production logic change. The SR12 trajectory confirms the Read-like attachment context is in the Anthropic `system[]`, and the real user content keeps the currentDate, the user prompt and the URL resource. |
| MCS4 | Docs-only phase; no production code changed after MCS3. Final focused set `../../node_modules/.bin/vitest run --config vitest.config.ts packages/core/tests/system-reminder-source.test.ts packages/core/tests/provider-request-messages.test.ts packages/core/tests/prompt-attachments.test.ts packages/core/tests/runtime-reminders.test.ts packages/core/tests/runtime-trace.test.ts packages/core/tests/runtime-persistence.test.ts packages/core/tests/session-history-hydrator.test.ts` PASS: 7 files / 123 tests. Core typecheck `../../node_modules/.bin/tsc -p packages/core/tsconfig.json --noEmit` PASS. `git diff --check` PASS. | Final evidence remains `apps/spark-cli/out/mid-conversation-system-mcs3-audit/sr12-attachments/trajectories/0001.anthropic_request_body.json`; no `*non-incremental*` files. | Updated system trajectory diff、system-reminder report、overall prompt assembly Active/Future/Readiness tables, and worklog to the first-party Opus 4.8 / MCS enabled status. `P-27` moved out of Active into current-scope-resolved / future feature gaps; current active MCS surfaces are documented as `role: "system"` / Anthropic `system[]`, while request-level `context_prefix` remains user `<system-reminder>`. |
| MCS-FU1 | TDD RED: `prompt-attachments.test.ts` failed while legacy `buildUserContentFromTurn(...)` still emitted `[Attached text/plain: missing.md]` for text file read failure. GREEN focused set `../../node_modules/.bin/vitest run --config vitest.config.ts packages/core/tests/prompt-attachments.test.ts packages/core/tests/provider-request-messages.test.ts` PASS: 2 files / 32 tests. | No prompt-trajectory run needed; this is a focused legacy helper regression and the runtime entry path was already source-aware. | A file attachment that fails read/validation is dropped from the attachment list instead of becoming a provider-visible placeholder. Spark now applies this to failed text file placeholders while preserving image placeholders, URL/resource links, local_ref file references, and source-less inline text attachment reminders. |
| MCS-FU2 | Adapter MCS/provider-body focused set PASS: 3 files / 34 tests; prompt-trajectory tool unit set PASS; fixture JSON and the final provider-body machine assertions PASS. | `apps/spark-cli/out/mid-conversation-system-fixture-fix-ucUXfD/sr11/trajectories/0004-non-incremental-change.openai_request_body.json`; `apps/spark-cli/out/mid-conversation-system-fixture-fix-ucUXfD/sr12/trajectories/0001.anthropic_request_body.json`. | SR11 uses the current `Async agent launched successfully.`, a fixed Explore that inherits the main model, and responds separately to the automatic notification continuation and the later user turn; SR12 uses Anthropic / `claude-opus-4-8-cc`, the `content` of the final `messages[].role === "system"` is a string, and the top-level `system[]`, the user content blocks and the URL resource are unchanged. |
