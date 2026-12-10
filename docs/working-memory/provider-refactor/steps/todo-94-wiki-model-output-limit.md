# Todo 94: Wiki Removes the Manual Max-Output Setting, Uniformly Using the Model Limit

> Verification ownership update (2026-09-09): this document's remaining under-tested/failed/manually-promoted items are uniformly handed over to [Todo102](todo-102-verification-debt-closeout.md), closing the standalone verification schedule in this document; historical evidence is kept, and the handover does not mean the tests pass.

> Status: implementation, re-review, local verification, and Pro production Electron E2E complete; 2026-09-08. Phone/Windows real-machine re-verification remains outstanding. Execution evidence is in [94–97 execution record](../research/todo94-97-execution-and-review.md).
> Confirmed by the user: uniformly use the model Limit throughout; delete the manual max output, the Catalog/Page separate budgets, the body halving, and the special raise-budget retry. Keep truncation detection and ordinary failure retry.
> 2026-09-09 storage-decision addition: the user asked to keep the published old field for practical rollback; normal saves keep the old Wiki / Draft maxOutputTokens original value, but the new version no longer uses or generates this preference. See [Todo104 §6.18](./todo-104-pre-release-schema-review.md) (m2, formerly Todo99). This item is pending, code unchanged; the original implementation record below does not mean this addition is done.

## 1. Current Facts and Problem

- `RepoWikiPane.tsx` offers an output budget choice on the not-yet-generated card and the existing Wiki toolbar; the options are 16,384 / 32,768 / 65,536.
- `repoWikiStore.ts` stores `maxOutputTokens` and the touched state; the shared Generate / RegenerateFailedPages parameters and `generationOptions` also carry this value.
- `repoWikiService.ts` applies the chosen budget to Catalog, and Page uses half of it; auto-refresh and failed-page backfill reuse the old generation settings.
- `repoWikiLimits.ts` additionally has default budgets of Catalog 16,384 / Page 8,192 and a rescue retry that raises the budget after truncation.
- `repoWikiProviderRegistryModelConfig.ts` already gets `optionSpecs.maxOutputTokens.max` from the target Host's model config. This is the upper bound of `type: limit`, not another numeric field named `limit`.
- So deleting the control alone cannot satisfy the requirement: old saved values and background default budgets would still limit requests.

## 2. Final Decisions

| Item | Decision / plan |
| ------------------------------------ | ---------------------------------------------------------------------------------------- |
| Manual output budget entry | Removed; not-generated and regenerate entries behave identically, shared between desktop and Web |
| Wiki-specific output budget state | No longer maintained, submitted, or saved; remove the corresponding touched, types, constants, copy, and unused helpers |
| Actual request ceiling | Uses the Limit of the target model's currently effective config; follows the unified Model validation and Option Map, no handwritten vendor request fields |
| Catalog / Page fixed budgets and halving | Deleted; both catalog and body use the model Limit directly, no Wiki-private output budget kept |
| Special raise-budget retry after truncation | Deleted; no longer raises the budget or grants an extra budget-rescue retry; when the full Limit is already used there is no higher budget to raise to |
| Output truncation detection | Kept; after hitting the ceiling, incomplete output is not saved as successful content |
| Ordinary failure retry, timeout | Keep the original semantics; this item does not redo the retry system |
| Tool rounds, source character budget, catalog page-count limit | Kept; they are not model max-output settings |

The ceiling means at most how much may be output; the model is not required to fill it; a larger ceiling may make single responses longer, so time and cost cannot be promised to be completely unchanged.

## 3. Single Source of Truth and Old-Data Boundary

```text
Wiki's resolved ModelSelection + target Host model config
                       |
                       v
             The model Limit for this request
                       |
                       v
           Unified Model validation / Option Map
                       |
                       v
                 Vendor request

Old Wiki / Draft manual maxOutputTokens -- no longer participates in new requests
```

- Does not write Wiki preferences into the Personal Provider Config, does not modify the user's model config, and does not raise the model's own ceiling.
- Old Wiki / Draft remain readable; historical manual budgets are ignored, and a whole document does not fail to load just because the old field exists. Normal saves no longer write this field, historical files are not batch-rewritten, and no data-version migration is added.
- First generation, regeneration, failed-page backfill, and end-of-task auto-refresh are all covered; check whether old Selections can carry this option, avoiding leftover values becoming overrides again from other paths.
- No dynamic model switching or forced remote sync during generation; reuse the existing model freeze, target Host, and workspaceIdentity boundaries.
- During implementation, first confirm whether the unified request entry can already use the Limit with default options, and prefer reusing it; do not add a new model-default-resolution path just to delete the Wiki setting.

## 4. Impact Surface and Execution Order

| Layer | Checks and changes |
| --------------- | -------------------------------------------------------------------------------------------------- |
| UI / draft | RepoWikiPane, repoWikiStore; delete the control, state, backfill, and submit parameters; clean up bilingual copy and references to the dedicated test IDs |
| Shared contract / storage | shared/repo-wiki.ts, repoWikiStorage; remove the manual budget from new requests and new records; old records are safely ignored on read |
| Service / request | repoWikiService, ModelClient, Generator, Catalog/Page Tool Agent, Limits; converge the override parameters and all generation paths |
| Preserved boundaries | Model selection and Reasoning, generation language/diagrams/timeout/ordinary retry, workspace isolation, remote-control attachment, and message-flow semantics are unchanged |

1. Update the budget contract in `docs/repo-wiki.md` per the confirmed decisions in section 2, avoiding old/new spec contradiction.
2. Add unit tests and interaction E2E first, then delete the implementation; when touching already-modified test files, keep other workers' changes.
3. Clean up references, update the corresponding facts in the feature map (if changed), re-review all generation entries, and leave no Wiki-private default ceiling behind.
4. Run type check, Lint, the relevant unit tests, and MacBook Pro E2E, record pass and unverified items, then commit.

## 5. Acceptance Checklist

- [x] Neither the not-yet-generated card nor the existing Wiki toolbar shows the max-output choice anymore; other settings and generation actions are unchanged.
- [x] The actual output ceilings of Catalog, Page, tool requests, static fallback, and compressed final all match the final decision.
- [x] Requests verified with different model ceilings; no 16K default, Page halving, or old saved budget leaking in; API request fields are still decided by each Map.
- [x] Deleted the raise-budget rescue retry and its dedicated constants, state, and parameters; truncation does not trigger an extra budget-upgrade call.
- [x] Old records carrying maxOutputTokens can still be viewed, regenerated, failed-page-backfilled, and auto-refreshed; new records no longer persist this preference.
- [x] Model output truncation is still judged incomplete; ordinary failure retry, stop, timeout, and page-count/tool resource limits are not degraded.
- [ ] Desktop and phone Web layouts, both themes, and bilingual copy have no leftover entry; remote requests use the target Host's config.
- [x] Record the implementation commit, verification commands, test results, re-review conclusions, and any pending decisions; unexecuted items must not be marked complete.
