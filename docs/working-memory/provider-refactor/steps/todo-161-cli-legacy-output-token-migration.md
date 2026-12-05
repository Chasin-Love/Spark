# Todo161: CLI legacy config.json first migration keeps the output limit

Status: re-ported onto the latest staging on 2026-10-14; the production fix, 61 targeted regressions, and the necessary static checks have passed; see the last section for the current verification record. The September results are kept as historical evidence.

## Background and investigation conclusions

The evaluation team still uses the legacy `config.json` under the CLI config directory to define Providers and model output limits, and that value must be preserved when the new Provider configuration is first imported.

- The default source is `~/.spark/cli/config.json`, located by `getDefaultConfigPath()`; Standalone's existing `legacyCliUserConfigFilePath` injection entry stays usable.
- The [legacy format parser](../../../../apps/spark-cli/packages/bootstrap/src/app/legacy-cli-model-config.ts) already accepts a model's `maxOutputTokens`, `limit.output`, and `options`.
- The [CLI importer](../../../../apps/spark-cli/packages/bootstrap/src/app/legacy-cli-personal-provider-config-importer.ts)'s member projection only keeps `contextWindow`, and when creating model rules it also skips members without context, losing the output limit.
- The priority recorded by the [legacy config test](../../../../apps/spark-cli/packages/adapters/tests/config.test.ts) is `limit.output` → `options.max_tokens` → the model top-level `maxOutputTokens`.
- The [current import test](../../../../apps/spark-cli/packages/bootstrap/tests/legacy-cli-personal-provider-config-importer.test.ts) still has an assertion that "the output limit in historical model options is not migrated", which needs adjusting per this item's ruling.

During the 2026-09-16 investigation, the CLI import tests ran with 5 of 13 passing and 8 failing, mainly because the tests still asserted the old serialization structure; this is pre-modification evidence, not the result of this fix. The current machine does not have the default legacy config file above, the evaluation team's real samples have not been checked, and no Key or complete user config is stored.

## Confirmed scope and field contract

1. Only modify the **Standalone CLI legacy config first import**, whose input is `provider.<providerId>.models.<modelId>` of the legacy user file. Keep the existing Provider identity, provenance, deletion, and duplicate-member filtering rules.
2. The output limit takes the first valid positive integer from `limit.output` → `options.max_tokens` → `maxOutputTokens`, written to `config.optionSpecs.maxOutputTokens.max` of the corresponding new model rule. Do not materialize the whole Built-in model config, and do not copy API parameter mappings or arbitrary options; the map keeps being provided by the existing config synthesis chain.
3. A model with only an output limit and no `contextWindow` must still get a rule; when both exist, both are kept. When both are missing, keep the existing behavior, and write no default value when the output field is absent.
4. Invalid values do not enter the new config, keeping the existing parser's input-validation boundary; explicitly test the priority of valid candidates and the handling of invalid options values, without accepting strings or decimals via implicit numeric conversion.
5. **Already-migrated users are not touched**. When a formal Personal config already exists, keep the direct-read behavior: no back-migration, no overwriting, no migration version or marker added, and no continued reading of the legacy file. Whether changing the output limit in the legacy file and restarting takes effect for evaluation remains bound by this first-import boundary.
6. Do not modify Desktop's `legacyPersonalProviderConfigImporter`, and do not import output values from the desktop legacy Store, project config, or environment variables. Keep the original CLI legacy file; no double-writing.
7. Do not extend extra compatibility fields like `options.extra_body.max_tokens` or `max_completion_tokens`, and do not change reasoning tiers, accounts, default selection, or other migration semantics; this item only implements the three confirmed output-limit fields.

Migration and execution order keep following the single persistence owner of [Todo33](todo-33-personal-provider-config-file-cutover.md):

```text
Standalone Provider Runtime
  → Personal Repository checks the formal file
      ├─ exists: read the formal config, end legacy file import
      └─ missing: re-check under lock → CLI Legacy Importer reads legacy config.json
                 → extract sparse context / output rules
                 → atomically save Personal config → Registry synthesis → normal model request
```

This item replaces the "output limit not migrated" expectation in the CLI import test; it does not widen the compatibility scope for Desktop or already-migrated users.

## Implementation and acceptance

- [x] Before implementing, sync the applicable current migration spec into the final contract above; keep the historical records, avoiding treating old-stage descriptions as current behavior.
- [x] Add regressions first: the three fields migrating separately, priority when coexisting, output only, context and output coexisting, output absent and invalid values, deletion and duplicate-model filtering; prove the old implementation loses the value, then modify the CLI importer.
- [x] Fix the outdated serialization assertions in that import test file, preferring assertions on the current formal rules and fields; do not expand the incidental assertion fixes into other product semantic changes.
- [x] Use a temporary CLI config directory and offline Provider fixtures to cover legacy file read → first import → formal file save and re-read → Registry synthesis; assert the explicit output value is preserved, the API map is still inherited, and the legacy file content is unchanged.
- [x] With the formal config present, change the legacy file's output value and restart, confirming no re-import; this item does not promise continued reading of the evaluation legacy config.
- [x] Capture actual CLI model requests through a local scripted Provider, proving the migrated value enters the corresponding API output-budget field; do not substitute a successful JSON save for verifying request effect, and use no real Key or paid model.
- [x] Per root and CLI rules, run the affected tests, typecheck, lint, architecture check, and self-review; clearly distinguish pre-existing failures, this change's results, and unverified items. The test command can start from `pnpm --dir apps/spark-cli --filter @spark/bootstrap exec vitest run tests/legacy-cli-personal-provider-config-importer.test.ts`; root unit tests cannot substitute for CLI verification.

## 2026-09-17 implementation and verification record

The production change is only in the CLI Legacy Importer: take a finite positive integer by the confirmed priority, generating sparse rules for models with only an output value or with context/output coexisting; the parser, Desktop importer, Repository lifecycle, and persistence Schema were not changed. The current configuration spec and Todo35 follow-up rulings were synced, and the legacy import test was changed to assert the current rule structure.

- First ran the regressions with the implementation unmodified: 17 of 34 failed, all pointing at the missing valid output rule; after the change, 40 items across import, field boundary, default-selection integration, and local request integration pass. Also ran the process Registry and model-factory caller tests: 19 pass, 59 in total.
- The new runtime test starts an ordinary Agent Turn through a temporary CLI `config.json`, the real Standalone composition root, the Personal file, and the Registry, sending real SDK requests to a local HTTP fixture. All three APIs' `max_tokens`, `max_completion_tokens`, and `max_output_tokens` captured `24000`; the request budget was not manually specified by the test caller. The fixture deliberately returns 400 to end the turn; the verification target is the outbound parameters, not a successful upstream generation.
- The restart test reads the persisted formal file; even with the legacy file changed to `8000`, the Registry stays `24000` and the formal file bytes are unchanged. First import also confirmed the legacy file bytes unchanged, with no real Key or paid model accessed.
- `pnpm typecheck`, `pnpm lint` (54 warnings / 0 errors), `pnpm --dir apps/spark-cli typecheck` (28 tasks), and `pnpm architecture:check --changed` (0 violations) pass. The CLI in the architecture policy is a legacy module, so passing the gate is not equivalent to full runtime proof.
- Local lint and format checks of the 4 TypeScript files in this change pass, as do the diff and documentation link checks.
- `pnpm --dir apps/spark-cli lint` fails: for example, 5 `max-lines` errors in the unmodified `contracts/src/workflow/index.ts`, `interfaces/session-store.port.ts`, `interfaces/browser-control.port.ts`, `events/event-reducer.ts`, and `model/index.ts`; Bootstrap also has pre-existing over-limit files like `plugins.ts`. The examples above were compared against HEAD with no changes. The failure was not bypassed by changing rules or widening refactoring.

Not verified: the real evaluation team config, successful external model responses, Windows/macOS real machines; this item changed no desktop or mobile interaction. The full CLI lint is not yet closed, so not all necessary verification is claimed to pass; after learning of the pre-existing line-count errors, the user explicitly required committing directly, and this commit was made under that authorization with the failure record kept. Other task changes exist in the worktree alongside; this item neither modified nor included them.

## 2026-10-14 re-port onto staging

The old fix commit `bb7f88002c` stayed on the old feature branch and never entered staging. This time an independent fix branch was created from `5e74234f49`, porting only this item's fix, tests, and spec, without merging the old branch's other features.

- The production conversion logic follows the original fix; the current staging tests already have the serialization structure fixed, so those assertions are kept, with only the output-budget expectation added.
- A real run found `createSqliteSessionStore()` had become an async factory; the request-integration fixture was changed to await initialization, with the production storage and request path unchanged.
- Before modifying the production implementation, 17 of 34 import regressions failed from the lost output limit; after the fix, 61 items across the related 6 test files pass, including regressions newly added by the original callers.
- Real SDK requests for all three APIs were captured by the local HTTP fixture at `24000`; formal-file re-read, legacy-file-unchanged, and no-reimport-on-restart still pass. The fixture returning 400 is a deliberate request-terminating test design, not a successful external model response.
- The root affected preview and formal execution both selected 0/2633; the CLI is not part of the root test suite and is covered by the CLI targeted regressions above. The full unit test suite was not run.
- Root `pnpm typecheck` and CLI `typecheck` (30 tasks) pass; root lint is 0 errors / 210 warnings, CLI lint is 0 errors / 68 warnings, plus 14 as-is upstream line-count diagnostics accepted per existing policy. The September line-count blocker no longer applies this time.
- `pnpm architecture:check --changed` shows 0 violations; the 4 TypeScript files pass the CLI's own formatter check, and the diff, documentation reference, and open-source vocabulary checks pass. Only the current task scope was verified, not widened into full testing.
- The real evaluation config, successful external model responses, and Windows/macOS real machines are unverified. The product scope remains limited to the CLI first migration; a prepared local branch does not mean it has merged into remote staging.
