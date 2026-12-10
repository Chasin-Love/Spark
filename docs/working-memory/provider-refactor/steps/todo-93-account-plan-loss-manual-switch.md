# Todo 93: notify once when a plan becomes invalid, switch after the user clicks

> Verification ownership update (2026-09-09): the remaining untested/failed/manual-promotion items in this file are handed over to [Todo102](todo-102-verification-debt-closeout.md), closing the independent verification scheduling in this file; historical evidence is kept, and the handover does not mean the tests passed.

> Status: implemented and reviewed; unit tests and the Pro core E2E have been re-verified as passing; items not tested visually on all platforms are at the end. 2026-09-08.
> This item replaces the product ruling in Todo88 R06 of "automatically save a replacement connection when the current connection is found unavailable"; the old implementation and old test pass records are kept as history.

## 1. Problem and final ruling

Air has run evidence: on 2026-09-08 at 14:06:35.055 a personal plan was saved, and at 14:06:35.990 Team was saved again; repeated several times that day. The current root-level observer only checks `current && availability === unavailable`, so manually choosing a plan that is not activated also triggers the automatic fallback.

Final rule: when the same account and the same current connection change from available / pending to explicitly unavailable, notify once and offer a button pointing to a specific replacement plan. Without a click there is no switch and no settings write. A user who manually picks a personal plan that is not activated may stay on it and is not pulled back by the background.

| Boundary                         | Confirmed handling                                                                                  |
| -------------------------------- | --------------------------------------------------------------------------------------------------- |
| Prompt form                      | Reuse the existing Toast, e.g. "当前体验套餐已不可用。" (The current trial plan is no longer available.) + "切换至「具体团队名」" (Switch to "<specific team name>"); not open settings or a menu first and then choose |
| Repeated refresh                 | One invalidation notifies only once; closing the prompt, opening settings and ordinary Provider config refresh do not re-notify |
| Invalid again after recovery     | A new state change, and may notify again                                                            |
| unknown / query failure          | Not treated as an explicit invalidation, the previous determined state is not cleared, and old account facts are not used to judge a new account |
| Manual switch / change account / change Team identity | A new identity builds a new baseline; the available of the old Team must not be compared with the unavailable of the new personal plan |
| Startup                          | The first determined state only builds the baseline; unavailable at startup does not pop a "state changed" prompt and does not automatically replace the saved connection |
| First time with no saved choice  | Keep the existing initialization rule; an old connection pending migration is not a first-time no-choice, and the original migration protection stays |
| No usable replacement            | The same invalidation only prompts the state, offers no false switch button and does not automatically pick a purchase entry |
| Persistence                      | Write the existing providerFamilyConnectionSelections only when the user clicks and the submit succeeds; no dedup field, migration or new config file is added |
| Start hidden                     | The existing Start entry filter on the settings page is unchanged; this item adds no invisible and does not change ProviderConfig.visibility |

The existing action "manually choosing on the settings page saves the connection" is kept here, and this item does not implement the "split browsing a plan from the actual connection into two selections" discussed in the previous round. The bounce-back is solved by removing the automatic fallback; having no entitlement still cannot execute.

## 2. State, observation and commit boundary

```text
现有账号 / 连接设置 + Provider Settings View 变更
                    |
                    v
App 根层观察器（内存；不随设置页开关卸载）
    身份切换 -> 新观察代次，废弃旧建议与在途结果
    首份确定状态 -> 基线，不提示
    同身份 available/pending -> unavailable -> 一次失效事件
                    |
                    v
只读计算具体备选套餐 -> Toast（不写设置）
                    |
                  用户点击
                    |
                    v
校验账号 / 原连接 / 目标身份及当前可用性
                    |
           既有设置服务条件写入
                    |
             既有 Provider 刷新
```

- The observation identity must at least distinguish account principal, Family and the full connection selection; Team includes productId / organizationId / projectId. The account Provider ID alone cannot be used, since two Teams sharing a Provider ID are not the same connection.
- Prompt dedup targets "one invalidation within this observation generation", not the JSON fingerprint of the whole View, and does not rely only on the Toast's short-term dedupeKey. Remember the generation before a request starts; late results from an old account / old selection must not generate a prompt or a write.
- Repeated unavailable is not handled again; unknown keeps the last determined state. If the first state is unknown, wait for the first determined state to build the baseline. available → unknown → unavailable is still one recognizable invalidation.
- The observer lifecycle follows the App account observation, not the page. During implementation check the React effect dependencies, so that ordinary settings updates / language changes do not rebuild the baseline by accident. Only sign-out / account change isolates old facts; no separate polling or retry system is created.
- When the original connection has recovered, the user has switched account/connection, or the target of the button has become invalid, the old button must not submit. Repeated clicks must not produce concurrent switches.
- The button binds to a specific target and full identity and shows the real Team name. Candidate priority reuses the original logic as far as possible, but availability must be confirmed; being present in the team list does not mean the target Team entitlement check has passed. The Team A of the button must not be swapped for Team B, and entitlement must not be judged merely from "has models".
- Split the old coordination method's "compute alternatives" from "write selection". The async query is outside the write queue, and at submit time reuse the settings service's conditional write and check that the account/selection has not changed; no new Repo or persistence lock is created.
- On write failure keep the actual original selection and show the operation failure, without claiming a switch; when the write succeeds but the later refresh fails, admit the settings are saved and do not pretend a rollback. After an old suggestion becomes invalid, close/update the prompt, and do not re-pick a target in the background to keep submitting.
- Not clicking does not modify the original selection; existing entitlement, Registry/Model admission and Effective Selection resolution still apply, and "keeping the selection" must not be used to bypass the execution check.

## 3. Impact Brief

Mode is planning; the change layers are presentation, validation, commit-effect and startup recovery, involving the account connection/settings domain. The persistence structure is unchanged.

| Scenario / UI entry             | Shared implementation and state owner                                     | Source, validation, commit landing                                       | Mode and isolation                           |
| ------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------ | -------------------------------------------- |
| Current plan invalid at runtime / root Toast | useRootOAuthEffects → accountConnectionRefreshObserver; in-memory baseline/invalidation event | Account View determined state; read-only before the click, settingService.update conditional write after the click | Desktop/Web use their own injected services; no remote sync added |
| Manually choose personal/Team/Start on settings page | ModelProviderSection → persistProviderFamilyModeForNavItem | Keep saving the user's explicit connection; the observer changes generation and builds a baseline | No fallback for lack of entitlement; Start visibility rules not extended |
| Restore an existing connection at startup | refreshRestoredOAuthProviderFamilyAfterStartup | Refresh facts, keep existing settings; no longer auto-save a replacement | Distinguished from first-time no-choice initialization and old data migration |
| Click the prompt suggestion     | Existing Toast actionLabel / onAction; reuse alternative resolution       | Same account/original selection/target re-validated, existing settings service authoritative write | Does not batch-change Session, task, Bot or Markdown |

| Level          | Objects checked and semantic relations                                                                                                                |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| must-inspect   | State detection of accountConnectionRefreshObserver.ts; subscription/Toast/lifecycle of useRootOAuthEffects.ts                                        |
| must-inspect   | The shared write path of startup and later coordination in oauthProviderFamilySelectionRefresh.ts, to prevent changing only the observer while startup still switches automatically |
| must-inspect   | Alternative computation in lib/modelProviderFamilyConnectionSelection.ts; full Team identity and actual availability check                            |
| should-inspect | The handoff between manual connection writes, pending selection and saved settings in ModelProviderSection.tsx; the Toast button and failure feedback  |
| invariant-only | Account State/Overlay/Registry layering, Off-Peak/Ticket, model requests and history selection unchanged; no pre-send remote sync added, desktop-continuous / web-remote-replayable unchanged |
| evidence-only  | accountConnectionRefreshObserver.test.ts, Root OAuth recovery tests, Toast tests, the invalidation switch scenario of the old SPMC-08                  |

State authority is still three layers: the persisted Family Connection Selection is the user's choice; AccountProviderState is the real-time fact; Account Config Overlay is the config projection. The observer only consumes facts and makes suggestions, and does not become a source of entitlement. The old coupling of alternative computation and writing needs splitting, and the commit triggers of an explicit settings-page selection and an invalidation prompt are deliberately different.

codegraph currently has no callable tool, so the above paths were checked by reading exact imports/callers to depth 2, without claiming a full-repo scan. Graph drift: the existing surface.provider-settings does not record the root-level plan coordination seed; this time the source/seed and the "to be implemented" invariants are added, and no new Provider state entity is created. The listed tests have not yet been run under the new semantics of this item.

## 4. Ruling record and test plan

2026-09-08: the user asked to remove the automatic jump and prompt only once on change; explicitly chose the button "switch to a specific target", not opening a menu. This round confirms that startup builds only the first baseline, no persisted dedup, and the Start filter is untouched. There are no blocking items awaiting a product ruling.

Dimensions use state transition × identity generation × click timing × write result, with BigModel/Z.ai as symmetric representative cases, not enumerating all brands/models. Theme and language only verify the readability of the existing Toast and the target name; the Toast style is not redesigned.

| Case   | Precondition / action                                         | Must assert                                                 | Evidence / status                            |
| ------ | ------------------------------------------------------------- | ----------------------------------------------------------- | -------------------------------------------- |
| C93-01 | Current available plan becomes unavailable, with a valid alternative | One prompt containing the specific target; settings unchanged before the click | accepted; observer unit test + Electron/disk read, pending execution |
| C93-02 | Repeated same-state refresh, open/close settings page, close Toast | No more prompts, no settings write; opening the settings page is not a baseline reset | accepted; unit test + Electron, pending execution |
| C93-03 | unavailable → available → unavailable                         | The second real invalidation prompts again                  | accepted; state-sequence unit test, pending execution |
| C93-04 | available → unknown → unavailable; initial unknown → unavailable | The former prompts only on determined invalidation, the latter builds the first baseline without prompting | accepted; unit test, pending execution |
| C93-05 | Team manually switches to non-activated personal; switch to another Team; change account | No cross-identity comparison; the personal page stays, no automatic write-back; old async results discarded | accepted; unit test + Electron/disk read, pending execution |
| C93-06 | Saved unavailable at startup; first time no selection; old connection pending migration | The former neither prompts nor replaces; the latter two keep their own initialization/migration boundary | accepted; startup unit test + cold-start E2E, pending execution |
| C93-07 | pending → unavailable; pending → available                    | The former prompts, the latter is not treated as invalid; pending effect is not no-entitlement | accepted; unit test, pending execution |
| C93-08 | Click a specific Team button and click repeatedly             | Write the full identity the button points to only once; after success View/actual connection agree | accepted; service conditional write + Electron, pending execution |
| C93-09 | After the prompt, manually switch away/back, change account, original plan recovers, target becomes invalid | An old suggestion cannot override new intent; no automatic switch to another suggested target and submit | accepted; controllable async unit test + representative E2E, pending execution |
| C93-10 | No alternative, or alternative query fails                    | No fake usable target, no saved purchase entry, no looping prompts/background retry | accepted; unit test, pending execution |
| C93-11 | Save fails after click; save succeeds but refresh fails       | Correctly distinguish whether the actual settings changed; errors visible, no false success/rollback | accepted; unit test + operation-failure E2E, pending execution |
| C93-12 | zh/en, light/dark, narrow-screen prompt and keyboard operation | Target is clear, button accessible; inject the same settings service, no change to phone/desktop message flow | accepted; Toast/layout representative case, pending execution |

Pruning: ordinary config revisions and persistent unavailable do not constitute a new event; network unknown does not constitute invalidation; a non-current plan does not trigger this prompt; Off-Peak has no current and is not added to automatic suggestions; data migration, model remapping, Start entry redesign and claiming "try now" are out of scope.

E2E handoff: before implementation, re-check the existing account fixture/manual review flow per e2e-case-lifecycle; test under isolated data and controllable account responses, without consuming real account quota. Extend the old SPMC-08, revoking its "refresh means automatic switch" expectation, without deleting the invalidation chain coverage. Control timing with events/call completion and disk-read assertions, not fixed sleeps; Mac Electron verifies the click and real persistence, and a narrow viewport does not pass for full phone remote-control acceptance.

## 5. Execution and review record

- [x] Confirm the Air symptom and the current code path, and record this product ruling.
- [x] Create this Todo; link back to Todo88 R06, the current settings spec, the coverage matrix and the feature graph.
- [x] Write the state/startup/click race tests first, and confirm the old implementation fails.
- [x] Separate alternative query from commit, change the observer, startup boundary and Toast action; clean up the superseded automatic write logic.
- [x] Run the affected unit tests, typecheck and lint; verify the C93 key interactions and disk read with isolated Electron.
- [x] Review: check all write callers, check old Toast closure / account identity / Team identity races; re-confirm no new migration and no Start visibility change.
- [x] Fill in the test evidence and uncovered items; commit in the same commit as this record.

### 2026-09-08 Implementation and Review

- AccountProviderState.connectionKey is a digest of the same-round account principal, Family and full connection, contains no plaintext identity/credentials, does not enter Config and is not persisted. Ordinary API/Off-Peak do not add current. Unit tests verify the digest is stable, changes with the account, and Config does not contain the digest.
- An independent root-level hook subscribes to the View, and language/page redraws do not rebuild the baseline. A change of settings/account intent discards the old closure immediately; unknown keeps the determined baseline. No polling, persisted dedup or extra config file.
- Removed the startup/observer shared automatic fallback. An existing selection is not re-chosen at startup; first-time no-selection reuses the original initialization and the pending-migration unknown protection. Active OAuth login and its conditional write regression are kept.
- Suggestions check the existing priority of personal, specific Team, Start; Team entitlement is verified against the full project, and the saved target is fixed. Nothing is written before the user clicks; an old suggestion / recovered original plan / invalidated target is not written, and repeated clicks do not write concurrently.
- On write failure give an explicit retry for the same suggestion; a refresh failure after a successful save is not disguised as a rollback. Long Team names reuse the Toast and allow the button text to wrap.
- Cleaned up the old onConnectionReplaced / onlyIfProviderId parameters, automatic-switch copy and the old automatic-replacement test expectations; the startup cases are consolidated into two Families × three connection kinds, and the independent login race coverage is kept.

Verification: 6 targeted files 57 tests passed, 2 Toast files 11 tests passed; root typecheck passed, lint 0 errors / 40 existing warnings.

Pro isolated directory: /Users/dev/forge-todo93-e2e.88xgST. SPMC second round 4/4 passed, run desktop-e2e-20260908-100921-925. SPMC-08 verified by real run: invalidation does not write, click save fails, manual retry succeeds after restoring directory permissions, and disk read; the daily account directory was not touched.

First round desktop-e2e-20260908-100502-105 was 3/4: 93's SPMC-08 passed, and the old SPMC-02 could not find the refresh button after publishing the balance. Logs confirm the background had obtained the new balance and the button disappeared normally; changed to first verify the card refresh request, then publish the balance and verify convergence with the stable global refresh. Only the fixture order was adjusted, no product change and no swallowed failure; the second round's full claim/navigation/dynamic model edit/selection change coverage is kept.

Not covered: real account entitlement invalidation, real phone remote control, Windows UI; fake account/billing fixtures do not consume user quota. The full zh/en light/dark/phone visuals of C93-12 still need manual review, and a desktop pass does not stand for an all-platform pass.

Final re-verification (including the Toast long-name wrapping change): Pro run desktop-e2e-20260908-101239-586, 4/4 passed. Command run: SPARK_E2E_MANUAL_REVIEW=1 SPARK_E2E_SKIP_AGENT_BUILD=1 pnpm --filter @spark/desktop exec wdio run wdio.conf.ts --spec ./test/e2e/start-plan-manual-claim-experience.test.ts. Both full passes keep real clicks and file assertions; the old automatic-switch results are not used as evidence for the new rule.

### Supplementary review before push (2026-09-08)

The push hook's widened related tests found an omission: `rootAccountRefreshLifecycle.test.ts` mocks React and manually runs only the first effect; after the subscription was split into an independent hook, it actually runs only the intent-invalidation effect, so error reporting has no subscription. The first related regression was 469 files passed, 1 file failed (4721 tests passed, 1 failed, 7 skipped).

Only that test was adjusted: it now mounts the full lifecycle with the real `renderHook`, with platform/broadcast dependencies and account intent filled in; confirmed that the startup refresh error is caught, the subscription still exists and is established only once, and unmount cleans up exactly. No assertion loosened, no production behavior changed, no test rebound by effect index. The targeted two files passed 7/7; the original Pro E2E evidence still corresponds to unchanged product code.
