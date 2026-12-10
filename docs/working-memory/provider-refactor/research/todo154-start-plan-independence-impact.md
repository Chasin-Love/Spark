# Todo154 Investigation: Current Limitations of an Independent Start Provider

> Investigation date: 2026-09-16.
> Investigation code baseline: `c9f959050b8b17e0815f1680d674f09355649da0`.
> The follow-up workspace has fast-forwarded to staging `2772217134`; this investigation and the 17 unit-test evidence items still belong to the original baseline, and line numbers and integration points must be re-checked before implementation. Upstream Todo153 was already taken, so this item was renumbered from Todo153 to Todo154.
> This doc keeps the pre-implementation investigation, not the current code state; implementation was authorized on 2026-09-16, and the final implementation and Pro verification are in Todo154 §8.
> Conclusion destination: [Todo154](../steps/todo-154-start-plan-independent-provider.md); the target design follows [Design V2](../design-v2/design.md).
> This doc only records code facts, differences from existing materials and evidence limitations, without defining implementation candidates as architecture.

## 1. Actual Code Corresponding to the Requirement

| Fact | Code entry | Impact on this requirement |
| --- | --- | --- |
| Each of the two vendors has a fixed Start Provider ID, static Access zhipu-account/start-plan | `packages/shared/src/model-provider-types.ts`, `model-provider-family.ts` | The objects already exist; what the user wants to add is an independent display/use entry, not a new login account |
| Services load OAuth profile/token by brand | loadAccountIdentity and auth injection in `packages/services/src/node.ts` | Start can keep using the current login; no evidence this requirement needs a second OAuth set |
| Start balance query is independent of the personal plan; the balance decides entitlement and the dynamic model set | `packages/services/src/model-provider/codingPlanProviderAvailability.ts` | Removing manual connection cannot remove pending, empty-model and no-entitlement judgments |
| current is computed from the current brand together with selection.kind | `packages/services/src/model-provider/accountProviderConnectionResolver.ts` | With Start unselected, even with entitlement it is not the current execution connection |
| Registry participates in providerExecutable via current !== false | `packages/provider/src/resolver.ts` | The UI showing Start separately cannot make real execution pass |
| All built-in account plans are classified as account-plan; a valid selection requires exactly one current and maps providerId | `packages/provider-node/src/model-selection-facade.ts`, `packages/provider/src/effective-model-selection.ts` | Making Start and Team both current would break model selection; the shared selection strategy must be consolidated |
| Request-time identity requires the current selection to match access.mode | `resolveCurrentAccountAccess` | Only loosening the Registry would still be rejected before auth |
| Start credentials are read from the login tokenSet.forgeJwtToken | `packages/services/src/model-provider/accountProviderRequestAuthService.ts` | No need to add a token copy in Provider Config or the UI |
| family subitems fold to a side key using the Start ID; details locate by the current plan | `packages/ui/src/settings/model-provider-section/useModelProviderNavigation.ts` | An independent Start needs navigation identity and detail resolution adjusted together |
| Clicking Start generates kind:start-plan and saves the family selection | resolveConnectionSelectionForNavItem / persistProviderFamilyModeForNavItem in `packages/ui/src/settings/ModelProviderSection.tsx` | Page browsing currently has an execution-connection side effect |
| The disconnect handler calls OAuth logout | handleCodingPlanDisconnect in the same file | De-connection-ifying Start needs the corresponding action removed, not just copy replaced |
| Login initialization may still select Start, and the restart path protects the old Start selection | `packages/ui/src/root/oauthProviderFamilySelectionRefresh.ts`, `packages/ui/src/lib/modelProviderFamilyConnectionSelection.ts` | Initialization and old-record handling must be planned together |
| The root-level loss observer only finds the first current, and the Toast stores only one notice | `accountConnectionRefreshObserver.ts`, `useAccountConnectionLossNotification.ts` | After coexistence they may miss reminders or override each other; whether to reuse current must include these consumers |

## 2. Verified Call Chains and State Owners

```text
OAuth profile/token + SettingService
                ↓
Account Connection Resolver → Account Source state/Overlay
                ↓
ProviderConfigResolver → Settings View / Registry
                ↓
Node ModelSelectionFacade → Effective Selection
                ↓
ModelFactory → Account Request Auth → Start JWT request
```

- `createNodeModelSelectionFacade` is used by both services' providerRuntime and the CLI protocol entrypoint.
- Account Source re-checks the account/settings before publishing, rejecting late results on change; resetPrevious isolates the old account LKG.
- Each execution Environment uses its own Registry; Host/Worker account-fact sync cannot be changed to whole-Registry sync.
- The settings-page browsing owner is the UI; the paid connection's persistence owner is SettingService; the model original intent keeps each entry's original owner.
- `connectionKey` currently includes selection; if Start no longer depends on a paid connection, removing that identity dependency should be evaluated.

## 3. Differences from Older Materials

| Material | Existing description/state | This round's handling |
| --- | --- | --- |
| [Todo101](../steps/todo-101-concurrent-account-providers-draft.md) | Draft of multiple concrete Account Providers coexisting, explicitly deferred | The user this round only asks for independent Start; the multi-Team/dynamic-instance/drawer scheme is not restored |
| [Todo93](../steps/todo-93-account-plan-loss-manual-switch.md) | Loss prompts only once, switching only on user click | Keep the no-implicit-switch goal; the independent Start button side effects need re-converging |
| `docs/testing/model-provider-restart-connection-e2e-cases.md` I27/MP-R03 | The matrix says Start→Team; the actual test injects Recent and asserts Configured Default | Matrix-code drift; cannot prove a normal Session retains old Start long-term, cannot demand a full migration from it |
| `docs/testing/start-plan-manual-claim-e2e-coverage.md` | Still keeps the early auto-switch history and later rulings | At implementation, update acceptance per the final goal; do not rewrite history as new facts now |
| feature graph's plan-entitlements | The resolveLatestModelProviderFamilyConnectionSelection seed does not exist in the current file; keeps the old Start auto-fallback description | Record drift, converge after the stage stabilizes, do not change the graph this round |

## 4. Write-Back Chain and Correction of the No-Migration Judgment

| Entry | Current code fact | Evidence |
| --- | --- | --- |
| Ordinary Session | applySubmissionExecutionState calls setSessionModelSelection and persistRuntimeModelSelection when an ordinary submission truly starts executing; the execution scope's temporary model is excluded | `apps/spark-cli/packages/core/src/runtime/methods/turn-model.ts:40`, `turn.ts:284` |
| Composer | useDraftConfigControl derives effectiveSelection; captureAcceptedModelSelection writes back in the accepted callback, preserving original scope / user reselection protection | `packages/ui/src/v4/composer/useDraftConfigControl.ts:172`, `:242`, `SessionPane.tsx:1493` |
| Automation | The first dispatch resolves the long-term selection through the target Host and writes the result into the run; the long-term automation.model_selection is not updated by that resolution | `packages/desktop/src/host/automationModelSelection.ts:5`, `host/index.ts:869`, fixRunModelSelection in `packages/services/src/session/automationRepo.ts` |
| Bot | Creates the session after the draft first-send resolution; after binding, reads the Session selection resolution and submits, going through the Session write-back path | `packages/services/src/bots/botsService.ts:4878`, `:4994` |
| Wiki | New generation resolves once, RepoWikiDraftSummary saves modelConfig.modelSelection; failed-page backfill fixes the existing generation identity | `packages/services/src/repo-wiki/repoWikiModelClient.ts:98`, `repoWikiService.ts:369` |
| Explicit Subagent | The profile selection is cloned and resolved for this execution, not modifying the profile; inheritance uses the parent model | `apps/spark-cli/packages/core/src/runtime/helpers/subagent-selection.ts:15`, `runtime/methods/subagent.ts:100` |

The read-only effective-selection function not writing the original input cannot prove the whole submission chain does not write back. The earlier inference of a full Session / draft migration, upgraded connection snapshot and per-storage semantic versioning from this was insufficient investigation by the assistant, retracted after the user pointed out the write-back facts.

The actual evidence of I27/MP-R03: `packages/desktop/test/e2e/helpers/model-provider-restart.ts:133` injects the selection into localStorage Recent; `conversation-session-model-provider-restart-recovery.test.ts:134` asserts recovery to DeepSeek Configured Default. It neither injects the Session's runtime/model_selection nor proves actual users have a residual proportion.

The current format can already save both vendors' full Start Provider IDs. There is no format-level evidence requiring a new data migration; the user confirmed keeping original selections interpreted by the new rules. There may still be long-term configs saving Start that used to depend on the paid mapping; under the new rules they use Start, needing reselection without entitlement. This is a confirmed product boundary, not a fact that "all configs have been auto-corrected".

## 5. Investigation of Newly Recommended Submission Entries

| Entry | Current submission fact | Boundaries relevant to the recommendation |
| --- | --- | --- |
| Conversation | SessionPane's createSubmissionFromComposer / dispatchSendText form a new submission, written back after accepted | Buttons, shortcuts, attachments, new queue / guided submissions need a shared check; cannot send first and recommend after |
| Scheduled-task form | AutomationEditView.submitAutomation calls onSubmit after validation; save-and-run also reuses it | Can prompt once before create/modify model save |
| Scheduled-task run-now | The management store calls runAutomationNow with only automationId, no this-time selection parameter | The user ultimately excluded this entry, no protocol expansion |
| Wiki | RepoWikiPane.generate forms a new request; regenerateFailedPages is another fixed-generation-identity path | Manual new generation included, failed-page backfill and auto-refresh excluded |
| Custom Subagent | SubagentForm.handleSubmit calls onSave after validation | Create/modify explicit model save can attach; other field changes do not prompt |
| Built-in / plugin Subagent | Shares SubagentModelOverrideControl, handleValueChange → persistConfig saves on change | Model selection is the submission; adjusting only thinking strength, inherit/default or enable/disable excluded |
| Bot / background execution / idle time | Each has independent owners for its submission and execution semantics | The user excluded the recommendation, not changing existing execution paths |

Concrete sources: `packages/ui/src/v4/SessionPane.tsx`, `settings/AutomationEditView.tsx:1769`, `store/automationManagementStore.ts:424`, `repo-wiki/RepoWikiPane.tsx:795`, `settings/SubagentsSection.tsx:588`.

Balance sources already exist: `UsageEntitlementSnapshot` and `startPlanQuotaBuckets.ts`: match multiple effective buckets by model, unknown counting as neither 0 nor positive balance. The current `useV4SessionQuotaBanner` query's enabled depends on Start being selected, so this hook cannot directly serve as the data source for paid-model recommendations without adjusting its read conditions. Registry executability plus entitlement=true also does not alone prove a usable balance exists.

The graph's model-selection node describes multiple entries sharing effective-selection reads, but has no edges for this round's new submission recommendation and persisted preference; the new edges stay a graph delta to distill after stabilization, and the graph is not rewritten in this read-only investigation. The global observer currently finding the first current still holds; the final plan observes only paid connections, not adopting the multiple-global-notification candidate.

## 6. Verification and Limitations

Run on 2026-09-16 to verify existing behavior:

```sh
pnpm exec vitest run packages/desktop/test/automationModelSelection.test.ts packages/provider/test/facades.test.ts
```

Result: 2 files, 17 items passed. The Automation test explicitly verifies the effective selection can change the Provider, but the original config providerId is unchanged; the Facade test verifies the resolution result does not write the original input. These, together with the Session / Composer write-back, form per-entry evidence and cannot substitute for each other.

- No callable codegraph; verified through precise search, imports and key-caller reading, not claiming to exhaust all dynamic paths or real user data.
- No new behavior implemented, no new-feature E2E, real account requests or online data audits executed; real credentials and task data untouched.
- The first-round environment lacked typescript, and a later mistaken start of implementation prep failed dependency installation at the cpu-features / node-pty native compile stage; after that the pure unit tests above ran, and architecture:check --changed once passed. The old "all tools still lack dependencies" statement is stale; run the necessary checks per the actual environment at implementation.
- The two test drafts once written from a misunderstanding of the user's expression have been deleted, with no business implementation or test changes kept, and they are not counted as delivered cases.
- No-migration is the plan jointly supported by the current format facts and the user's final rule; it does not guarantee unchanged execution effects for all long-term configs depending on the old mapping, and no auto-correction logic was added from it.

The current goal and acceptance are maintained by [Todo154](../steps/todo-154-start-plan-independent-provider.md); research does not establish another to-implement plan.
