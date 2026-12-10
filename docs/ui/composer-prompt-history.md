# Composer Prompt History

## Feature/change summary

| Field                 | Value                                                                                                                                |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Change                | On composer submit, only consecutive history identical to the last entry is filtered; `↑/↓` keeps reading history                  |
| User-visible surfaces | the V4 conversation composer shared by Desktop / Web                                                                                 |
| Existing docs         | `docs/v4-refactor/m5-composer-parity.md`、`docs/conversation-session-case-catalog.md`                                                |
| Existing code owners  | `packages/ui/src/lib/promptHistory.ts`、`packages/ui/src/lib/promptHistoryStorage.ts`、`packages/ui/src/v4/ConversationComposer.tsx` |
| Out of scope          | global dedup, old data migration, history capacity and workspace key changes, protocol/Agent/relay state                           |

## Clarification log

| Round | Question                 | User answer      | Boundary fixed                                               | Follow-up needed |
| ----- | ------------------------ | ---------------- | ------------------------------------------------------------ | ---------------- |
| 1     | consecutive or global duplicates | only consecutive filtered | `A,A` keeps one; `A,B,A` all kept                            | no               |
| 1     | normalization before equality  | trim edges only          | only the full post-`trim()` text is compared; inner whitespace, newlines and case stay meaningful | no |
| 1     | clean duplicates when reading old history | no cleanup | the read path does no dedup migration; existing duplicates in history keep their order | no |

## Boundary decisions

| Boundary | Decision                                                   | Includes                     | Excludes / prunes                      | Source        |
| -------- | ---------------------------------------------------------- | ---------------------------- | -------------------------------------- | ------------- |
| write dedup | skip append and write when the new entry exactly equals the current last entry after `trim()` | consecutive identical submits, edge-whitespace-only differences | non-consecutive duplicates | user |
| text equivalence | only edge whitespace trimmed                          | `" A "` equals `"A"`               | inner whitespace folding, case folding, Unicode rewriting | user |
| read compatibility | no dedup on the read path                            | old array order and duplicates       | migration/full cleanup | user |
| navigation takeover | as-is: `↑/↓` is taken over only with empty input or already in history-browse state | single/multi-line composer | overriding normal cursor-up with a non-empty draft | existing code |
| failure rollback | as-is: a failed send adds no history                      | send reject/failure          | leaving the failed body in history | existing code |

## Domain scope and high-risk cross-products

| Domain                  | Include?       | Why it can change behavior                                      | Primary sources                                    |
| ----------------------- | -------------- | --------------------------------------------------------------- | -------------------------------------------------- |
| Conversation composer   | yes            | submit and `↑/↓` both happen in the shared Lexical composer     | `ConversationComposer.tsx`、`LexicalChatInput.tsx` |
| Renderer persistence    | yes            | history is renderer `localStorage` state                        | `promptHistoryStorage.ts`                          |
| Desktop/Web client mode | representative | both ends reuse the same UI logic; this feature never enters the continuous/replayable data path | `docs/architecture/message-flow.md` |
| Agent/protocol/queue    | no             | history writes never change submitted commands, queue or projection | `docs/conversation-protocol-declaration.md` |

High-risk combinations converge as follows: send success/failure affects whether new history is kept; consecutive/non-consecutive duplicates affect appending; duplicates in old storage only affect read results. `desktop-continuous` and `web-remote-replayable`, session phase, provider, queue, theme and locale never change the pure renderer dedup result, so each keeps one shared-implementation representative, with no full permutation.

## Concept map and state owners

```text
composer submit
  -> read per-workspace localStorage snapshot
  -> trim submitted text
  -> compare with last entry only
     |-- same      -> send command; history/storage unchanged
     `-- different -> append (max 30) -> persist -> send command
                                      `-> send failed: compare-and-rollback

empty composer / history-browsing state
  -> ArrowUp / ArrowDown
  -> PromptHistoryPlugin
  -> replace Lexical editor text
```

| State / fact             | Authority                                                     | Mirrors / caches                                 | Evidence                                    |
| ------------------------ | ------------------------------------------------------------- | ------------------------------------------------ | ------------------------------------------- |
| Prompt history entries   | Browser `localStorage` for the current existing workspace key | `ConversationComposer.promptHistory` React state | stored JSON + composer `promptHistory` prop |
| Current navigation index | `PromptHistoryPlugin` ref                                     | none                                             | focused navigation unit behavior            |
| Submitted text           | Lexical/composer draft until command accepted                 | `textRef`                                        | `onSendText` call                           |

## Dimensions and candidate combinations

| Candidate ID | Stored history     | Submitted text / event | Expected guard/effect                      | Status   |
| ------------ | ------------------ | ---------------------- | ------------------------------------------ | -------- |
| PH01         | `["A"]`            | send `" A "`           | equals the last entry after trim; no append, no write | accepted |
| PH02         | `["A", "B"]`       | send `"A"`             | only the last entry `B` is compared; appended as `["A","B","A"]` | accepted |
| PH03         | `["A B"]`          | send `"A  B"`          | inner whitespace differs; appended normally | accepted |
| PH04         | old data `["A","A"]` | read / mount         | no read dedup, both still returned                   | accepted |
| PH05         | `["A"]`            | send `"A"` fails       | nothing written, no write rollback needed, original history unchanged | accepted |
| PH06         | `["A"]`            | `↑` on a non-empty multi-line draft | the existing guard keeps cursor navigation, never entering history | pruned |

## Pruning decisions and unresolved questions

| Decision ID | Pruned combinations                    | Guard/invariant                            | Product reason     | Representative coverage          |
| ----------- | -------------------------------------- | ------------------------------------------ | ------------------ | -------------------------------- |
| PHD01       | provider/model/session phase × dedup   | dedup runs in a renderer pure function before the command | comparison result unaffected | PH01-PH05 |
| PHD02       | desktop continuous × mobile replayable | history never enters conversation delivery | both ends reuse the composer | PH01 |
| PHD03       | `↑/↓` history takeover on a non-empty draft | `currentIndex === null && text.length > 0` | multi-line cursor movement unbroken | existing `PromptHistoryPlugin` guard |

Open issues: none.

## Accepted cases and coverage handoff

| Case ID | Setup                     | Action                   | Assertions                                          | Evidence layers               | Status       |
| ------- | ------------------------- | ------------------------ | --------------------------------------------------- | ----------------------------- | ------------ |
| PH01    | latest history is `A`       | submit `" A "` with edge whitespace | command still sends; history still only `A`; no storage write | UI integration + localStorage | focused test |
| PH02    | history is `A,B`            | submit `A` again           | history becomes `A,B,A`; upward read order keeps non-consecutive duplicates | pure function + localStorage | focused test |
| PH03    | latest history is `A B`     | submit `A  B`              | both kept                                           | pure function                 | focused test |
| PH04    | localStorage already holds consecutive duplicates | read history | original duplicate order returned, no migrated write | localStorage                  | focused test |
| PH05    | latest history is `A`       | resubmit `A`, send fails   | original history unchanged, no compensating write   | UI integration + localStorage | focused test |

Matrix backfill: `docs/conversation-session-case-catalog.md` gains the `PH` group; `docs/testing/conversation-session-e2e-coverage-matrix.md` registers the focused UI/storage automation. This change sends no provider requests and changes no protocol or visuals, needing no new replay fixture; if WDIO is added later, it may declare `providerRequestPolicy: "none"`.
