# General/coding mode: impact surface and verification

## UI mode switch tracking acceptance (2026-10-28)

See the contract in [Business tracking](../monitoring/business-monitoring.md#界面模式切换-ui_mode_switch2026-10-28).
It reuses MODE-01 of the formal case `packages/desktop/test/e2e/ui-shell/navigation/general-coding-mode.test.ts`,
checks fields through real UI operations at the final `/event/report` transport boundary; MODE-02/03 keep verifying panel and PTY retention.

| Scenario | Expectation and evidence | Current status |
| --- | --- | --- |
| Settings, avatar menu, Onboarding actual apply | the three existing region, ck, previous_ui_mode / ui_mode are correct | MODE-01 passed |
| Same-value selection, refresh, onboarding draft and close | no event added | MODE-01 passed |
| Shortcut outside/inside onboarding, and a same-value submit after it | the mode does change but is not reported, a same-value submit does not backfill a report; later menu events use the live old value | MODE-01 passed |
| Cross-window broadcast, retry after async preference save failure | a broadcast is not reported, a same-value retry is not reported twice | no matching fault/multi-window E2E this round, only the call chain was checked |
| Phone Web and production ingestion | the phone allowlist is kept and no new egress is added; the server receives correctly | real phone and production ingestion not verified |

The retired App business unit tests are not restored. The E2E read function only collects events, the wait condition only checks the count, and after the run
the event type, source and before/after mode are asserted together, so a field error is not wrapped as a wait failure during polling.

This round's macOS desktop, Chinese, dark theme E2E passed 2/2, with the run identifier
`desktop-e2e-20261028091729374-p35453-b6ac858286a53e69`, and the evidence is at
`packages/desktop/.e2e-artifacts/<运行标识>/summary.md` (<运行标识> is the run identifier). Windows, Linux and the light theme were not run.
The root type check, E2E type check, lint and architecture check passed; the affected-project test selection result is 0 items.

## Feature Summary

| Field                         | Value                                                                                                   |
| ----------------------------- | ------------------------------------------------------------------------------------------------------- |
| Developer intent / capability | M1 display differences between general and coding mode, and panel retention                                                                   |
| Change layer                  | presentation、option-source、draft-default、validation、persistence                                     |
| Operating mode                | implementation-handoff；finish the closing verification per the confirmed product semantics                                                  |
| Primary seeds                 | `createZCodeStore`、`useIsGeneralMode`、`useAppPanels`、`ToolCallBlockComponent`、`ConversationRowView` |
| Out of scope                  | model prompts, artifact management, unified file preview, settings button displacement, changing the continuous/replayable protocol                       |

## UI Surface Matrix

| User scenario / UI entry      | Shared implementation                                                 | Display/authority owner, default and landing point           | Validation / commit action                     | Mode boundary / isolation invariant                      |
| ----------------------- | -------------------------------------------------------- | ------------------------------------- | ----------------------------------- | ------------------------------------------ |
| Settings appearance / avatar menu switch | `settingsCodePreview` / `WorkspaceSidebarFooter`         | SparkStore; default coding; localStorage | setInterfaceMode / existing broadcast         | shared by Desktop/Web; does not change task mode, model or permissions |
| View commands and file changes      | `ToolCallBlocks` four renderers                           | raw tool node, display derived only            | canToggle/forceOpen、title and detail filtering | raw results are not deleted; file clicks still use the existing preview     |
| Thinking / final answer         | `ConversationRowView` / `MessageResponse`                | raw row; code preview preference                | thinking raw text display, forceCodeWrap         | applies to both streaming and completed; not written back to the original                |
| Status Git area / turn summary  | `conversationStatusPanelModel` / `ConversationTurnGroup` | raw Git and task projection                   | hide Git model / summary               | does not stop Git queries or rewrite the repo                  |
| New review/terminal           | `AnimatedSidePanePanel` / quickPick / Terminal           | useAppPanels；existing tabs and terminal state      | filter options, block creation                  | opened items are kept; existing close still works               |
| Open externally                | `WorkspaceEditorButtonGroup` / openWithEditors           | installed programs / existing selected preference             | filtered to the file manager                    | does not overwrite the saved editor preference                     |
| Dev settings isolation            | SettingService                                           | explicit home override / fallback to the original environment           | existing get/update                     | compatible with the original path when no override is configured                     |

## Shared And Divergent Behavior

Shared components read the same mode preference. Candidate filtering and display rules are executed per entry; opened tabs and terminals keep independent owners. No new remote config, runtime commit action or recovery semantics. The Web limit of having no native editor/browser is kept; the phone does not re-verify Desktop's native launch capability.

## Feature Relationships

| Rank           | From -> Semantic edge -> To                                   | Reason and evidence                                             |
| -------------- | ------------------------------------------------------------- | ------------------------------------------------------ |
| must-inspect   | Preference -> projects-to -> conversation/settings/panel entries                     | all useIsGeneralMode callers and createQuickPickCommands |
| must-inspect   | Mode switch -> must-not-mutate -> opened panel state                 | useAppPanels returns the raw sidePaneState / isTerminalOpen   |
| should-inspect | Mode -> projects-to -> code wrapping, Git area                       | MessageResponse、conversationStatusPanelModel          |
| conditional    | Dev environment -> persists-to -> independent settings directory                       | SettingService.resolveUserHomeDir                      |
| invariant-only | UI preference -> must-remain-isolated-from -> Agent / remote stream | no changes to the shared protocol, runtime or relay                     |
| evidence-only  | Unit tests / pending UI E2E -> covered-by -> the cases in the table below             | unit tests are not end-to-end proof for remote control                                 |

## State Owners And Commit Sinks

See the state diagram in the [feature spec](../ui/general-coding-mode.md). SparkStore owns the mode; useAppPanels/taskSidePaneMemory owns the panels; TerminalSession owns the PTY; CLI/runtime owns the raw task data. The settings service environment fix only changes the config location under an explicit Dev home.

## Must-Preserve Invariants

A mode switch does not close the PTY, lose tabs or the selected item, change the raw text, change the saved wrapping preference or trigger a model request, and does not spread the phone replayable recovery semantics to the desktop continuous.

## Codegraph Evidence

The current tool environment has no codegraph service or CLI; the codegraph depth-2 scan was not run. Exact rg and the current diff were used to trace shared symbols, direct callers and tests, and completion of a code graph scan cannot be claimed.

## Graph Drift Candidates / Graph Delta

The existing semantic graph does not include the interface mode; capability, preference owner and entry relations are registered within the confirmed scope. The graph does not record the unimplemented proposal of "unified opening of file content by file name". The mechanical parsability of code seeds is verified separately, and codegraph verification is still unavailable.

## Boundary Decisions / Clarification Log

- accepted: the user requires the name general/coding mode; general hides technical entries and keeps already opened panels.
- accepted: the user confirmed it works at present and it enters the stage of adding tests and docs before commit; do not commit or push proactively.
- ignored: unified file name preview, which still follows the patch/file rules; a discussion is not mistaken for new implementation in this change.
- pruned: the full permutation of different models/providers, since the mode does not take part in requests; represented by the UI preference and the unchanged tool records.
- pruned: the full permutation of theme × language × workspace; this round's desktop coverage is Chinese with the default theme, the hook case for remote identity covers shared state retention, and native multi-platform and phone remote control are left to verification in real environments.

## Accepted Cases / Coverage Matrix

| ID      | Setup                                     | Action                      | Assertions / non-UI evidence                                 | Verification entry and status                           |
| ------- | ----------------------------------------- | --------------------------- | ------------------------------------------------------- | ---------------------------------------- |
| MODE-01 | No value/old value/illegal value                          | Initialize and switch                | default/compat normalization correct, preference saved, no broadcast echo                 | unit passed                              |
| MODE-02 | coding，bottom terminal and git/terminal tabs open | coding -> general -> coding | same tab id, active item and collapsed state kept; close still works; creation is controlled | hook passed; pending Electron 2/2 passed |
| MODE-03 | general，empty side panel                       | view the start page/add/command menu    | no review/terminal, the new button is hidden, the browser entry is kept        | unit passed；pending Electron 2/2 passed |
| MODE-04 | Execute/edit tools, running/completed/failed           | Switch mode                    | detail visibility changes, failure state kept, raw node unmodified            | unit passed                              |
| MODE-05 | Thinking raw text wiring, reply contains code                  | Project and switch back                  | thinking restores the raw wiring; reply wrapping does not overwrite the saved preference                | unit passed                              |
| MODE-06 | Git status and installed editors                    | Switch mode                    | Git area hidden, file manager kept                              | unit passed                              |
| MODE-07 | Explicit Dev home / ordinary home                 | Update settings                    | writes only the target settings path, does not pollute the real home                       | service unit passed                      |

## Planning Handoff / E2E Handoff Notes

- UI E2E: `ui-shell/manual-review/pending/general-coding-mode.test.ts`; no model request, no provider response needed.
- Existing conversation data rendering is covered by component unit tests; this change does not fake model output to pass for real network verification.
- The E2E uses an independent test home and the framework's run-scoped process; it does not operate the user's development instance.
- The new E2E stays pending; whether it is promoted and added to the Docker suite is handled separately according to the lifecycle.
- No need to ask again about confirmed semantics. Remaining scope: native Windows/Linux, real phone remote control and the code graph scan.

## Verification Results

2026-09-11, macOS arm64, Node 24.14.0 / pnpm 10.33.2; baseline `042a36cad2`.

- Related unit tests before removing the thinking filter: `vitest related --run` was run on the files actually changed in the working tree, 410 files passed, 4119 passed / 3 skipped. This is not the empty-scope result of comparing only the committed HEAD.
- Targeted unit tests before removing the thinking filter: 8 files, all 121 passed (overlapping with the related unit tests, counts are not added). They cover preference normalization, persistence, no broadcast echo, panel owner, running/completed/failed tool display, thinking fences, the reply code container/copy/wrapping entries, Git projection, editor filtering and Dev home isolation.
- Independent Electron: the pending spec on this page passed 2/2. It actually created a review, a side terminal and a bottom terminal, and after switching modes verified that the tab id/selected item are unchanged, the existing PTY output is independently marked and close works; it also verified the settings page/avatar menu/refresh preference.
- `pnpm lint`: 0 errors, 41 warnings; no lint warning was found in the files added this time.
- `pnpm typecheck`, `pnpm --filter @spark/desktop typecheck:e2e`, `pnpm architecture:check --changed`: passed, with 0 new architecture violations.
- `pnpm verify:pre-push`: passed; since no commit has been created yet, its affected stage compares `origin/staging..HEAD`, which is empty, and was skipped. The working-tree related unit tests above verify the current uncommitted code, and a real push must still go through the hook again.
- Format check on changed files: 44 files passed; the three existing large catalogs/matrices also have format problems on HEAD, and only this coverage index was appended without reflowing all their historical tables. `git diff --check` passed.
- Baseline check: at the start of work it was fast-forwarded to the staging fetched this round, and the final `--no-fetch` check is in sync. The final online fetch failed with a connection timeout to `git.example.invalid:443`, and the remote should be refreshed again before commit/push.
- Graph YAML, node relations and the existence check of code seed files/symbols passed; no codegraph scan was run.

### Verification after removing the thinking code filter

Per the latest product decision, the thinking code filter function and its 7 filter unit tests were deleted, and `ReasoningRowView` is restored to the same raw text wiring as staging; the original Markdown rendering and collapse behavior are unchanged.

- Targeted run of `interfaceMode.test.ts`, `v4ConversationRowViewUserEdit.test.ts`, `messageResponseStreamdownMode.test.ts`: 3 files, 83 passed.
- `pnpm lint`: 0 errors, 41 warnings; `pnpm typecheck`, `pnpm architecture:check --changed` (0 violations) and `git diff --check` passed.
- The Electron E2E was not rerun this round; the E2E results above are from before the filter was removed.

### File context menu scope adjustment

Per the latest product decision, the mode filtering of the answer file link context menu and the temporary test mock were withdrawn; answer file links and the left sidebar file tree both keep the original full external app candidates and remote availability limits. The mode filtering of the top 打开 (Open) button is kept.

After the withdrawal, targeted unit tests passed in 3 files, 48 tests; lint (0 errors, 41 warnings), typecheck, architecture check and `git diff --check` passed.

### Verification after syncing staging (2026-09-11)

- Fast-forwarded from `042a36cad2` to the `origin/staging` fetched online this round: `87d6a7b2fc`, bringing in 81 commits.
- The original uncommitted changes and the 8 untracked feature files were all restored; for the two conversation test directory docs, conflicts kept the upstream content and appended the mode section. The demo directory `mode-output-demo1/` is kept.
- `pnpm install --frozen-lockfile --prefer-offline`, `pnpm typecheck`, `pnpm lint` (0 errors, 41 warnings), the architecture check (0 violations), the baseline freshness check and `git diff --check` passed.
- Working-tree related unit tests: 413 files, 410 passed / 3 failed; 4157 passed / 4 timeout / 3 skipped. The timeouts involved auto update, settings writes and SSH config reads.
- After the first round, the 3 test files above were rerun alone with `--maxWorkers=1`: 93/93 all passed, without loosening the timeout limits and without changing the corresponding business logic. The two rounds overlap, so counts are not added.
- The full Electron E2E was not rerun this round; the E2E evidence above belongs to the old baseline. No commit was created or pushed.

### How to run and evidence

First run from a clean build (the repo dependencies must already be installed):

```bash
SPARK_E2E_MANUAL_REVIEW=1 \
SPARK_BUILTIN_PROVIDER_CONFIG_FILE="$PWD/config/provider/zcode-builtin.json" \
  mise exec -- pnpm --filter @spark/desktop test:e2e -- \
  --spec './test/e2e/ui-shell/manual-review/pending/general-coding-mode.test.ts'
```

This round first completed the full E2E build, and later test-only changes reused the build with the framework's `SPARK_E2E_SKIP_BUILD=1 SPARK_E2E_SKIP_AGENT_BUILD=1`. An explicit provider config keeps the test launch from falling back into a remote config initialization that cannot finish; it does not change model responses and sends no conversation request.

Electron pass report: `packages/desktop/.e2e-artifacts/desktop-e2e-20260910161155755-p86485-1e1dbe00b0b94651/summary.md`.

Local results are under `.cache/concise-professional/`: `prep-related.log`, `mode-unit-final.log`, `mode-e2e.log`, `prep-lint.log`, `prep-typecheck.log`, `prep-e2e-typecheck.log`, `prep-prepush.log`. The logs are local verification artifacts and are not included in the commit.

Failure diagnosis: the first run got stuck at startup config initialization; one WebDriver session creation timed out. The first draft of the mode test also used a DOM click to open the Radix trigger, and then switched repeatedly without waiting for the old menu to exit. It finally changed to real clicks and waiting for the old menu to unmount; no fixed sleep was added, and the product logic was not changed for these test problems.

### Coverage not yet claimed

Windows/Linux native runs, real phone remote control, other languages/themes, and Docker replay/CI admission are not yet verified. The new E2E stays pending and must not be written up as formal CI coverage; unified file preview for file links is still out of scope for this implementation. `mode-output-demo1/` is a manual test artifact, kept locally and excluded from the commit.

### MR readiness recheck (2026-09-14)

- Baseline: `c71d91499b`, target `origin/staging` is `2408407197`; the online baseline check passed.
- `pnpm typecheck`, `pnpm lint` (42 warnings, 0 errors), the architecture check (0 violations) and `git diff --check` passed.
- First round of related unit tests: 418 files passed, 4163 tests passed, 3 skipped; two remote-control test files failed to load because the local Electron executable was missing. After the E2E startup flow finished installing Electron, the two files rerun on their own passed 74/74.
- The current Electron mode case passed 2/2. The recheck fixed two interaction assumptions in the test itself: the xterm hidden textarea cannot be clicked directly; clicking before the Radix menu exit animation ends would hit the browser entry by mistake. It now waits for the menu to unmount, clicks the visible terminal and checks focus, without changing the product implementation or adding a fixed sleep.
- Pass report: `packages/desktop/.e2e-artifacts/desktop-e2e-20260914125059185-p5323-92d9bc8a33e5b101/summary.md`; screenshot: `packages/desktop/.e2e-artifacts/general-coding-mode/general-mode-pty.png`. Both are local verification artifacts, and the screenshot is delivered as an MR attachment.
- Covers macOS, Chinese, the default dark theme; end-to-end combinations for phone remote control, Windows/Linux and other languages/themes are still unverified. The full pre-push hook keeps running at push time, and the gate is not skipped.

### UI Shell case promotion

The user confirmed acceptance, so the two tests MODE-01 and MODE-02/03 in the same file were promoted to `packages/desktop/test/e2e/ui-shell/navigation/general-coding-mode.test.ts`, with the helper relative path fixed and the directory and matrix references synced. The pending path and status above are kept as the historical verification record.

The existing `e2e:promote` script only supports conversation-session, and its dry run rejects ui-shell paths; this time the files were moved directly within the original domain, without changing the script or moving them into the wrong domain. The case only operates the UI and the local PTY and sends no model request, so there is no case-local model response fixture. A run on the formal path does not use `SPARK_E2E_MANUAL_REVIEW`. Docker preset admission has not been run, and Docker CI coverage is not claimed.

Promotion verification: the macOS formal path passed 2/2 (manual-review not enabled), report `packages/desktop/.e2e-artifacts/desktop-e2e-20260914135304096-p28302-df659cf52d0d2fbd/summary.md`. typecheck, desktop typecheck:e2e, lint and the architecture check passed. The extra conversation coverage audit failed; after temporarily restoring all changes of this round to HEAD and rerunning, the audit output was exactly the same, confirming existing drift in the stats/generated docs, and this change added no new audit failure.
