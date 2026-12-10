# Chat Composer Action Menu

Product requirement: [PRD] Add plugin and context entries to the input box add button: https://internal-docs.example.invalid/redacted

## Product Contract

The `+` on the left of the input box opens a Popover as wide as the input box, reusing MentionPanel and the candidate row components.

| Order | Category | Content and selection behavior |
| ---- | ---- | ---------------------------------------------------------------------------------------- |
| 1    | Add | attachments call the existing attachmentAction; Goal only appears with empty input in a new session, inserting the same command label as `/goal`; Workflow comes right after Goal, appearing on empty input in any session when the CLI slash catalog contains `workflow`, inserting the same command label as `/workflow` |
| 2    | Plugins | same catalog, ordering and enabled filtering as an empty `@`; conflicting items stay unselectable |
| 3    | Files | current workspace, files first, same type sorted by relative path, at most 10 items on empty query |
| 4    | Sessions | current workspace, updatedAt descending, createdAt descending, then title; not extended to `#`'s cross-project scope |

Files and Sessions hide their category when there are no candidates and no loading/error state. Plugins keep an empty state. The canvas does not join this menu.
A new draft reads the workspace's current plugin catalog, an existing session reads the session-owned catalog, following `@`'s lifecycle.

## Interaction and Layout

- `/goal` currently only parses as a command at the start of a message; existing sessions or non-empty drafts hide Goal, avoiding inserting an ineffective command mid-message.
- `/workflow` is a custom command of the zcode-guide built-in plugin, likewise only expanded at the message start (the `^\/` pattern in `custom-command-prompt.ts`); non-empty drafts hide Workflow. It binds no session-level state, so both new drafts and existing sessions offer it; when the catalog lacks `workflow` (the plugin is disabled) it is hidden, avoiding sending bare text the CLI would not expand to the model.
- Clicking a candidate closes the menu and inserts the label at the cursor position from before opening; draft text on both sides of the cursor is kept, and selected text is replaced by the selection. Focus then returns to the editor.
- Attachments use the existing platform pick chain; when phone remote control provides no attachmentAction, the attachment item is hidden.
- Up/down keys cycle and skip disabled items, Enter/Tab/Space select, Escape/click-outside closes.
- The bottom horizontal row: `@ 添加上下文` (@ Add Context), `/ 选择能力` (/ Choose a Capability), `$ 选择技能` ($ Choose a Skill), `输入内容以搜索插件、文件和对话` (Type to search plugins, files and conversations); wraps on narrow screens, with Chinese/English i18n.
- Hints are explanatory text, not menu candidates. `+` adds no search box; search still works through editor trigger characters.
- The candidate scroll area is at most 24rem and shrinks to the Popover's available height; the original `@`, `/`, `$` panel heights keep their values.
- Use theme tokens; the input box's resident actions stay `+`, permission/mode selection, and the remaining slots.

## Data and Boundaries

```text
+ open -> save the Lexical selection -> existing providers read candidates
          select a candidate -> restore the selection -> insert the canonical mention -> focus the editor
          pick an attachment -> the original platform attachment-pick flow
```

The shared editor covers desktop, Web and phone. workspaceIdentity passes through; the file execution path stays workspacePath.
This change only touches the candidate entry and draft editing, adding no protocol, Host/runtime, persistence or send logic; the desktop-continuous and web-remote-replayable boundaries stay as they are.

## Acceptance Coverage

- PLUS01: Add/Plugins/Files/Sessions grouping, candidate order, disabled menu and platform attachment boundaries.
- PLUS02: Goal is only visible on empty input in a new session; plugin/file/session selection keeps the text on both sides of the cursor, canonical markdown consistent with the original entries.
- PLUS03: keyboard skips disabled items, Escape closes, the attachment callback runs only once.
- PLUS04: desktop horizontal footer, taller list height, no horizontal overflow on narrow screens.
- PLUS05: Workflow sits after Goal; visible on empty drafts, hidden on non-empty drafts; selecting inserts `/workflow` and stays at the message start.

Component tests: `packages/ui/test/chatPromptActionMenuInteraction.test.ts`.
Electron candidate case: `packages/desktop/test/e2e/conversation-session/composer/conversation-session-plus-menu.test.ts`.
The new cases have not passed manual acceptance and formal promotion, and are not claimed to have entered the Docker/CI suite.

## Pre-Submit Verification (2026-09-08)

- Baseline synced with `origin/staging`: `054cf7c06c`, freshness check passed.
- focused UI: 10 files, 109 items passed; workspace-change related tests: 312 files, 3000 items passed.
- Electron pending E2E: 3 items passed; Goal visible only on empty input in a new session, plugin mention/Escape, narrow/wide layouts all passed, each ending by asserting the provider capture is empty.
- E2E artifact: `packages/desktop/.e2e-artifacts/desktop-e2e-20260908135636857-p81797-6b6d86ab55faaebc/summary.md` (locally ignored output, not committed).
- `pnpm typecheck`, `typecheck:e2e`, lint, fixture check, conversation coverage audit, and format check of changed TS/JSON passed; lint is at the pre-existing 43 warnings / 0 errors.
- `verify:pre-push` passed, but its affected runner only compares the commit range and skips when uncommitted; the 3000 items above were run separately with the same lint-staged related runner explicitly passed the workspace changes.
- The repo-wide `pnpm fmt:check` did not pass: the repo has many pre-existing format differences, and the sample HTML under `docs/electron/docs/fiddles/` has parse errors; no unrelated files were mass-modified.
- Real phone remote control, Windows/Linux not verified; no manual promotion or Docker suite executed. These cases stay pending for later manual acceptance.

## Session List Read Scope

The frontend does not additionally truncate sessions-index candidates, but it does not read all historical bodies either. CLI cold start reads at most 200 unarchived lightweight summaries for the current workspace, then merges already-loaded runtime sessions; this is not a permanent total cap. The sidebar and mentions reuse subscriptions per endpoint/workspace; the menu uses a virtual list to limit DOM. Showing the first 5 in the frontend can only reduce candidate processing/browsing, and cannot replace backend pagination or search.

Goal entry restriction regression: first confirm the new tests fail on the old implementation, then verify the 10 menu component tests pass; related focused tests total 31 passed, the latest Electron E2E 3 passed. Typecheck and lint passed again.

Final anchor regression (2026-09-08): fixed the custom anchor being covered by the default button anchor and the menu going zero-width after the old button unmounts. Electron added four consecutive opens asserting equal width with the input box, finally 4 items passed; menu components 10 passed. Latest artifact: `packages/desktop/.e2e-artifacts/desktop-e2e-20260908141040179-p91755-f8ea6aba86ad30d3/summary.md`. After the current dev hot-reload, consecutive open/close and the new-task entry passed manual checks.

Review boundary additions: Goal obeys excludedSlashCommandNames (including Goal being disabled in the selection side chat), is offered only on a strictly empty-string draft, and not on pure whitespace; the section is hidden when the Add items are empty. If the draft is replaced while the popover is open, the invalidated selection node is not restored, and insertion happens at the end of the current draft instead. The formal v4-mention E2E synchronously verifies the bottom hints and the manual trigger path. The coverage audit only checks catalog/matrix contracts and does not execute E2E.

2026-09-09 review-fix verification: the 3 new menu boundary cases failed first then passed; focused 3 files 18 items passed (including real Lexical stale-node selection recovery). The formal `conversation-session-v4-mention.test.ts` 1 item passed, evidence in the formal worker of `desktop-e2e-20260908162645238-p47690-05cbd56f84b41d2e`; the pending draft-replacement case in the same batch found the menu closes on backfill, which was corrected to the actual behavior, and a standalone rerun of the 5 pending items all passed, evidence `desktop-e2e-20260908162845106-p50242-675fde70d62d44fa`. Typecheck, lint (pre-existing 41 warnings), coverage audit and formal fixture check passed. SG-03 was removed after dep:refs confirmed the old export is referenced only by its own tests; the attachment text is provided by the caller and consumed by the menu.

## Workflow Entry (2026-09-11)

interview decision record:

| Question                      | Decision                                                                                                               | Boundary fixed                                                                                                                                   |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| where the Workflow item's existence comes from            | **the CLI slash catalog wins**: it appears only when the workspace's `slashCommands` contains `workflow`                                       | follows the existing ruling that "the command catalog takes the CLI catalog as authority"; the UI does not hardcode a second command source. Goal stays hardcoded as before (it has session-level semantic gating, unrelated to the catalog)       |
| when to offer                      | **empty draft, any session** (both new drafts and existing sessions)                                                                           | `/workflow` only expands at the message start, so a strictly empty-string draft is required (same criterion as Goal); unlike Goal it is not limited to new sessions, because starting a workflow mid-conversation is legitimate           |
| `/` panel order                  | **CLI catalog assembly side**: `workflow` is a built-in command, and `APP_PROTOCOL_VISIBLE_BUILTIN_SLASH_COMMAND_NAMES` orders it after `goal` | single data source: desktop, Web and phone remote control see the same order; the UI adds no ordering whitelist (an earlier bugfix already removed the UI-side command whitelist). Only the order changes, not the source, dedup or reserved rules |
| in-editor `/workflow` label icon | **lucide `Workflow`** (`WORKFLOW_COMMAND_MENTION_ICON_NODE`)                                                          | same icon as the `+` menu item and the rest of the dwf UI; the dedicated icon mechanism of `/goal` and `/compact` is copied verbatim                                                                      |

Data flow:

```text
CLI listProtocolSlashCommands
  builtins[goal, workflow, compact, init, plan] + custom[...]
  → fixed order [goal, workflow, compact, init, plan, ...custom]        (the only ordering point; with the gray rollout off, builtins has no workflow)
  → available_commands_update → store.slashCommands
        ├─ `/` panel: display in catalog order (unchanged)
        └─ `+` menu Add: attachment → Goal (new session, empty draft) → Workflow (empty draft ∧ catalog has workflow)
select Workflow → insert the `/workflow` command label (same canonical as the `/` panel) → focus the editor
```

The `+` menu snapshots whether the draft is empty at the moment it opens (the same snapshot as Goal), and the Goal/Workflow items are decided by that snapshot,
avoiding candidates shifting mid-open and breaking keyboard selection.

Tests: `chatPromptActionMenuInteraction.test.ts` (order, visibility in any session, hidden on catalog missing / non-empty draft / excluded names,
inserting `/workflow`); `promptMentionNode.test.ts` (icon node);
`apps/spark-cli/packages/bootstrap/tests/protocol-slash-commands.test.ts` (catalog order);
Electron pending case PLUS05.

