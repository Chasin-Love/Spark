# Composer Persists Text-Only Drafts

> 2026-10-16 current implementation: new drafts and Recent belong to a project/uncategorized task, and unsent tasks reuse the execution directory; see [Unified Lifecycle](project-task-draft-lifecycle.md). The 2026-10-14 workspace Root/Recent and phone-deferral clauses below record the original implementation; current behavior follows the new spec and its verification records; formal Session restore and the non-empty text rule continue to apply.

## Rules and Scope

2026-10-14: The user confirmed "no typed text means not a draft, no persistence". This doc replaces Todo71's rule of keeping config for an empty body.
The body is judged by `text.trim().length > 0`; typing, pasting and template prefill are equivalent; spaces, newlines, empty editor JSON, and changing only model/permission do not constitute a persistable draft. The display body of reference chips keeps the editor's existing text serialization, with no new attachment serialization.

With text, save the body, editor state, permission, Plan and complete ModelSelection; delete the record when emptied. Sending keeps the existing optimistic clear: freeze the Submission first, then clear the body and record; restore on failure if not superseded by later edits, update Recent on acceptance. When reading old-version empty drafts, only filter, clean up on explicit write, never letting old config keep blocking defaults.
The current input box's config is still solely held by `useDraftConfigControl`'s in-memory state; it does not roll back on ordinary render, catalog refresh or Snapshot arrival just because nothing is written to disk. Re-entering the blank new page uses the current workspace Recent; an existing Session always restores permission and Plan from the current Snapshot; with a text draft only its body and model are restored. An explicit New Task, even reusing the current pane, opens a new blank editing lifecycle; drafts with text continue to be restored.

```mermaid
flowchart LR
    A[Blank input box: in-memory config] -->|type text| B[Persistent text draft]
    B -->|emptied| A
    B -->|submit| C[Freeze Submission, optimistically clear body and record]
    C -->|accepted| D[Update Recent]
    C -->|failed and not superseded by new edits| B
    D -->|new again with no text draft| E[Read latest Recent]
```

## Model Backfill After the First Provider Is Ready

2026-10-16: A new Root draft under an empty Provider config may already have initialized permissions and entered body text. If it has no
original `modelSelection` intent, after the target Host's first valid `preferredSelection` arrives, the existing Composer
owner automatically backfills that complete model. The backfill only writes the model, keeping the body, editor state, permission and Plan; it does not update Recent,
不发送模型请求，也不启动第二个 Agent。不新增同步定时器或第二份状态。

An existing selection (including an invalid model or invalid reasoning) is not backfilled; existing Sessions and share imports do not apply this Root
rule. Later catalog changes must not overwrite a backfilled or user-explicitly-chosen model. Still isolated by workspace identity,
desktop and phone use the same Hook, not changing the continuous/replayable transport boundary.

```mermaid
flowchart LR
    A[Root draft has no model intent] --> B[Target Host preferred model ready]
    B --> C[Composer only fills in the model]
    C --> D[Body and permission kept, send resumes]
    E[Existing model intent or existing Session] --> F[Keep original intent, no auto replace]
```

Verification: I23/I24 desktop E2E cover empty config, history read, saving the first Provider, body preservation, send resume and the unique
Agent; Hook unit tests cover local/remote identity, permission/Plan preservation, selected/invalid selection and existing Session exclusion.

## State Ownership and Impact Surface

| Scenario / entry             | Sole owner / submit path                                | Persistence and initialization                                     | Impact level   |
| ---------------------------- | ------------------------------------------------------- | ------------------------------------------------------------------ | -------------- |
| New / current Session input box | useDraftConfigControl → Submission → CLI admission   | composerDraftStore only saves text; Recent only updated on accepted | must-inspect   |
| New Task / project and group menus | workspace UI store's draftProjectId / draftTaskGroupId | Current creation intent stays in memory; saved with the draft when text exists, phone cold restore only reads text drafts | must-inspect   |
| First share import           | navigation params → Composer owner                      | One-time init config in memory only; no fake disk draft, no Recent modification | must-inspect   |
| Offline page and refresh     | composerDraftStore's read-only result                   | Only restores text drafts, no new offline queue                    | should-inspect |
| Automation, subagent, accepted queue | Original record / CLI owner                     | Does not consume Composer drafts, does not change the frozen Submission | invariant-only |

Shared behavior is draft read/write and effective model resolution; new reads Recent, an existing Session reads its own Snapshot, the two not unified into a global config. Permission/Plan restore follows the current Session Snapshot; historical grants are only used to identify new changes within this open cycle, not stored in drafts.
Workspace isolation always uses `workspaceIdentity?.trim() || workspacePath`; desktop continuous and phone replayable transport, shared-host, owner/lease and queue protocols unchanged. No new Host/Agent state or sync timers added.

Recent's scope is unchanged: a new task within the same project/workspace inherits the most recently accepted config; the current global uncategorized new task allocates a new working directory, not auto-copying another workspace's Recent. Desktop regressions explicitly create from the same project entry, avoiding mistaking a workspace switch for empty-draft restore.

## Implementation Order

1. Update spec, catalog, coverage; write storage and Hook regressions first and observe the old implementation fail.
2. Converge the project/group current creation intent into the existing workspace UI store, migrating callers that used to read them from the empty draft; first share import becomes a temporary handoff.
3. The storage entry uniformly filters empty bodies and cleans old records; the Hook re-initializes the empty input box at the New Task lifecycle boundary, keeping the current edit and the scope guard for late ACKs.
4. Update existing empty-draft tests and extend the desktop pending E2E; run necessary gates and commit.

## Cases and Pruning

| ID   | Preconditions and operation                                             | Assertion                                                               | Layer / status                                  |
| ---- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------- |
| TD01 | Brand-new input box only selects yolo + A, then switch away/refresh     | In-memory current selection usable; no draft in localStorage, reopen initializes from the default source | storage + Hook / accepted                       |
| TD02 | First send yolo + A; open a blank page once; back to the original Session change to build + B and submit; new again | Recent is build + B; new page same value, no blank persistent record; real button and model switch | Desktop E2E / accepted pending                  |
| TD03 | Type text and change permission/model, switch Session and return/refresh | Restores text and model; existing Session permission/Plan use the current snapshot; Recent unchanged | Hook + Desktop E2E / accepted pending           |
| TD04 | Text emptied or only spaces left, then new again                        | Old persistent record deleted, new page per the latest Recent; repeated New Task in the same pane keeps no empty config | storage + Hook + Desktop E2E / accepted pending |
| TD05 | Send success, failure, late ACK with the user already typing the next one | Success only clears the original submission; failure keeps body config; old ACK does not overwrite the new scope/new text | existing submission tests + Hook / accepted     |
| TD06 | Legacy empty records and text records with the same path on a different remote | Only clears empty records; remote identity isolation, text records with bad models kept pending fix | storage / accepted                              |
| TD07 | Select project/group before typing, then type and first-send          | Empty page writes nothing to disk, first send still enters the selected project/group; text can cold-restore | store + navigation tests / accepted             |
| TD08 | First share import, View delay, existing Session reused               | Navigation init writes no empty draft, import still follows new-creation init; user reselection wins, reused does not reset | Hook / accepted                                 |

Pure style, theme and i18n are unchanged, reusing shared controls, not enumerating the full appearance cross product. Models use two legal models of the same provider as representatives; permissions use yolo/build. Queue admission and execution config stay frozen, only verifying the send-draft boundary, not extending queue features. Attachments currently have no cross-restart draft persistence, and this capability is not added.

## Scan Evidence and Follow-up Verification

The codegraph tool was unavailable; exact caller searches traced storage → Hook → SessionPane/Root plus one hop of the project menu and share entry; no codegraph scan is claimed done. The feature graph's existing conversation-model-control lacked the relationship between text-only persistence and the new-creation lifecycle; this round adds semantic nodes. There is no product boundary pending user adjudication; not persisting blanks has been confirmed.

Verification record (2026-10-14, baseline `7d60f53393`):

- Ran TD01/02/04/06 storage and Hook regressions first and observed failures, passing after the change; final `pnpm test:unit:affected` was 301 files, 3,885 cases all passed. Including failure restore, late ACK, new task config inheritance, share import and phone project initialization.
- `pnpm typecheck`, `pnpm lint`, `pnpm architecture:check --changed`, case-local fixture checks passed; Lint is 0 errors (repo's existing 210 warnings). The feature graph's new nodes/edges and source seed checks found no new issues; the graph's existing 4 dangling edges were not extended; codegraph not run.
- Linux Electron + Xvfb, replaying `common.json` and this case's fixture. `desktop-e2e-20261014-093656-755`: TD01/03/04 standalone cases passed (blank not saved, body/permission restored on refresh, spaces emptied, repeated new in the same project); screenshots and JSON are `conversation-session-composer-recent-mode/00-text-only-draft.*` under that run.
- The full I74/I75 + TD02 send chain did not pass: the first input already errors with “草稿会话已切换，请重新发送” (Draft session has switched, please resend), not yet reaching the A→B switch assertion. After temporarily reverting all modified product source to the baseline and rebuilding, the control run `desktop-e2e-20261014-093347-523` errored on first send the same way; the Agent log also recorded the warmed-up session's `loadPersistedEvents / Session not found`. Product source was then fully restored. This round does not modify the warm-up/Host/CLI lifecycle, and TD02's Hook regression passing cannot substitute this E2E.
- Phone only completed shared logic and navigation unit tests, with no real-phone, macOS or Windows GUI verification. E2E stays pending, not auto-graduating to formal/CI; the full send flow must be rerun after the baseline warm-up problem is fixed.

MR integration addendum: after syncing the latest staging's remote directory confirmation flow, the ordinary project entry and remote directory confirmation uniformly read the workspace UI store's `draftTaskGroupId` via `createProjectTask`. Selecting a group in a blank input box must also be passed along with the remote directory confirmation; existing tasks still do not inherit the new draft group.

After syncing baseline `f67f7570ba`, re-verified: project menu 38 cases passed; affected unit tests 304 files / 3,948 cases passed; typecheck, lint (0 errors, 210 existing warnings), architecture passed. The rebuilt Linux Electron run `desktop-e2e-20261014-111418-638` selecting only TD01/03/04 passed 1/1. The full send case was not rerun this round, still keeping the above failure record.

## Simplified Rules After Review (2026-10-14)

The user confirmed: when an existing Session's text draft is reopened, restore the body and model selection, with permission and Plan using that Session's latest Snapshot. Menu selections during the current open period still belong to the Composer; ordinary snapshots cannot overwrite them, and real new grant/Plan tool changes update the corresponding fields per the latest Snapshot. The first matching snapshot only establishes the current state and observation baseline, not replaying historical grants within it. A Snapshot being temporarily absent does not reset the observation baseline; only switching scope/unmounting ends it.

Delete the persisted draft's lastPermissionGrantId, lastPlanTransitionId and initializeFromNewTask; old fields ignored on read. A new Root text draft still restores its complete selection (no real Session yet). First import is explicitly delivered as new-creation init config by the navigation owner; existing Session/reused does not take the import init. Binding the real Session on first send is a migration within the same Composer editing cycle, keeping new input typed during sending; the Session restore rules apply only on reopen after leaving.

First send no longer uses a global seed Map: the current pane only allows migrating accepted results with the same workspaceKey and the same draft generation; New Task, page switch and unmount invalidate old callbacks. Share import init attaches to the existing workspace navigation action, cleared on receipt, discarded on task switch/new creation; not saved as an empty draft. The submit config is still frozen at send time, not changing with later edits.

Reading a draft only parses/filters, not writing localStorage; old empty records are cleaned on explicit write. No text means no save, new creation uses workspace Recent, and Recent is updated when a submission is accepted; the approval box's full access separately updates only this end's same-project permission via the actual grant receipt, see [Permission Approval Spec](../permission-project-approval.md).

This round explicitly does not modify phone project/navigation restore; the shared Composer logic is still used for both desktop continuous and mobile replayable, not changing Host, CLI, queue or transport recovery semantics. The implementation plan is in [State Simplification Plan](../plans/composer-state-simplification.md).

New regressions CS01-08, CS10: historical grants/Plan not replayed; with text restore the latest permission and Plan; live new changes only update the corresponding fields; duplicate/late projections do not overwrite edits; first-send migration keeps new input and old callbacks do not clear the new page; import init is consumed/invalidated with navigation; render reads write zero. CS09 phone project restore is explicitly excluded by the user.

Verification (2026-10-14): new regressions failed first on the old implementation; final affected unit tests 305 files / 3,956 cases passed. Hook/storage targeted 50 cases passed. Browser `share-import-selection.test.mjs` 14 groups passed (import 10 groups, Session restore 4 groups; 390/1200px, Chinese light/English dark), using the real Hook and toolbar, controlled Snapshot, covering switch-back/refresh, history records not replayed, live grants/Plan and duplicate projections. This browser fixture does not represent the real CLI or phone remote chain.

After the Linux Electron rebuild, run `desktop-e2e-20261014-120739-442`, TD01/03/04 passed 1/1: blank not saved, text restored on refresh, default taken for New Task after emptying. `pnpm typecheck`, `pnpm lint` (0 errors, 210 existing warnings), `pnpm architecture:check --changed` passed. The full A→B send E2E still keeps the earlier baseline warm-up block and was not rerun this round; phone project code not further modified, real-phone, macOS/Windows GUI unverified. Cases are still in manual-review/pending.
