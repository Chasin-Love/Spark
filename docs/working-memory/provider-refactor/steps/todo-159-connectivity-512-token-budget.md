# Todo159: Connectivity test output budget unified to 512 tokens

Status: implemented and verified in the local repo. On 2026-11-02 the user re-confirmed unifying to 512 and created the MR. This round modifies repo code, never the Air installed version or personal config.

## Problem and actual evidence

The MacBook Air's Spark 3.12.2 failed testing OpenCode Go (Responses) `gpt-5.6-luna` on the settings page. Two requests at 2026-09-17 18:00:03 and 18:00:06 (Asia/Shanghai) both returned HTTP 400; the requests carried `reasoning.effort: "none"` and `max_output_tokens: 1`.

- Reproduced with the Air's original Key, address, prompt and request parameters; the server's raw error was: `[integer_below_min_value] Invalid 'max_output_tokens': integer below minimum value. Expected a value >= 16, but got 1 instead.`
- The control request only changed `max_output_tokens` to `16`, returning HTTP 200, normal text and `response.completed`. This evidence shows the connection failure was triggered by the output budget floor; 512 has not been live-tested, so the 16 control result must not be recorded as 512 acceptance passing.
- The raw failure records live in the Air's `~/.spark/cli/log/zcode-2026-09-17.jsonl` and `~/.spark/cli/rollout/model-io-sess_8c93aadb-89ce-4f3e-bee9-8aaa0de12488.jsonl`. The docs never store Keys.
- Before the change, the [Core connectivity test entry](../../../../apps/spark-cli/packages/core/src/runtime/methods/workspace-generate-text.ts) pinned `CONNECTIVITY_PROBE_MAX_OUTPUT_TOKENS` to `1`; [error normalization](../../../../apps/spark-cli/packages/adapters/src/model/failure-classifier.ts) displayed that 400 as the generic `Provider rejected the model request.` Error copy polish is out of scope for this item.

## Confirmed goals and boundaries

1. Core `testModelConnectivity()`'s standalone output budget uniformly changes from `1` to `min(512, maxOutputTokens.max)`, targeting `512` and bounded by the model output cap, applying to every Provider's connectivity test, with no Luna/OpenCode special case and no dynamic budget increase on failure.
2. It still takes the first of the model's public ordered reasoning levels; the texts, roles and order of system `You are ZCode connectivity probe.` and user `hi` keep the original contract, never mixing in history or tools.
3. The formal flow and error handling stay: a normal finish (including length) is success, empty body allowed; error, missing finish, timeout, auth and parameter rejection still fail. The existing empty-response retry stays, reusing the same budget already bounded by the model cap.
4. Only the connectivity test budget changes. Normal sessions and the Git, title and other auxiliary generation budgets, model output capability caps, and the user's saved config and selections all stay unchanged; no new config, protocol, persistence or migration.
5. The budget strategy is still held solely by the Core connectivity test entry; desktop, remote Worker and phone shared-host reuse the existing chain, keeping the workspaceIdentity, owner and continuous/replayable boundaries.

This item supersedes [Todo144](todo-144-connectivity-one-token-budget.md)'s "connectivity test fixed at 1 token" ruling; the rest of the contract and historical validation records stay. 512 is the target value set this time, and does not mean all upstream compatibility has been verified.

## Implementation and acceptance

- [x] First update the connectivity test budget description to 512 in the [Settings connectivity test spec](../design/registry/settings.md) and the [desktop connectivity test case notes](../../../testing/desktop-local-model-provider-p0-e2e-cases.md). The [OpenRouter request contract](../../../openrouter-reasoning-request-contract.md)'s 1 token is a standalone Adapter compatibility assertion and keeps its value.
- [x] First update the [Core tests](../../../../apps/spark-cli/packages/core/tests/workspace-generate-text-streaming.test.ts) to prove the old implementation misses 512, then change the production constant. Keep verifying the lowest reasoning level, the fixed prompt, empty-body stop/length success, stream error / missing finish failure, and the Git auxiliary budget still at 5,000.
- [x] Update the [Adapter wire tests](../../../../apps/spark-cli/packages/adapters/tests/connectivity-probe-wire.test.ts): the actually serialized Anthropic `max_tokens`, Chat `max_completion_tokens` and Responses `max_output_tokens` are all 512; keep the protocol mapping, prompt and identity assertions.
- [x] Update the [connectivity test E2E](../../../../packages/desktop/test/e2e/settings/providers/provider-connectivity-prompt.test.ts) and the [Reasoning fallback E2E](../../../../packages/desktop/test/e2e/settings/providers/provider-reasoning-fallback.test.ts). Real model-row clicks verify a small-capacity model budget of 256 and a normal model budget of 512, with normal finish succeeding, 400 still failing, and Personal/session selection unchanged. The three protocols are covered by Adapter wire tests, and desktop interaction is represented by Chat; no UI path expansion this round.
- Real Air / OpenCode Go acceptance stays a post-release follow-up, outside this round's repo tests; the historical 16-token control never substitutes for the App acceptance of 512.
- [x] Run the related tests, typecheck, lint, architecture check and affected E2E per the root and CLI child rules; cover the affected desktop/phone paths, and explicitly record unverified items when the remote or phone environment blocks them. After the necessary verification passes, self-review the diff and commit.

## First-version verification (2026-11-02, before the review correction)

- The Core tests changed to 512 first: the old implementation failed 2 budget assertions and passed 14; after the constant change, all 16 Core and 6 Adapter wire tests passed. Coverage: lowest reasoning level, fixed prompt, empty-body finish, error streams, and the auxiliary request budget still at 5,000.
- This round only adjusted the connectivity test strategy; do not read this as proof that all connection timeouts are fixed. The real Air, phone and remote environments were not replayed; the three protocols' actual serialization is verified by local Adapter tests.
- Linux desktop E2E 2/2 passed, artifact `packages/desktop/.e2e-artifacts/desktop-e2e-20261102-073003-102`: real model-row clicks budgeted 512, empty-body length succeeded, 400 failed, config and selection unchanged; the connectivity test after saving an unknown model was also 512. The first run never entered the case because the pinned ChromeDriver cache was missing; pointing at an existing same-major driver passed.
- Root and CLI typecheck, desktop typecheck:e2e, root and CLI lint, the architecture check and the modified-file format check passed; root lint has 218 and CLI lint 71 pre-existing warnings, no errors. Affected project test selection picked 0; the CLI targeted tests and desktop E2E are as above.

## Review correction: respect the model output cap

Binding fixed 512 makes legitimate models whose cap is below 512 fail the real Model.bind range check before any network request is sent. The budget takes the smaller of the target and the model cap before Core binding; model capabilities and saved config are untouched. Core regression covers caps 1, 256, 512, 1024; C91-04 uses a real Model with cap 256 to verify the request reaches the local service, and Todo95 keeps verifying normal models use 512.

Verification: before the change the two Core assertions for caps 1 and 256 failed, 17 passed; after the fix, 19 Core and 6 Adapter wire tests passed. The two Linux desktop formal E2E passed 2/2 (`packages/desktop/.e2e-artifacts/desktop-e2e-20261102-080152-340`), with the small-capacity model's real request budget at 256 and normal models still at 512; the success, 400-failure and config isolation assertions passed. Root and CLI type/lint, desktop E2E types, architecture, format and doc checks passed; affected project test selection picked 0. The real Air, phone and remote devices were not replayed.
