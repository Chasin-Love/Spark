# AskUserQuestion TUI plan

## Background

The `AskUserQuestion` contract, the core handler and the permission-broker-based TUI
interaction already exist. The current implementation can parse the `AskUserQuestion` input, show the question in the TUI, and supports
single choice, multiple choice, automatic Other text, Esc rejection, preview text display, preview annotation
backfill, a multi-question review tab and composer draft retention, and through `modifiedInput.answers`
lets the tool continue executing.

It is still not a complete recoverable user interaction subsystem:

- The interaction state is still bridged by `PermissionBrokerRequest` / the approval queue, lacking an independent
  user interaction pending state and session event projection.
- The pending prompt is mainly in-memory state, and session restore, SDK list/reply/reject and the plugin API
  do not yet have a unified interface.
- The Spark app-server already carries `AskUserQuestion` through the `forge.dev/elicitation/create` extension, but the official
  Spark app-server elicitation and the generic `UserInteractionPort` are still not consolidated.
- HTML preview already has fragment schema validation, and the TUI shows only plain text, without a sandbox
  or rich rendering.
- Multi-question navigation already supports `Tab`, `PageUp` / `PageDown`, the left/right arrow keys and number shortcuts;
  `Shift+Tab` is not yet implemented as independent reverse navigation.

The goal of this plan is to upgrade the existing MVP into a recoverable, auditable, agent-friendly user clarification TUI, rather than keep stuffing all capabilities into the generic permission popup.

## Current implementation status (2026-05-08)

Capabilities already landed:

- `packages/contracts/src/tools/ask-user-question.ts` provides the runtime schema, JSON
  Schema, answer schema, preview annotation schema, and markdown / HTML fragment
  preview validation.
- `packages/core/src/tool/handlers/ask-user-question.ts` registers the built-in tool, declares
  `requiresUserInteraction`, read-only, low risk, the `userInteraction` side effect scope,
  and accepts only input whose answers have been backfilled.
- `packages/tui/src/app-question-state.ts` / `packages/tui/src/app-model.ts` use an independent
  `QuestionPromptState` to carry the TUI's internal selection, Other buffer, review and annotation;
  it still resolves `modify` through the permission broker.
- `packages/tui/src/app-question-panel.tsx` renders the question panel, the review tab, the completed-state tab, plain text preview
  and multi-select state.
- `apps/spark-cli/packages/bootstrap/src/forge-protocol-entrypoint.ts` uses the `forge.dev/elicitation/create` extension for the Spark protocol client,
  and converts the elicitation answer and annotation back into `modifiedInput`.

Tests already covering:

- `packages/contracts/tests/ask-user-question.test.ts` covers the single-choice schema, duplicate questions, duplicate
  labels, forbidding the model from providing Other, an answer being required before execution, markdown preview, HTML preview fragments
  and rejection of unsafe HTML.
- `packages/tui/tests/tui.unit.test.ts` covers single-question Other, composer draft retention, preview
  annotation, multi-question review, multi-select Space, Other input and `Ctrl+U` clearing the Other buffer.
- `packages/bootstrap/tests/forge-protocol.test.ts` covers the Spark app-server `AskUserQuestion` going through the Spark elicitation
  extension and backfilling multi-question answers.

## Design points

Tools and permissions:

- `AskUserQuestion` is a special tool that is `shouldDefer`, `isReadOnly`, `isConcurrencySafe`, `requiresUserInteraction`.
- The tool's own `checkPermissions` returns ask, but the UI semantics are answering a question, not approving a dangerous operation.
- When the user is not in the TUI under remote channel mode the tool is disabled, to avoid the session hanging with nobody responding; the tool is exposed only in allowed collaboration modes, and returns a clear unavailable message when unavailable.
- Plan approval and clarification are strictly separated, to avoid using AskUserQuestion to ask "whether to execute the plan".

Suspension and events:

- When asking, the session emits a request event and the active turn suspends waiting for the answer; the pending user input is stored in the turn state, and no extra continuation is started before the user answers.
- An independent service manages `ask/list/reply/reject`, and the pending request waits with a Deferred; the TUI, HTTP API and plugin API are synchronized through asked/replied/rejected events.
- The API exposes list/reply/reject, suitable for SDK, remote UI, plugin and automation takeover.

Interaction and output:

- The TUI shows the question prompt and the permission prompt separately, and disables ordinary input while a permission prompt exists.
- One question is shown at a time, Enter advances, and the last one submits; PageUp/PageDown supports multi-question navigation; multiple questions use tab + confirm review; a single-question single choice can be answered directly and closed.
- Single choice supports an option `preview`, and when there is a preview it switches to the option list + preview panel.
- "Other" is provided automatically by the client, and the model must not add it itself.
- The output serializes the answer, the selected preview and the user notes together for the model.

## Design goals

1. `AskUserQuestion` is a user clarification interaction, not an ordinary permission approval.
2. The pending prompt must be a session/turn state object, carrying `traceId`, `turnId`, `toolCallId`, `requestId`.
3. The TUI, SDK and remote channel use the same reply/reject/cancel semantics.
4. yolo/automatic permission mode cannot bypass user interaction; a non-interactive entry must fail closed or be disabled in the tool registry.
5. The TUI should prioritize low friction: single-question single choice is the fastest to answer, and multi-question/multi-select provides review.
6. Preview and annotation are kept as contract capabilities; the MVP can render text first, and rich rendering comes later.
7. When AskUserQuestion appears it takes over the original composer/input area; the ordinary user input box is hidden or disabled, but the user's existing draft must be kept, and restored after the question is answered.

## Recommended architecture

Add or complete a `UserInteractionPort`, and do not let the TUI depend directly on a permission special case:

```ts
interface UserInteractionPrompt {
  requestId: string;
  sessionId: SessionId;
  turnId?: TurnId;
  traceId: TraceId;
  toolCallId: ToolCallId;
  toolName: "AskUserQuestion";
  input: AskUserQuestionInput;
  requestedAt: Date;
}

interface UserInteractionResult {
  decision: "answer" | "reject" | "cancel";
  answers?: Record<string, string>;
  annotations?: Record<string, AskUserQuestionAnnotation>;
  reason?: string;
  resolvedAt?: Date;
}
```

The first stage can continue to be bridged by `PermissionBroker`, ensuring compatibility with the existing executor:

1. `PermissionService` recognizes `requiresUserInteraction` and always enters the interaction path.
2. `UserInteractionBroker` publishes `user_interaction_requested` and waits for answer/reject/cancel.
3. The bridge layer converts the answer into `PermissionBrokerResult { decision: "modify", modifiedInput }`.
4. After the executor later supports native user interaction, the permission bridge is removed.

Suggested new events:

- `user_interaction_requested`
- `user_interaction_answered`
- `user_interaction_rejected`
- `user_interaction_cancelled`

The projection stores `pendingUserInteractions`, used for session resume, SDK list and TUI redraw.

## TUI interaction spec

### Panel layout

- The permission prompt and the question prompt render separately, but share the action panel queue.
- The question prompt replaces the area where the bottom ordinary input box is, rather than being appended above the input box; at this time composer behaviors such as ordinary prompt submit, slash command, history recall and attachment paste are paused.
- When there are both a permission and a question, permission takes priority; the question stays pending.
- Single-question single choice: no review tab is shown, and it submits directly after selection.
- Multiple questions or multi-select: shows header tabs and a final Review/Submit tab.
- Each tab shows `header`; an answered tab uses a completed-state marker, and an unanswered one stays dim.

### Input focus model

AskUserQuestion has its own internal input box, mainly used for Other or later notes. It shares the same stdin/key event pipeline as the ordinary composer, but the semantics differ:

- The ordinary draft already in `screen.input` stays unchanged when entering the question prompt, and takes no part in answering the question.
- While the question prompt is active, all printable characters go to the question panel by default; only in the Other/notes input state are they written into the internal buffer.
- `Enter` in the internal input state accepts the current Other/notes, and does not send an ordinary prompt.
- `Esc` in the internal input state first exits the internal input state; `Esc` on the main question panel then rejects the whole question.
- After the question ends, the ordinary composer restores the original draft, cursor and attachment state, and the user can continue to type or send.
- If the turn is cancelled by `Ctrl-C`, the pending question and the internal input buffer are cleaned up, but the ordinary composer draft must not be cleared.

### Composer draft retention

This is a hard constraint when AskUserQuestion replaces the input box:

- The replacement only affects current rendering and input routing, and does not modify the existing `screen.input`, `draftAttachments`, or ordinary composer state other than the selection/slash command draft.
- If the user had already typed something before AskUserQuestion was triggered, for example `please keep this draft`, after the question panel closes the ordinary input box must keep showing the same content.
- The internal input buffer of Other/notes must not reuse `screen.input`, and must not overwrite `screen.input` when submitting the answer.
- Rejecting the question, answering the question, cancelling the turn, permission queue switching and TUI redraw must not clear the original draft.
- Only when the user actively submits, clears or edits while the ordinary composer is active is the original draft allowed to change.

### Keyboard

- `Up/Down` or `k/j`: move the option.
- Digits `1-5`: directly select the corresponding option or Other.
- Single choice: `Enter` selects the current item; if there is only one question it submits immediately, otherwise it moves to the next question.
- Multi-select: `Space` toggles the current item; `Enter` moves to the next question or Review; it can be submitted only after at least one answer.
- `Tab` / `Shift+Tab`: with multiple questions, switch between the question tabs and the Review tab.
- `PageUp/PageDown`: with multiple questions, previous question/next question.
- `o` or `Enter` after selecting Other: enter custom input.
- In Other input: `Enter` accepts, `Esc` cancels the input, `Ctrl+U` clears, `Backspace` deletes.
- `Esc` on the main panel: reject this question, and generate a user-visible declined result.
- `Ctrl-C`: cancel the current turn, and clean up the pending prompt through the abort signal.

### Other and annotations

- The UI always provides Other automatically, and the schema continues to forbid the model from explicitly adding an `Other` option.
- A single-choice Other is submitted as the only answer of that question.
- A multi-select Other counts as one answer item and takes part in comma joining.
- When an option with a `preview` is selected, `annotations[question].preview` is backfilled.
- A notes input can be added later, backfilling `annotations[question].notes`; the first version does not require it.

### Preview

MVP：

- Both markdown/html previews are first shown as a plain text box.
- For a single-choice question whose current option has a `preview`, the plain text
  preview of the current option is shown below the option list, and `annotations[question].preview` is backfilled when that option is submitted.
- A multiSelect question does not show a preview for now, and the schema/prompt continue to advise not using preview with multiSelect.

Later:

- markdown uses the existing terminal markdown renderer.
- HTML preview must first go through fragment validation, and then sandbox/fallback rendering is considered.

## Non-interactive and remote behavior

- Entries with `--prompt`, background tasks, no TTY, or no broker do not expose `AskUserQuestion` by default, or return `interaction_unavailable` on execution.
- If a remote channel cannot relay the question to the user, the tool should be disabled.
- SDK/HTTP/plugin entries should expose pending list/reply/reject, instead of letting the host process parse the permission prompt.
- A subagent does not allow `AskUserQuestion` by default, unless there is a parent-mediated interaction design in the future.

## Implementation phases

### Phase 0: lock the current state

- Add a set of snapshot tests of the current MVP, proving that single choice, multi-select, Other and Esc rejection work.
- State clearly that the existing `PermissionBroker` bridge is only a temporary path, and mark the migration target in the spec.

### Phase 1: add the interaction contract

- Add the user interaction request/result schema and event payload in contracts.
- The session projection adds `pendingUserInteractions`.
- core adds a user interaction broker, default deny/unavailable, supporting abort signal and timeout.
- The permission bridge stays compatible: answer -> `modify`, reject/cancel -> deny/error.

### Phase 2: complete the TUI prompt

- Split `QuestionPromptState` out of the approval state into an independent rendering model, or at least build a clear adapter.
- Add tab/review, multi-question jumping, number shortcuts, `j/k`, `PageUp/PageDown`.
- Keep the existing single-question fast path, to avoid making the most common scenario heavier.
- The TUI action panel handles only the head-of-queue interaction, and ordinary input is disabled while pending.

### Phase 3: preview and annotation

- Render the text preview panel.
- Record the preview annotation when selecting an option.
- Show an answer summary in the tool result and transcript, without flooding the screen with the whole large preview; the model content is still serialized per budget.

### Phase 4: recovery and external entries

- The session event log persists requested/answered/rejected/cancelled.
- After resume rebuild the pending prompt, and a cancelled prompt does not wait again.
- SDK/HTTP/plugin expose `listPendingUserInteractions`, `answerUserInteraction`, `rejectUserInteraction`.

### Phase 5: clean up permission coupling

- The executor natively supports defer/wait/continue of `requiresUserInteraction` tools.
- `AskUserQuestion` no longer depends on a permission decision to express the answer backfill.
- The permission UI serves only permissions, and the question UI serves only clarification.

## Test plan

Minimum test set:

- contract: 1-4 questions, 2-4 options, duplicate question, duplicate label, forbidding Other.
- core: execution fails when the `answers` field is missing; an explicit `answers: {}`, partial answers and full answers all execute successfully; reject/cancel does not execute the handler; yolo does not auto allow.
- broker: answer/reject/cancel/timeout/abort all clean up pending and keep trace information.
- TUI: single-choice quick submit; each question can be skipped and the last question allows submitting with `answers: {}`; multi-select Space toggle; Other input/cancel/clear; multi-question tab/review; Esc reject; Ctrl-C cancel; after AskUserQuestion ends, the composer draft that existed before entering is restored.
- preview: after selecting an option with a preview the annotation is backfilled; an over-long preview is shown truncated without losing the model budget rules.
- resume: after restoring the session the pending prompt can still be answered; an answered prompt is not shown again.
- non-interactive: with no TTY or no broker a structured unavailable is returned, with no hanging.

## Priority suggestion

Do Phase 0-2 first to get a usable and easily tested TUI; then do the preview of Phase 3. Phase 4-5 are architectural consolidation, strongly related to the value of the SDK/remote entries, and can be split into independent feature-level commits after the first version is usable.
