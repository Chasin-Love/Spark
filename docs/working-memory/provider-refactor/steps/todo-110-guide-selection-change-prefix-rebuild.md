# Todo 110: Guide Re-Resolves on Same Selection, but Does Not Trigger Model-Switch System Rebuild

> Status: implementation, real Runtime request verification and item-by-item re-review complete; the new desktop GS/P06 has not been run for real. 2026-09-10. Implementation/test evidence, per-item boundary re-review and real-environment limits are in [this batch's delivery review](./provider-todos-105-113-delivery-review.md).

## Goal and Highest-Priority Ruling

Distinguish two facts: **the execution Model being re-resolved** and **the ModelSelection having changed**.

- When a Guide carries a ModelSelection, even if the selection has not changed, it must re-resolve config through the current unified entry, validate it and create the execution Model; the same Provider, model and tier do not mean the config has not been updated.
- The newly resolved Model is used for later requests; the old Model must not be reused, config resolution skipped, or old execution parameters kept just because the Selection is the same.
- Only when the Selection itself changes does it trigger the Guide's model-switch System prefix rebuild. "A Model was returned" and "the new Model object differs from the old one" must not be used as switch criteria.
- This round only fixes the trigger condition above; it does not fix the output-style freeze problem, nor refactor Provider, Selection, account sync or the Guide scheduling architecture.

This doc explicitly supersedes the draft discussed earlier, "on the same selection reuse the old Model and do not call the model factory"; do not implement per that draft.

## Current Problem and Related Entries

- `applySubmissionExecutionState()` in `apps/spark-cli/packages/core/src/runtime/methods/turn-model.ts` creates and returns a Model once it receives a Selection. The existing selection comparison only controls the Session model-selection event and does not stop the Model from being returned.
- `apps/spark-cli/packages/core/src/runtime/methods/turn-guide-drain.ts` currently only checks `if (guideModel)`, then immediately replaces the execution Model and calls `rebuildContextPrefix()`; the error is conflating obtaining a Model with a switch having happened.
- The new Turn / compact paths of `apps/spark-cli/packages/core/src/runtime/methods/turn.ts` also use the shared function above; modifying shared behavior for Guide must not break those callers.
- The selection saved on the Session and the execution model currently bound to the Loop may differ: entries like Bot can update the Session. So whether a Guide changes this execution's selection should compare against the current Loop's actual Model, not merely the mutable Session value.

## Expected Chain

```text
Guide is consumed at the established next model-step boundary
  -> append the Guide body normally
  -> record the pre-switch execution selection (from the current Loop Model)
  -> re-resolve / validate / create the Model through the original unified entry
  -> update the execution Model used by later requests
  -> compare the Guide's selection with the pre-switch execution selection
       same -> do not trigger the model-switch System prefix rebuild
       different -> keep the existing model-switch System prefix rebuild
  -> complete other Guide handling normally, such as input ownership and mode

Model request already sent -> keeps using the original binding, not rewritten midway
```

## Implementation Requirements

1. The selection comparison covers `providerId`, `modelId`, `options.reasoningLevel`, following the existing full Selection contract; changing Provider, changing model, or changing only the reasoning tier all count as a change. Do not compare by display name, object reference or the whole model config.
2. At a suitable existing boundary, express the resolved `model` and `selectionChanged` separately. This can be done via a small return result or a Guide-local computation; no state service, cache or duplicate persisted field is required for one boolean fact.
3. `selectionChanged` only controls this model-switch-specific prefix rebuild, not whether the Model is re-resolved. When the selection is the same but the config has been updated, later actual requests must use the new Model's config.
4. Do not early-return at the start of the shared application function on "same selection"; do not use the old Model as `preparedModel` to bypass this resolution. Normal new-Turn model creation and the existing prepared-model use are unchanged.
5. Keep the existing semantics of Session selection submission, persistence and events; the Session change event and whether the current execution needs a prefix rebuild are not the same judgment, and one boolean must not simply replace both. When the Session / execution / Guide selections are all consistent, no false model-switch event is produced.
6. The Guide's body, mode update, query / message ownership, tool-restriction merging and duplicate-tool-detection reset are still handled normally, and must not be skipped because no prefix rebuild is needed. A Guide without a Selection keeps its original behavior.
7. On a real model change, keep using the existing factory validation and switch boundary, without quietly substituting another model or swallowing resolution failures. Execution-level temporary binding, Off-Peak and existing inheritance protections are unchanged.
8. Leave a Chinese comment at the fix site explaining "config re-resolution is not a selection change". Follow the unified Model downstream consumption mechanism, adding no second source of request parameters.
9. Update the vague wording in related specs / feature diagrams that "Guide always creates and rebuilds the model context", making clear the different conditions for re-resolution versus prefix rebuild; do not modify the whole-context freeze contract.

## Explicitly Not Done

- Do not fix the second problem where, on a real model switch, the prefix builder reads the latest output style while the reminder still uses this round's frozen style. This problem stays separate; completing this Todo must not claim it solved.
- Do not mask the second problem above by deleting the reminder, updating the reminder early or refreshing all frozen config.
- Do not change Guide admission, FIFO, submit / save timing, the desktop continuous and mobile replayable chains, nor add a pre-send sync barrier.
- Do not incidentally modify database migrations, Bot commands, Provider config rules or other auxiliary call policies.

## Tests and Acceptance

Add tests first, then implement; organize targeted regression and re-review per whole batch, not repeating full regression or Pro verification for each small item.

- [x] Same full Selection, config unchanged: the model factory is still called and later use takes the re-resolved Model; System is not rebuilt, and the Guide body enters the request normally.
- [x] Same full Selection, config changed: use an observable config change (such as a legal output limit change), assert later actual requests adopt the new config while the System prefix does not change due to model-switch logic. Do not only assert the factory call or only compare Model objects.
- [x] Same Selection plus a run-mode change: the mode applies normally, the prefix is not rebuilt by model-switch logic; input ownership and other Guide state handling are not lost.
- [x] Provider, model and reasoning tier each changed: keep the original real switch behavior, later requests use the new Model, and the prefix is rebuilt per existing rules.
- [x] Consecutive Guides A→B, B→B: both resolve normally, and only the first triggers a model-switch prefix rebuild.
- [x] Session-saved selection differs from the Loop execution selection: the rebuild condition follows the Loop, Session save / events still follow original submission semantics, and the two change judgments are not mixed.
- [x] No Selection, resolution failure, execution-level temporary binding, and the path where the next turn keeps picking the same model have no regression.
- [x] Use the real Runtime and an offline test model to capture requests before and after: after changing output style mid-run then submitting a Guide with the same selection, the body appears and the System prefix does not change because of it; no claim is made that the style freeze problem on a real model switch is also fixed.
- [x] Check the existing Guide interaction E2E, adding or updating the smallest discriminating case; keep the shared desktop / mobile CLI consumption boundary, and do not write single-end passing as all-end real-device passing.
- [x] Run the related targeted tests, `pnpm typecheck` and `pnpm lint` for the whole batch, and re-review shared callers, new Model downstream use, persistence and out-of-scope freeze semantics.
- [x] Update the implementation, verification and remaining-limits record and commit; state pending and passed separately.

## Completion Criteria

A Guide with the same selection obtains the updated model config, later requests correctly use the new Model, without wrongly triggering a model-switch System rebuild; real selection changes still switch normally. Related tests and re-review are complete, and the output-style freeze problem was not mixed into this fix or the completion claim.

## Implementation and Re-Review Record

- Reuse `turn-model`'s full selection comparison, only controlling the rebuild inside Guide; compare the old Loop Model with the new Model, not the mutable Session or object references. Factory and Session submission logic are unchanged, with no early return or prepared-model bypass.
- `guide-model-refresh.test.ts` captures requests with the real Runtime; the old implementation failed 5 same-selection/consecutive-Guide scenarios; after the fix, together with real Provider/model/tier changes and two-way Session/Loop differences, 9 scenarios pass. The output limit updated from 8,000 to 16,000, later requests use the new value while System keeps the old value, and the Guide text/mode/ownership are normal.
- 5 files, 186 targeted regressions pass (the tests above, old Guide tests, Runtime model lifecycle/selection, the full tool loop), and the Core type check passes.
- Item-by-item re-review: the execution scope branch is unchanged; no-selection, resolution failure, new Turn and prepared-model still take the original path; the current request is unaffected; tool restrictions, duplicate tool detection and message/query updates remain outside the rebuild judgment. No sync/persistence/projection state was added, and the second output-style freeze problem was not touched.
- GS/P06 adds assertions on the actual first-turn/consecutive-Guide request prefix, with the catalog/matrix synced. This newly added E2E assertion still awaits whole-batch desktop verification, and the old formal marker must not be used to pass it off as passed this time.
