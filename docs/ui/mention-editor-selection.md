# Mention editor selection and Markdown contract

## Reason and scope

PromptMentionNode used to insert img/svg at the head of the TextNode DOM while getTextContent returned canonical Markdown. Lexical could not find the actual text along firstChild, and the selection offset mismatched the displayed text length, so when a select-all endpoint sat on a mention, the internal selection and the browser selection diverged.

Applies to the main Composer (including edit mode) and the LexicalChatInput shared with message inline editing (inline editing will merge into composer edit mode, see [Composer edit mode](composer-edit-mode.md)), covering files, skills, commands, subagents, sessions, whiteboards, plugins.

## Contract

```text
Lexical state
  +-- __text / DOM text -> display, cursor, native selection
  +-- markdown         -> independent serialization -> onChange / send / draft / clipboard
  +-- icon             -> CSS decoration, adds no DOM text node
```

- Keep the TextNode token atomic editing semantics; the DOM text must exactly match __text, and an async icon failure never replaces the text node.
- getTextContent returns the display text; whole-document and selection Markdown serialization explicitly read mention.markdown.
- Plain text is cut by the selection; a mention with a real intersection with the selection outputs its full canonical, and cut deletes the same atomic range. A collapsed selection or one merely touching a token boundary is not an intersection.
- Whole-document output keeps the existing paragraph double-newline, LineBreak single-newline, and whitespace semantics; selection output keeps the Lexical RangeSelection paragraph-separation rules. The external getText/getMarkdown and onChange keep outputting canonical Markdown.
- Copy and cut register at the shared editor layer, independent of whether the candidate panel is enabled; when a clipboard write throws, the event is consumed and the selection kept, avoiding the default CUT deleting content.
- JSON type/version/markdown/mentionId/data stay compatible; when importing old text, the display text is normalized and the canonical is never rewritten.
- Plain-text paste behavior, the send protocol, draft owner/key, workspaceIdentity, and remote session identifiers are unchanged.
- Desktop desktop-continuous and phone web-remote-replayable keep their original chains; this change only happens at the editor layer before submission.

## Accepted cases

| ID | Setup/action | Must assert |
| --- | --- | --- |
| MSEL-01 | plain text, leading/middle/trailing/only/adjacent mention, the real platform select-all key | DOM selection non-collapsed and complete; replacement after select-all leaves no token |
| MSEL-02 | delete then undo after select-all | editor cleared; undo restores canonical and labels |
| MSEL-03 | forward and backward partial selections, copy and cut | plain text cut accurately, mentions output atomically, cut range matches output |
| MSEL-04 | old JSON, multi-paragraph, Unicode, icon failure | display length correct, canonical not lost, icon update keeps the text node |
| MSEL-05 | input after prefill and Option+ArrowRight | label kept, body appended normally |

Prefer extending the existing chat-input-mention-navigation E2E. Unit tests verify serialization and clipboard commands; a real browser verifies native selection and editing effects; dispatchCommand merely returning true is not a pass.

Representative combinations cover desktop macOS and Chromium; Windows/Linux Ctrl+A, phone long-press select-all, and WebKit must each record their own verification state, never passing Chromium results off as full cross-platform coverage. No need to expand provider, runtime queue, or network failure combinations, because this fix does not change the submission or recovery boundary.

## 2026-09-04 verification record

- Before the change: the desktop native Cmd+A E2E failed on the four cases leading/trailing/only/adjacent, while plain text and middle passed; the node unit test clearly showed getTextContent returning the link instead of the label.
- After the change: 53 tests across 7 focused files passed (node, serialization, clipboard, trial prefill, history, trigger words, slash payload); among them the unit test that an async icon failure keeps the text and native selection passed independently again.
- Desktop macOS / Chromium 146: all 10 chat-input-mention-navigation tests passed. artifact: `desktop-e2e-20260904072116235-p84305-52c75b5dcb36d31a`. The final re-test rebuilt desktop, reusing this task's successfully built Agent artifact with unmodified source.
- Screenshot: `packages/desktop/.e2e-artifacts/mention-selection/native-select-all.png`; screenshot review confirmed the file icon and select-all highlight are normal.
- `pnpm typecheck`, `pnpm --filter @spark/desktop typecheck:e2e`, `pnpm lint`, and the conversation coverage audit all passed; lint shows the repo's existing 42 warnings / 0 errors with no new warnings in the changed files.
- Test environment note: typecheck emits to out/host and cannot run in parallel with the Desktop bundle build, or it overwrites the Host bundle and startup fails. Final verification ran sequentially. The first plain-text setup used async focus, causing a whole-page selection; it was changed to a real click asserting input focus; selection assertions were not relaxed.
- Platform evidence still owed: standalone E2E for Windows/Linux Ctrl+A, phone Web touch long-press, WebKit, light theme, and message inline editing. The shared implementation and protocol stay compatible, but this macOS main-input evidence is not passed off as those scenarios being tested.

## E2E lifecycle (local, no Docker)

Per the 2026-09-04 user authorization for an agent-run review: migrate the 8 existing native-interaction regressions of MSEL-01/02/03 into the standalone `conversation-session-mention-selection`, adding no product behavior. The original top-level spec keeps the MSEL-05 adjacent-navigation case to avoid duplicate runs.

- Pending：`packages/desktop/test/e2e/conversation-session/manual-review/pending/conversation-session-mention-selection.test.ts`。
- Canonical target：`packages/desktop/test/e2e/conversation-session/composer/conversation-session-mention-selection.test.ts`。
- Provider contract: `providerRequestPolicy: none`, with case-local fixture and requests both empty; after each case, assert the provider request count has not increased.
- Verification order: pending explicit replay + screenshot review → fixture check → promotion dry run/apply → formal explicit common+case replay → default replay.
- No Docker verification or admission this round; untested cross-platform items stay open.

### Lifecycle results

- The user authorized the agent review of this case; the pending screenshots were checked for normal file icons, text, and native select-all highlight.
- Pending explicit common+case replay: 8/8 passed, artifact `desktop-e2e-20260904073617029-p6123-ff5d77593b0c1dc3`; provider/runtime capture records were all 0.
- Fixture check, promotion dry run, apply, and the in-transaction coverage audit passed. Formal spec: `packages/desktop/test/e2e/conversation-session/composer/conversation-session-mention-selection.test.ts`.
- Formal explicit common+case replay: 8/8 passed, artifact `desktop-e2e-20260904-073716-750`, proving no reliance on the legacy provider fixture.
- Default replay: 10/10 passed across the two specs, artifact `desktop-e2e-20260904-073755-068`, covering the 8 migrated items plus the 2 navigation regressions kept at the top level.
- This round only migrated test ownership and added a hard assertion of no provider requests, without changing product code. Docker was not run and no Docker admission was done; previous cross-platform coverage conclusions are not expanded.
- Lifecycle closeout checks: E2E typecheck, root typecheck, lint (existing 42 warnings / 0 errors), and the conversation coverage audit all passed.
