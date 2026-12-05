# Markdown preview selection quoting

## Product behavior

Markdown Preview (`.md` / `.markdown` files or directly supplied Markdown text) supports mouse, keyboard, and touch selections in its preview body. A non-empty valid selection shows "Add to current task"; clicking adds the selected text to the current main task's pending-send quotes, keeping the draft and not auto-sending. "Ask in side conversation" is also offered, and the source view keeps the existing code interactions.

When the current main task has not created a session yet, the quote goes into that workspace's draft scope. Quotes reuse the conversation quote chip, deletion, atomic limits, and send serialization: at most 8,000 characters per item, at most 8 items, 16,000 characters in total; duplicate source and text are not added twice. A Markdown source explicitly records a file path or text-preview identity, never forging a message row/session; sending reuses the userselect block: a file excerpt carries path/text, while pathless text and conversation excerpts carry only text.

Both endpoints of a selection must be inside the same preview body; blank selections, button/input controls, and cross-preview selections are rejected. Selections across paragraphs and tables within the body are valid. Scrolling, Escape, collapsing the selection, switching files, body updates, task/workspace switches, or hiding the preview close the floating layer. The layer must not overflow narrow screens and follows the theme tokens and Chinese/English copy.

## Data flow and boundaries

```text
AnimatedSidePanePanel (activeTaskId + workspaceKey)
  -> PreviewPane -> MarkdownPreviewContent
                     -> Selection action
                        -> reference scope[workspaceKey, taskId | draft]
                           -> Composer draft + reference chips
                              -> user sends -> existing userselect serialization
```

The workspaceKey strictly uses workspaceIdentity?.trim() || workspacePath; no entry is offered when the preview source does not match the target workspace. The target of "Add to current task" is the current main task, not guessed from the most recently focused side input box. All changes live in the UI pending-send quote layer; desktop desktop-continuous and mobile web-remote-replayable keep their original transport and recovery boundaries, with no new runtime/host state or queues.

## Verification contract

- MPS01: after selecting body text in a file/text preview, adding keeps the draft, shows the correct chip, is deletable, and does not auto-send.
- MPS02: source differentiation, same-source same-text dedup, atomic rejection over the limits, file sends carrying path/text, and pathless text carrying only text.
- MPS03: rejection across regions/controls/blanks, and clearing the layer on scroll, Escape, or source/target changes.
- MPS04: mobile touch selectionchange, narrow-screen layout, light/dark themes, and internationalization.
- MPS05: isolation between different remote identities on the same path; isolation between drafts/tasks.

The above semantics are accepted; new desktop E2E stays in manual-review/pending, with formal promotion independently following the manual review process.

## Verification record (2026-09-04)

- 80 related UI unit tests pass: covering source/serialization/limits, touch selectionchange, narrow-screen positioning, draft and remote identity isolation, source/target changes and close behavior, plus existing preview and conversation selection regressions.
- macOS Desktop E2E passes: opens a real Markdown file from the project file tree, selects text, adds a quote, keeps the draft, dedups, removes; stays in draft throughout, never auto-sending.
- E2E artifact: `desktop-e2e-20260904025826214-p12794-fec18ab46a7b3c1d`; `markdown-selection-tooltip.png` and `markdown-selection-composer.png` (dark theme) have been reviewed.
- `pnpm typecheck` and `pnpm --filter @spark/desktop typecheck:e2e` pass; `pnpm lint` has no errors, with the repo's existing 40 warnings.
- Environment verification still to add: native long-press on a real phone, the real remote attachment link, and visual checks on Windows/Linux and the light theme. Mobile events/narrow-screen and identity isolation have unit tests; both themes use existing semantic tokens, and Chinese/English reuse existing copy. No host/runtime/protocol changes.
- The new E2E remains a pending candidate, with no formal case promotion or Docker suite admission.

## Side-conversation entry

MPS06 (accepted): a Markdown selection routes through workspaceKey + the current main task sessionId to the registered main SessionPane, carrying the Markdown quote. It follows the message-selection rules for active child reuse, creating a new one without an active child, replacing an invalid child, and pending-creation dedup; main/side drafts are kept, with no auto-send. When a Markdown tab is active there is usually no active child, and the most recently used side tab is not guessed.

MPS07 (accepted): when there is no main session yet, the viewport is read-only/mobile, or the main controller is not ready, the side action is disabled with a localized explanation; when the main task or the target side conversation has a blocking interaction, the quote action is disabled. The original "Add to current task" stays available. The existing quoteless launcher still forces creating a new one, unaffected by the quote action's blocking state.

2026-09-07 merge re-review: `0ed79bae571`, when manually adapting SessionPane, missed wiring the registration callback's quote parameter and blocking flag. Restore the above MPS06/MPS07, without restoring the old Provider Store, pre-send Registry sync, or account batch model switching. Verification must exercise the callbacks registered by the real SessionPane, not only the Runtime helper; the formal Markdown E2E keeps verifying the side input box actually receives the quote. The Workspace Hook's soft review does not count as a blocking interaction.

```text
Markdown reference -> scoped registered main opener
  -> reference present: existing selection creation/reuse route
  -> no reference (existing launcher): force new child
  -> child composer references; never auto-send
```

Only the optional quote parameter of the existing renderer controller entry is extended; no new protocol or Host/CLI state, and no expansion of the mobile side-conversation boundary.

### Side-entry verification (2026-09-04)

- 86 related unit tests pass, newly covering quote pass-through, exact workspace/parent routing, not-ready disabling, blocking rejecting only the quote action, and quoteless launcher compatibility.
- macOS Desktop E2E (case-local replay) passes; artifact `desktop-e2e-20260904031854602-p40021-80167b00527a3467`; `markdown-side-conversation.png` checked: the main draft is kept, the side conversation input box carries one Markdown quote with an empty body, and nothing auto-sends.
- typecheck, E2E typecheck, lint, and fixture check pass; lint still has the existing 40 warnings. The fixture's unmatched markers correspond to the unsent draft/preview body/reply assertions.
- Mobile side conversation keeps the existing unavailable boundary; real phone, real remote attachment, Windows/Linux, and light-theme visual checks remain unverified. No new protocol or runtime queue.

### Selection menu visual consistency (MPS08, accepted)

Markdown and the conversation flow reuse the same selection menu: horizontal arrangement, content-adaptive width, a vertical divider, unified font, spacing, theme, corner radius, and hover/disabled styles. The viewport boundary is constrained by the menu's actual size, keeping the horizontal layout on narrow screens and allowing button text to wrap. Only menu presentation and positioning are shared; quote sources, routing, and side-action disable conditions are unchanged.

Verification: extend the same pending E2E to check the two-button horizontal layout, menu adaptation, and viewport boundary; the existing add/side quote paths keep regressing.

- 27 related unit tests, typecheck, E2E typecheck, and macOS Desktop E2E pass; lint has no errors, still the existing 40 warnings.
- E2E artifact: `desktop-e2e-20260904033127818-p66016-259b1e7c9730d08e`; `markdown-selection-tooltip.png` visually reviewed, the menu is horizontal and above the selection. The side action on a draft is still disabled per the original rules.
- Real phone, Windows/Linux, and light-theme visual checks not added; the to-be-verified environment scope above applies. E2E remains pending.

### English button copy

The conversation flow and Markdown preview share the English copy: `Add to chat`, `Add in side chat`. The same internationalization keys are reused, only the English display changes; the Chinese and action behavior are unchanged.

### File-source retention (MPS09, accepted)

A file Markdown quote explicitly carries an optional path (the real path, never replaced by workspaceIdentity or sourceKey). A single item shows "file name · quote"; multiple items including files show a generic quote count; details show each path and excerpt. Pathless text previews stay text-only. Sending still reuses the userselect text block: file items are {path,text}, conversation items are {text}; history parsing keeps legal non-empty string paths, old text-only and legacy formats stay compatible, and invalid structures do not swallow the body.

```text
preview source.path -> reference.path -> userselect JSON -> history parser -> shared chip
```

No Host/protocol/queue changes; the desktop continuous and mobile replayable links stay as-is; the path is only a source, and workspace scope still isolates by identity. Chinese/English, narrow-screen truncation, and Windows path separators must all be compatible. MPS09 covers unit-test round-trips and pathless/invalid data, plus the main/side file-name display in the existing pending E2E.

Verification (2026-09-04): 35 related unit tests, typecheck, E2E typecheck, lint (existing 40 warnings), and macOS Desktop E2E pass. Artifact `desktop-e2e-20260904034329498-p80782-46211801b16015b3`; the file-name labels were visually reviewed, and the provider capture's userselect was checked to indeed contain the real path and excerpt text; the E2E also asserts the main/side input boxes and the post-send history file name. Pathless and invalid-path cases are unit-test covered. Real phone, real remote attachment, Windows/Linux, and light-theme visual checks not added; E2E remains pending.

MPS09 send-evidence strengthening: the E2E extracts the userselect JSON from the user text of a real provider request and precisely asserts the single quote equals `{path: filePath, text: marker}`, rejecting missing, wrong paths, excerpt changes, and extra internal fields; a file name merely appearing in the overall evidence is not accepted as passing.

Precise-assertion verification (2026-09-04): macOS Desktop E2E passes, artifact `desktop-e2e-20260904040834255-p21311-c0e910d3b5a7b258`. The first run failed at the file-tree entry, the logs showing the focus-trigger button not yet mounted; the test was changed to click after React mounts, and the rerun passed. typecheck, E2E typecheck, fixture check, and lint pass (existing 40 warnings). No product code, fixture responses, or formal-case admission status changed.

### Formal case promotion (2026-09-04)

After the user confirmed promotion, it passed the promote dry run/apply and the coverage admission audit; the formal path is `packages/desktop/test/e2e/conversation-session/presentation/conversation-session-markdown-preview-selection.test.ts`. Standalone common + case-local replay passes (`desktop-e2e-20260904042625480-p37746-25eba58058f16338`), and default replay passes (`desktop-e2e-20260904042658298-p39023-d345d8e8f357eb39`). fixture check, E2E typecheck, typecheck, and lint pass, lint with the existing 40 warnings.

The admission audit found the existing assistant-preview-cards and hooks-lifecycle manifests' order/descriptions inconsistent with the provider fixture; they were mechanically synced to the provider fixture without changing responses or test behavior. Per the user's request it is not added to the Docker verification set and Docker admission was not run; earlier pending records are historical state, and this section governs.
