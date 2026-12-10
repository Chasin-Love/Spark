# Todo 78: Consolidated Closeout of Provider-Related Desktop E2E Test Debt

> Current status (2026-09-09): this verification Todo is closed; remaining items are solely carried by [Todo102](todo-102-verification-debt-closeout.md), no longer scheduled independently. The states and failures below are historical records; closing does not mean the original failures passed.

> Status: completed (the Air closed out the executable regression; off-peak tasks keep a clear fixture/Account entitlement blockage)
>
> Date: 2026-09-04
>
> Execution environment: the standalone clean worktree `/Users/dev/Desktop/projects/z-code-e2e` on the MacBook Air; all later Provider/Desktop E2E temporarily run on that machine.

> Baseline: whatever commit under verification is synced to that worktree; never reuse old commits or uncommitted changes from the original `z-code` directory on the Air.

## 1. Purpose

Consolidate the "pending real Mac run" items previously scattered across Todos 34, 40, 62, 73, 75, 77 and the off-peak-task Todos into this one. Later, only the list in this Todo judges test debt; no duplicate scheduling in old Todos.

This Todo only owns real runs, failure localization and necessary fixes of Desktop graphical E2E; it does not reopen core Provider/Conversation E2E that already have passing evidence, and does not count static typecheck, fixture check or build success as graphical E2E passes.

## 2. Failures Found This Round

| Case | Current result | Direct symptom | Follow-up |
| ------------------------------------- | -------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `MP-UI-06` model settings reasoning tiers and Mapping | failed | the test expected English "Model capabilities", the run language was Chinese, and the actual was 「模型能力」 (Model capabilities) | check whether the case should assert in the current language; if only the assertion is wrong, fix the test, not the product copy |
| `QR-E2E-09` first-chance reminder | failed | no opportunity badge, reminder or corresponding request on the page | check opportunity data injection and display conditions; confirm the fixture before deciding whether to fix the test or the product |
| `QR-E2E-10` expiring-opportunity reminder | failed | no expiring reminder or corresponding request on the page | localize together with QR-E2E-09, avoiding separate preparation logic per case |
| `off-peak-automations-home-layout` | failed | the off-peak task creation entry did not appear | check whether the gray-rollout/mock precondition still holds; do not change off-peak business assertions before it hits |
| two `off-peak-create-manage` cases | failed | creation entry missing; the second case had not switched to the expected workspace | confirm the entry precondition and the workspace-switching issue separately, and whether they share one test-environment problem |
| `off-peak-limit-pre-gate` | failed | the creation entry did not appear | shares the same entry precondition with the other off-peak cases; fix it or record the blocking cause |
| `SE-01` Subagent create/edit persistence | failed | the generated Subagent Markdown does not match the form content | check the current form and persistence semantics, and whether the test still uses old fields or an old directory snapshot |
| `SE-02` Subagent default effort | failed | default effort was written into `agents-state.json` without being touched | judge against current product semantics whether this is a real regression or an old test expectation |
| `SE-03` deleting the selected model | failed | the generated Subagent Markdown does not match the form content | share the localization result with SE-01, avoiding a separate compatibility branch |

The originally recorded 30 passing, 10 failing, 1 skipped came from the pre-migration summary and cannot serve directly as the current baseline result.

First-round results completed in the standalone MacBook Air worktree on 2026-09-05:

- Settings page `settings-ui-polish.test.ts`: 7 passing, 1 skipped. Old language, model-enabled-row, capability-count and default-value assertions were cleaned up along the way; no product code was changed.
- Repo Wiki settings and generation: both specs passed.
- Off-peak tasks, 3 specs: all stopped at the creation-entry/workspace precondition, never reaching business assertions; concretely, the gray-rollout entry did not appear and the workspace did not switch.
- Subagent settings: reached business assertions but 3 failed, involving the Markdown field snapshot and whether untouched default effort is written into state; keep checking against the current persistence contract.
- The full QR opportunity suite has not produced a valid result; the last Air run was blocked by leftover Electron E2E processes and needs a separate rerun after cleanup.

On 2026-09-05, after cleaning up leftover processes, QR and Subagent were rerun:

- `coding-plan-team-usage.test.ts`: 16 passing, QR-E2E-09/10 failed. Both entered the Composer, but the current page has no Context usage trigger, opportunity badge or reminder; product code unchanged for now, kept as independent test debt on QR opportunity data/display conditions.
- Subagent `settings-subagent-create-edit-persistence.test.ts`: the original test used the old `model`/`thoughtLevel` Markdown snapshot. The test was updated to the current `modelSelection` serialization contract and the wrong `skipProvider` precondition was removed; SE-01 passed. The original SE-02 expectation contradicts the current design: switching models materializes the catalog default reasoning of that model (`max` in this verification round), and the test now verifies that semantics; SE-03, when run standalone, is still blocked because the model-deletion entry cannot find the target model, and needs UI diagnostics before deciding whether it is a locator problem.
- Off-peak tasks, 3 specs: even run standalone they still stopped at the gray-rollout creation-entry precondition, never reaching business assertions; currently recorded as blocked by E2E fixture/Account Provider availability, without changing off-peak business code.

The runtime evidence of the Off-Peak blockage (Air first-round logs) further confirms: at Host startup the Registry contains two hidden Off-Peak Providers, but the account connection snapshot marks them and all other account Providers as `entitled:false`; `resolveOffPeakClientConfig` in mock mode still requires the projected Registry to have a usable model, and the mock only replaces exposure/plan state without faking Account entitlement. So the missing entry happens at the Account Provider availability layer, never reaching ticket availability or the task business chain. To continue, a standalone Coding Plan entitlement fixture/availability mock must be added; do not only change off-peak UI assertions or production model-selection logic.

On 2026-09-05, `coding-plan-team-usage.test.ts` was rerun on the Air: 18/18 passed, including CTP-01~11 and QR-E2E-01/02/03/04/09/10. To make the opportunity-reminder cases reflect the real user path, the test first selects BigModel Coding Plan through the Composer model picker, then reloads the Renderer; the urgent opportunity mock was also changed to offer the next 120 seconds on every status response, avoiding a full Electron restart/build time expiring the 179-second opportunity with a fixed start time. Both are E2E fixture/preparation fixes, with no production code changed.

On 2026-09-05, the Subagent spec was run again on the Air (after syncing the latest test helper):

- `settings-subagent-create-edit-persistence.test.ts`: 3/3 passed.
- This round only fixed the E2E contract: the model row is now shown by a text element with `data-testid`, and the helper reading both text content and input value was deleted; with no explicit reasoning, the top tier `max` is materialized per the current design. No product runtime code was changed.
- The SE-03 pass confirms that after deleting the selected model, the Subagent keeps the historical model copy and does not restore candidates; the earlier failure was a test locator and old assertions, not a Provider/Registry product regression.

On 2026-09-05, `coding-plan-team-usage.test.ts` was run again on the Air (after adding CTP-02B):

- `desktop-e2e-20260905-051133-051`: 19/19 passed.
- CTP-02B independently confirms the sidebar avatar shows the currently confirmed Team Plan label (`团队`, "Team"). The case covers the graphical verification requirement of Todo 73; no product code was changed.

## 3. Scope Closed Out from Old Todos

### 3.1 Closed

- Todo 34: the three formal Repo Wiki E2E have passed on this baseline.
- Todo 40: Provider upgrade, main Coding Plan quota scenarios and Automation creation management have passed; QR-E2E-09/10 are still handled per the table above.
- Todos 62, 75, 77: model settings, Template creation and reasoning-tier graphical E2E are uniformly covered by `settings-ui-polish.test.ts`; only the language assertion issue of `MP-UI-06` remains.

### 3.2 Recorded Remaining Environment Blockages

- Todo 73: independently covered by CTP-02B and passed on the Air; no longer scheduled as duplicate test debt.
- Todo 09 and off-peak task closeout: the three specs never entered business assertions because the entry gray-rollout/mock did not hit; kept as fixture/Account entitlement blockage per the table above.
- Subagent settings persistence: SE-01~03 have passed on the Air; no longer scheduled as duplicate test debt.

The 45 Provider/Conversation macOS run evidence entries recorded by Todo 57 remain valid; real SSH Remote cases stay blocked for lack of credentials, and this Todo does not fake a pass.

## 4. Execution Order

1. First handle test preconditions or language assertions that do not touch product semantics, confirming with standalone runs.
2. Then localize the mock/gray-rollout data of QR and off-peak tasks, confirming whether it is a test-preparation problem or a product display-condition change.
3. Finally re-check the rerun Subagent persistence and the Todo 73 sidebar case results; change production code only when the evidence is clear.
4. After each group, re-check whether failures truly reach business assertions and whether new Provider/Selection branches were introduced, before entering the next group.
5. Finally, re-run every case listed in this Todo in the standalone MacBook Air worktree, recording passes, failures, skips and environment blockages; unresolved items must keep their reasons.

## 5. Acceptance Gate

- Every case in this Todo has an independent MacBook Air WDIO result, or an explicitly recorded precondition blockage.
- Test failures, missed test preconditions and environment blockages are recorded separately.
- Do not change Provider, Registry, Overlay or model-selection semantics to turn assertions green.
- If interaction code is changed, add the corresponding Desktop E2E and run the affected unit tests, `pnpm typecheck` and `pnpm lint`.
- After completion, change the "pending real Mac run" descriptions in old Todos to point at this Todo, avoiding duplicate test-debt lists.

## 6. Current Execution Conditions (2026-09-04)

- The current code workspace is Linux; formal Desktop E2E uniformly uses the standalone MacBook Air worktree, never reusing the original `z-code` directory on the Air.
- Do not masquerade Linux static checks or old-commit results as graphical evidence; real SSH Remote cases are still handled per the credential blockage recorded in Todo 57.
