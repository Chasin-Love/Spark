# Todo 108: Restore the Goal Verifier thinking level and output cap

> Status: implementation, real Verifier-request tests, and item-by-item re-review complete. 2026-09-10. Implementation/test evidence, per-item boundary re-review, and real-environment limits are in [this batch delivery review](./provider-todos-105-113-delivery-review.md).

## Goal and ruling

The Goal Verifier follows the model and thinking config of the Session at verification start, using the output cap the model resolves under the current config system; it must not force a lower thinking level or set a separate 5,000-token cap just because it is an internal call.

Restore the original product semantics while keeping the current Provider / ModelSelection / ModelFactory abstractions; do not restore old interfaces or old config sources.

## Confirmed facts and root cause

- The remote `main` was verified as `e7921fb5d484d9c9d22d2e638064163fd13143a6`. Its Verifier reads the `defaultModelRef` and `modelProviderOptions` from verification start, with no independent thinking-level override.
- main's `resolveNormalRequestMaxOutputTokens` uses the Model's resolved `maxOutputTokens`; valid values are rounded and used as-is, and 32,000 is only the fallback for missing or invalid values. 32,000 is not a cap, and the Verifier has no dedicated 5,000 limit.
- The current Verifier still reads the Session ModelSelection and creates a Model first, but commit `5aaddd0bdf` changed the request params to `auxiliaryModelOptions(model)`: forcing `reasoningLevel.values[0]` and setting `min(5000, maxOutputTokens.max)`.
- Root cause: the Goal Verifier was classified into the low-cost auxiliary-call strategy; unifying the call implementation changed business behavior at the same time, rather than being a pure interface migration.
- Related code: `apps/spark-cli/packages/core/src/runtime/methods/target-completion-verification.ts`, `apps/spark-cli/packages/core/src/model/auxiliary-model-options.ts`.

## Implementation requirements

1. Remove the Verifier's use of the above downgrade and 5,000-cap strategy. Requests inherit the thinking config of the created Model, without separately picking the lowest, highest, or off level.
2. The output cap follows the current unified model config and request rules, with no new budget, fallback, or cap added in the Verifier. main's 32,000 is mentioned only as historical behavior; config completeness is already uniformly guaranteed, so do not reintroduce the old Runtime fallback to restore behavior.
3. The model is fixed at verification start; this request, retries, and usage attribution all use the same execution Model. Changing the Session selection mid-verification must not modify a verification already started, and Verifier params must not be written back to the Session.

   ```text
   verification starts
     -> read the Session ModelSelection
     -> create the execution Model through the existing unified entry
     -> request / retry / usage attribution share that Model

   Session reselection during it -> only affects newly created executions afterward
   ```

4. Do not globally modify or delete `auxiliaryModelOptions`; the existing strategies of other calls such as title generation are out of this restoration round.
5. Do not change the Verifier Prompt, result parsing, failure handling, cancel semantics, Start Plan retry, message projection, or Provider auth mechanisms; do not use this as an opportunity to implement a new account architecture.

## Concrete implementation plan (ruling added 2026-09-10)

Primarily delete the wrong strategy locally; do not add a Verifier-specific config layer, param parser, or helper function:

1. Keep the existing execution-binding entries `getSessionModelSelection()` and `createRuntimeModel(...)`.
2. Delete the Verifier's import and call of `auxiliaryModelOptions`, and provide directly in the `generateText` request:

   ```ts
   options: {
     maxOutputTokens: input.model.optionSpecs.maxOutputTokens.max,
   },
   ```

3. Pass no `reasoningLevel` override; let the existing Model request-preparation logic merge the bound params and validate them uniformly. Do not re-judge level names or pick a default level in the Verifier.
4. The whole `options` cannot simply be deleted: a normal Turn currently uses the model-declared output cap explicitly in `turn-model-step.ts`, and ModelFactory is not responsible for filling the request output budget; the Verifier follows the same boundary.
5. Do not globally modify `auxiliaryModelOptions` for this fix, do not restore the old `defaultModelRef` / `modelProviderOptions` read path, and do not add a 32,000 fallback or a new budget constant.
6. Leave a short Chinese comment at the change site explaining that the Verifier must not apply the low-cost auxiliary-call downgrade/cap strategy. No extra abstraction layer is needed for this one direct value read.

## Tests and acceptance

- [x] Add discriminating regression tests first, then change the code; assert the params actually used after they enter Model request merging, not only the Selection at creation time.
- [x] With the Session on a non-lowest level (e.g. high / max), verify the actual request follows that level; an off level is likewise kept, never force-enabled.
- [x] With no explicit thinking level, follow the current unified Model resolution semantics; the Verifier adds no default strategy of its own.
- [x] Output caps above and below 5,000 both follow the model config; cover 64,000 to guard against a mistaken restoration to a uniform 32,000 cap.
- [x] Reselecting the Session, retrying, and recording usage during verification still use the execution Model from the start; the Session is not polluted by auxiliary params.
- [x] Re-check that other auxiliary-call params are unchanged, and that the Verifier's message projection, cancel, and existing retry paths show no regression.
- [x] Run the related targeted tests, typecheck, and lint for the whole batch; re-review whether the business restoration and the current abstractions are satisfied together, without repeating full regression or Pro verification item by item for a small change.
- [x] Update the implementation and verification record and commit the code; clearly note untested parts, and do not write local param capture up as passing real vendor verification.

## Completion standard

The Verifier no longer forces a downgrade and no longer adds the 5,000 cap; unified Model creation and the bound execution boundary are kept, related regression passes, and the re-review is complete. This document being written to disk does not mean the fix is done.

## Implementation and re-review record

- Deleted the Verifier's auxiliary-call strategy; it now passes only the current Model's output cap explicitly, adding no auxiliary layer or budget fallback.
- Added `adapters/tests/goal-verifier-model-options.test.ts`: real Runtime + SQLite + ExecutableModel request preparation, capturing the merged params. Before the fix the three cases high/max/no-explicit-level failed; after the fix 5/5 pass, including 4,000, 64,000, 128,000, and Session reselection during a Start busy retry.
- The 22 existing targeted Core Verifier/verification tests pass: usage binding, cancel, retry, media projection, goal loop, and queue boundaries kept. Corrected two old 5,000-strategy assertions.
- Item-by-item re-review: Factory/Selection entries unchanged; each verification binds a Model only once; request, retry, and usage share it; no Session write-back; other auxiliary calls and helpers untouched; Prompt, parsing, and failure strategy unchanged.
- Root `pnpm typecheck` and `pnpm lint` pass (41 existing warnings, 0 errors); Adapters typecheck passes. The final batch regression closes separately; the above is offline local execution evidence, not vendor online verification.
