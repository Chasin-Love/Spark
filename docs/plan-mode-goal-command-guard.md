# Plan Mode Goal Command Guard

## Feature/change summary

| Field                 | Value                                                                                                                                      |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Change                | when a goal control command is submitted from the composer in Plan mode, reject it at the UI admission boundary with a prompt to switch modes                                                        |
| User-visible surfaces | desktop composer, plain Web composer, phone `/remote` composer                                                                                |
| Existing docs         | `docs/conversation-protocol-declaration.md`、`docs/conversation-product-state-space.md`、`docs/v4-refactor/v4-goal-command-parity-plan.md` |
| Existing code owners  | `packages/ui/src/v4/SessionPane.tsx`、`packages/ui/src/v4/ConversationComposer.tsx`、`packages/ui/src/v4/slashCommands.ts`                 |
| Out of scope          | rewriting the CLI goal runtime, changing queue/goal persistence, changing the desktop continuous or mobile replayable delivery protocol                                |

## Clarification log

| Round | Question                                                                                           | User answer | Boundary fixed                                          | Follow-up needed |
| ----- | -------------------------------------------------------------------------------------------------- | ----------- | ------------------------------------------------------- | ---------------- |
| 1     | submitting `/goal` or `/goal <content>` in Plan mode: do all ends only toast, create no goal, send no message, and keep the input? | yes | shared UI guard on all ends; zero command side effects; composer text preserved | no |

## Boundary decisions

| Boundary            | Decision                           | Includes                                                                                      | Excludes / prunes                                                               | Source                             |
| ------------------- | ---------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ---------------------------------- |
| Collaboration mode  | only `config.mode=plan` is rejected | draft/prewarmed sessions, existing sessions                                                   | build/edit/yolo keep their original semantics                                   | user                               |
| Command class       | reject the goal control commands the parser recognizes | `/goal`, `/goal <content>`, `/goal replace/resume/...`, and the existing `/target` equivalent entry | `/compact`, plain text | user + existing parser equivalence |
| Attachments/context | reuse the existing parser guard    | it is a slash command only with no attachments and no webpage/session selection context        | a `/goal` text with attachments or context still goes through plain `sendText`  | existing code                      |
| Side effects        | only toast and return `blocked`    | input, attachments, and draft record preserved                                                | no dispatch of `sendGoalCommand`/`resumeGoal`, no session created, no prompt history written | user |
| Client boundary     | shared `SessionPane` admission guard | desktop continuous, plain Web, web-remote replayable                                          | no per-place guard copies in relay/main/Host/CLI                                | architecture docs                  |

## Domain scope and high-risk cross-products

| Domain                        | Include?            | Why it can change behavior                   | Primary sources                     |
| ----------------------------- | ------------------- | -------------------------------------------- | ----------------------------------- |
| Conversation/session behavior | yes                 | `/goal` would otherwise create, update, or queue a goal | conversation protocol + goal matrix |
| UI shell/locale/mobile        | yes                 | toast, input preservation, and cross-end consistency all live in the shared composer | `DESIGN.md` + UI i18n |
| Permission/collaboration mode | yes                 | `config.mode=plan` is this guard's authoritative state | V4 snapshot/config                  |
| Remote/replay delivery        | representative only | end behavior identical, delivery protocol must not be rewritten | message flow                        |

High-risk cross products: Plan × goal alias could bypass; Plan × draft promotion could wrongly create an empty session; Plan × composer cleanup could lose rejected input. All three are ruled before UI admission.

## Concept map and state owners

| Concept               | Why it matters                 | Source / owner                                                        |
| --------------------- | ------------------------------ | --------------------------------------------------------------------- |
| collaboration mode    | decide whether the Plan guard hits | CLI projection `snapshot.config.mode`; mirrored by the draft config during draft |
| visible slash command | distinguish goal control intent from plain text | `parseV4VisibleSlashCommand`                                |
| command dispatch      | the entry of any goal/session side effect | `SessionPane.dispatchSendTextAfterConfig`                     |
| composer draft        | must be preserved on rejection     | `ConversationComposer` + Lexical editor/draft store           |
| toast copy            | all ends, bilingual notice         | UI i18n + shared toast component                              |

```text
composer submit
  -> parse visible slash command
  -> read effective collaboration mode
  -> mode=plan AND command=goal-control
       |-- yes -> toast -> return blocked -> keep editor/draft -> no V4 command
       `-- no  -> existing config barrier -> V4 command -> ACK/projection

desktop-continuous --------\
                             +-> shared SessionPane guard -> existing Host/CLI
web-remote-replayable -----/
```

## Dimensions and candidate combinations

| Dimension           | Values / equivalence classes               | Include?       | Reason                            |
| ------------------- | ------------------------------------------ | -------------- | --------------------------------- |
| collaboration mode  | plan / non-plan                            | yes            | decides the guard                 |
| input intent        | goal-control / compact / text              | yes            | distinguishes side effects        |
| session surface     | draft/prewarm / existing session           | yes            | prevents draft promotion from creating a session |
| client mode         | desktop-continuous / web-remote-replayable | representative | the shared UI effect is identical |
| attachments/context | none / present                             | yes            | not a slash command when present  |

| Candidate ID | State    | Event                                            | Target/surface | Expected guard/effect                     | Status                          |
| ------------ | -------- | ------------------------------------------------ | -------------- | ----------------------------------------- | ------------------------------- |
| PG01         | plan     | submit `/goal` or `/goal <content>`              | composer       | toast; return blocked; input preserved; zero commands | accepted                  |
| PG02         | non-plan | submit goal command                              | composer       | set/update/queue semantics as before                | accepted                        |
| PG03         | plan     | submit ordinary text or `/compact`               | composer       | existing send/compact semantics                     | pruned from change              |
| PG04         | plan     | submit goal-looking text with attachment/context | composer       | the parser returns plain text, `sendText` as before | pruned by command applicability |
| PG05         | plan     | submit goal alias                                | composer       | equivalent to PG01, cannot bypass the guard         | accepted                        |

## Pruning decisions and unresolved questions

| Decision ID | Pruned combinations             | Guard/invariant               | Product reason                             | Representative coverage         |
| ----------- | ------------------------------- | ----------------------------- | ------------------------------------------ | ------------------------------- |
| PG-P01      | desktop/mobile each repeating the business terminal state | shared UI admission | the delivery profile does not change the local composer guard | PG01 + shared component test |
| PG-P02      | full permutation of all goal aliases | parser equivalence            | only `/goal` and one alias as representatives        | parser/SessionPane focused test |
| PG-P03      | full permutation of queue/running/completed | the Plan guard happens before dispatch | runtime phase no longer affects the result | PG01 |

No open product questions.

## Accepted case list and coverage handoff

| Case ID | Setup                                                                   | Action                 | Assertions                                                                                                           | Evidence layers                        | Status   |
| ------- | ----------------------------------------------------------------------- | ---------------------- | -------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | -------- |
| PG01    | V4 snapshot or draft effective mode is `plan`, composer holds `/goal` text | Enter or click send | toast copy correct; none of `sendGoalCommand`/`resumeGoal`/`createSession` dispatched; editor not cleared; prompt history not written | UI + command mock + draft/editor state | covered  |
| PG02    | mode is build/edit/yolo                                                 | submit `/goal objective` | still dispatches `sendGoalCommand`                                                                                   | command mock                           | existing |
| PG05    | mode is plan                                                            | submit one goal alias  | same as PG01                                                                                                         | parser + command mock                  | covered  |

## Matrix backfill

| File                 | Change                                                            |
| -------------------- | ----------------------------------------------------------------- |
| case catalog         | add PG01, and remove the old scope where `/goal` after EnterPlanMode could update target |
| main coverage matrix | add the Plan × goal composer guard row                         |
| goal-specific matrix | add the Plan mode rejection entry                              |

## E2E handoff notes

- Provider fixture: not needed; the product contract is zero provider requests.
- File-system fixture: not needed.
- Timing strategy: focused UI test; if promoted to E2E later, the manifest uses `providerRequestPolicy: none`.
- Docker preset: not included currently.
- Review risks: focus on verifying draft/prewarm is not promoted, and that the mobile shell reuses the shared `SessionPane`.
