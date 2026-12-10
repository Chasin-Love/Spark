# AskUserQuestion Tool

For the TUI landing plan see [AskUserQuestion TUI plan](../tui-ask-user-question.md).

## Positioning

`AskUserQuestion` asks the user multiple-choice questions during execution, to clarify requirements, collect preferences or let the user make implementation decisions.

## Input contract

The `AskUserQuestion` input is a strict object:

| Field         | Type                        | Required | Description            |
| ------------- | --------------------------- | ---- | ---------------------- |
| `questions`   | `Question[]`                | Yes  | 1 to 4 questions       |
| `answers`     | `Record<string,string>`     | No   | User answers filled back by the permission component |
| `annotations` | `Record<string,Annotation>` | No   | The user's extra notes on a choice |
| `metadata`    | object                      | No   | Tracks the source, not shown to the user |

`Question`：

| Field         | Type               | Required | Description                        |
| ------------- | ------------------ | ---- | ---------------------------------- |
| `question`    | `string`           | Yes  | The complete question, should be clear and specific, ending with a question mark |
| `header`      | `string`           | Yes  | A very short chip/tag, at most 12 characters |
| `options`     | `QuestionOption[]` | Yes  | 2 to 4 options                     |
| `multiSelect` | `boolean`          | No   | Whether multiple selection is allowed, default `false` |

`QuestionOption`：

| Field         | Type     | Required | Description            |
| ------------- | -------- | ---- | ---------------------- |
| `label`       | `string` | Yes  | Display text of 1 to 5 words |
| `description` | `string` | Yes  | The meaning of the option or a note on the tradeoff |
| `preview`     | `string` | No   | Preview shown when the option is focused |

The input also has uniqueness constraints:

- The `question` text must be unique.
- Option labels within the same question must be unique.
- An `Other` option should not be provided; the UI provides it automatically.

## Output contract

Output:

| Field         | Type                    | Description                                  |
| ------------- | ----------------------- | -------------------------------------------- |
| `questions`   | `Question[]`            | The questions actually asked                 |
| `answers`     | `Record<string,string>` | User answers, the key is the question text, multi-select answers are comma-separated |
| `annotations` | optional record         | Option preview and user notes                |

The model-visible result becomes one sentence: the user has answered these questions, and execution can continue based on the answers. Each answer is serialized as `"question"="answer"`, and may carry a preview and notes.

`answers` expresses the answers the user actually gave, not a form-required constraint:

- When all are answered, it contains the keys of all questions.
- When partly answered, it contains only the answered questions, and unanswered questions are not written as empty strings.
- When the user submits on their own without answering any question, use an empty object `{}` so the model continues with the existing information.
- A completely missing `answers` field means the permission component has not finished the interaction, and the tool handler must not execute early.

## Behavior semantics

Core flow:

1. The model submits 1 to 4 questions and 2 to 4 options.
2. The tool's own `checkPermissions` always returns ask, and the permission UI carries the interaction.
3. The user selects any number of answers in the UI, may skip some or all questions, and may also enter Other or notes.
4. The permission component fills `answers` and `annotations` back into the updated input.
5. The tool `call` only passes back the questions and answers and does no external I/O.
6. The tool result enters the model context and the agent continues execution.

The tool is declared as:

- `shouldDefer: true`
- `isReadOnly: true`
- `isConcurrencySafe: true`
- `requiresUserInteraction: true`

Spark should make `requiresUserInteraction` a first-class capability of the scheduling layer: a non-interactive session, a remote channel or a background agent cannot simply get stuck waiting for the TUI.

## Prompt constraints

Spark provides `AskUserQuestion` with the full tool prompt semantics, not just a single line for the model
short description. The provider-visible tool description should consist of a short `description` plus `modelInstructions`
and, after projection, express at least:

- This is a tool that asks the user a question during execution.
- It can be used to collect user preferences or requirements, clarify ambiguity, get implementation decisions, and offer a choice of next directions.
- The user can always pick Other to enter custom text.
- Multi-select questions use `multiSelect: true`.
- Put the recommended option first and add `(Recommended)` after its label.
- In plan mode it may be used only to clarify requirements or choose a plan before the plan is finalized; plan approval should go through the dedicated plan
  approval flow/tool, and `AskUserQuestion` must not be used to ask "can the plan be executed".

Model usage rules:

- Use it to collect preferences, clarify ambiguity, get implementation decisions or give the user a choice of direction.
- The user can always pick Other to enter custom text.
- Put the recommended option first and add `(Recommended)` after its label.
- Set `multiSelect: true` for multi-select questions.
- In plan mode it may be used only to clarify requirements or choose a plan before the plan is finalized.
- Do not use it to ask whether the plan can be executed; plan approval should go through the dedicated plan approval tool.
- Do not refer to "this plan" when the user cannot see the plan yet.

Spark should keep plan approval and clarification separate, so AskUserQuestion is not abused as a generic confirm button.

## Preview constraints

A preview supports markdown or HTML, depending on the runtime configuration.

A markdown preview can be used for:

- ASCII sketches of a UI mockup.
- Code snippets.
- Diagram changes.
- Configuration examples.

An HTML preview can be used for:

- HTML mockup。
- Formatted code snippets.
- Visual comparisons or diagrams.

HTML preview validation:

- It must be a fragment, with no `<html>`, `<body>` or `<!DOCTYPE>`.
- It must not contain `<script>` or `<style>`.
- It must contain an HTML tag.

A preview suits only single-select questions, not simple preference questions or multiSelect questions.

Implementation check (2026-05-08): `packages/contracts/src/tools/ask-user-question.ts` already runs preview validation inside
`AskUserQuestionOptionSchema`. An ordinary markdown preview passes through as is; when an
HTML / doctype / comment shape is detected, the runtime schema requires it to be an HTML fragment, rejects
`<!DOCTYPE>`, `<html>`, `<body>`, `<script>`, `<style>`, and rejects a preview that has only an HTML comment and no
renderable tag. For the covering tests see `packages/contracts/tests/ask-user-question.test.ts`.

## Permission and session model

`AskUserQuestion` is essentially a user interaction tool, not a traditional permission request:

- Every question may be left unanswered. On desktop, option focus is used only for keyboard navigation, and an answer is written only by an explicit click, Space or Enter; clicking "Continue" or "Submit" directly means skipping the current question.
- A bot single-select menu must offer a separate "Skip" action; after skipping a middle question it continues to the next, skipping the last question submits the partial answers so far, and skipping all submits `{ answers: {} }`.

- `checkPermissions` returns `ask` to reuse the permission request UI.
- When the user refuses, an explicit rejected projection must be produced.
- When remote channel mode is enabled and the user is not in the TUI, this tool is disabled, to prevent the session from hanging with nobody responding.

Spark should implement it as a `UserInteractionPort`:

- Support three interaction carriers: TUI, SDK and remote channel.
- A pending prompt must be session state, recoverable, cancelable and auditable.
- Every question, option and answer must belong to the current `traceId` and `turnId`.
- A non-interactive environment should disable it directly or return a structured error, and must not wait forever.

## Validation and errors

Key failure paths:

- The number of questions is not 1 to 4.
- The number of options is not 2 to 4.
- A question is duplicated.
- An option label is duplicated.
- An HTML preview contains a full document, script, style, or has no HTML tag.
- A non-interactive environment cannot display the question.
- The user refuses to answer.
- The prompt is cancelled, or the pending prompt cannot be found on session resume.

These should be distinguished as schema error, preview validation error, interaction unavailable, user rejected and prompt cancelled.

## Spark design conclusions

`AskUserQuestion` is the "requirement clarification" interface in the NL-to-code process. It should not be just a permission popup:

- The contract layer defines the `QuestionSet`, `QuestionOption`, `UserAnswer` and `QuestionAnnotation` schemas.
- The core layer creates a pending interaction event.
- UI/SDK/channel fill answers back through an interaction adapter.
- Tool result serialization hands only an answer summary to the model.
- Plan approval, dangerous operation confirmation and ordinary preference choice need different capabilities and cannot all be stuffed into one ask tool.

## Current implementation check (2026-05-08)

The MVP main line already landed:

- The contract layer already exposes the `AskUserQuestion` runtime schema, JSON Schema, TypeScript
  types, answer validation and preview annotation schema.
- The core layer has registered the `AskUserQuestion` built-in tool, and projects `requiresUserInteraction`, read-only,
  low risk, the `userInteraction` side effect scope, timeout, cancellation, result budget
  and the runtime output schema onto the tool contract.
- The permission/runtime layer already recognizes `requiresUserInteraction` and does not execute it as an ordinary auto-allow
  tool; answers are still filled back through the `modify` result of the permission broker.
- The TUI layer already supports single select, multi select, automatic Other custom text, reject, cancel, plain-text preview,
  preview annotation fill-back, a multi-question review tab and composer draft retention.
- The Spark app-server layer already carries `AskUserQuestion` through the `forge.dev/elicitation/create` extension, and turns the
  elicitation response into `modifiedInput.answers` / `annotations`.
- The tool handler accepts only input where the permission component has already filled back the `answers` field; when the field is missing it returns a structured recoverable
  tool execution failure. `answers` may be complete, partial or an empty object, and no preference is faked for unanswered questions.

Architecture work not yet finished:

- The standalone `UserInteractionPort`, the `pendingUserInteractions` session projection and the
  requested/answered/rejected/cancelled events have not landed.
- Continuing to answer a pending question after session resume, and SDK/HTTP/plugin list/reply/reject,
  still follow in later phases.
- The TUI shows markdown/html previews as plain text only; a full HTML sandbox, rich rendering, image paste,
  special plan interview buttons and analytics events are not in the current MVP.

## MVP development scope

The first version lands the core interaction loop that is recoverable, auditable and cannot be bypassed by automatic permission modes:

- The contract layer exposes the runtime schema, JSON Schema and TypeScript types of `AskUserQuestion`.
- The core layer registers the `AskUserQuestion` built-in tool and projects it to the model.
- The permission/runtime layer recognizes `requiresUserInteraction`, and even in `yolo` mode it must enter the interaction broker and cannot be auto-allowed.
- The TUI layer supports single select, multi select, automatic Other custom text, reject, cancel, text preview, preview
  annotation and multi-question review.
- The tool handler accepts only input where the permission component has already filled back the `answers` field; when the field is missing it returns a structured failure.
  The user may submit complete, partial or empty answers, and the model handles unanswered questions with its best judgment.
- The markdown/html preview field passes through as a contract field; the first TUI version shows a text preview and does no rich rendering.

The first version does not yet implement image paste, special plan interview buttons, a full HTML preview sandbox or analytics events; these capabilities must extend step by step on the same `Question` / `Annotation` contract.

Minimum test set:

- Single select, multi select, Other.
- The 1 to 4 question boundary.
- The option count boundary.
- Duplicate questions and duplicate labels.
- Markdown preview and HTML preview validation.
- User rejection.
- Partial answers and zero answers.
- A non-interactive session.
- Continuing to answer a pending question after session resume.
