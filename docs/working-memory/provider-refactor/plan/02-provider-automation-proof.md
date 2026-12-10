# Phase B: Closing the Provider Refactor Automation Proof

> Status: automation implementation complete; key E2E waits for human review and a usable graphics/Docker environment
>
> Last updated: 2026-08-25

## 1. Goal

This phase only fills in the automation evidence that directly proves the Provider refactor is correct; it does not rework the repo-wide CI, workspace, Node, lockfile or formatter baselines.

```text
real Built-in Config completeness
            |
            v
real Config to Active Model vertical integration
            |
            v
Runtime branch coverage audit and gap filling
            |
            v
Provider key E2E promotion
            |
            v
targeted and full regression verification
```

## 2. Automation Proof

1. Directly read the real `config/provider/forge-builtin.json`, fill in the minimal runtime access material for API Key, Account and Request Auth Providers, and prove every Built-in Provider and model member resolves into a complete Registry Config.
2. Use the real Built-in Config end to end through Overlay, Resolver, Registry, ModelFactory and Adapter, proving the final Provider/Model Config is not re-inferred.
3. Re-check that ordinary requests, Compact, Memory, Subagent and Off-Peak all consume the same Active Model; chains with direct evidence already get no duplicate tests.
4. Complete fixture, replay and human-review gating for the four pending E2E: Provider identity, Registry cold start, off-peak child Agent and candidate filtering; no promotion without human confirmation.

## 3. Test Boundary

- The completeness test does not pin the total number of Providers, Rules or Models, and does not require a generic Rule to hit a Built-in member.
- Built-in API Key Providers get a test Key injected through the Personal Overlay; Account Providers get accessId and the necessary Team scope injected through the Account Overlay; Request Auth keeps request-time injection.
- Tests may reference real model IDs to pin config facts; production code must not branch on concrete model IDs.
- `support_pdf: false` and `support_audio: false` are confirmed inputs of this phase and the config facts are not modified.
- Remote Provisioning, real accounts, formal artifacts, historical data upgrade, and queue/recovery semantics are not in this phase.

## 4. E2E Decisions

The first batch of candidates is:

- `conversation-session-same-model-draft-provider-identity`
- `conversation-session-provider-registry-prewarm`
- `conversation-session-offpeak-subagent-model-inheritance`
- `conversation-session-model-provider-list-filtering`

This phase does not promote `model-switch-compact`, `model-switch-queue` or `model-provider-session-isolation`. The first two have a known transport/product state problem and a wider Queue cross-surface respectively; the last is left to the session lifecycle track.

Human review on 2026-08-25 confirmed the following proof boundaries:

- Same-name model identity uses the existing `same-model-draft-provider-identity`: two Providers expose exactly the same modelId,
  with different Provider IDs and Base URLs; the composite selection value, the menu selection state, the draft config and the real request URL must all keep the target
  Provider. The old `same-model-provider-identity` actually uses different modelIds and can only serve as ordinary cross-Provider switch coverage,
  not the same-name identity isolation proof of this phase.
- The candidate-filtering E2E uses representative negative samples to prove that hidden Providers, hidden Models under visible Providers, and disabled or
  incomplete Providers do not enter ordinary candidates; it also proves with the real Spark Built-in Provider + Personal same modelId that
  the Built-in member stays selectable and sendable on conflict. Duplicate permutations and issue codes stay proven by Resolver unit tests, and the E2E does not replicate
  the full Resolver state space.
- In ordinary tasks, a Subagent without an explicit model inherits the parent ModelFactory, and an explicit model still creates its own Model; Off-Peak is an
  execution-scope constraint: every foreground child must keep using this round's off-peak Provider/Ticket/Request Auth, a background
  child is rejected before sending a request, and ordinary messages after the off-peak round ends go back to the user Provider.
- Registry prewarm must, besides provider/model, toolbar and last-selected, prove through a case-local Base URL that the first
  request really hits the custom Provider configured before the cold start.

## 5. Completion Criteria

- All Providers and model members of the real Built-in Config are protected by permanent tests.
- The API Key, Account and Request Auth paths each have vertical evidence from real config to the Active Model.
- Ordinary requests, Compact, Memory, Subagent and Off-Peak each have explicit automation evidence.
- The four E2E complete automatically executable fixture/replay verification; only cases that pass human review enter the formal directory and the Docker preset.
- Provider targeted tests, the affected packages' typecheck, root typecheck, lint and the full unit tests pass.
- Do not restore the old Provider/Model abstraction, concrete-model runtime hardcoding or a second source of model facts.

## 6. Implementation Results

### 6.1 Permanent Automation Evidence

| Proof layer | Automation evidence | Result |
| --------------------------- | ----------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Real Built-in Config completeness | `packages/provider-node/test/forge-builtin-integrity.test.ts` | The Providers of the real JSON, model members, access-material Overlay, complete Model Config, hidden off-peak models and legacy-field zeroing all pass |
| API Key vertical chain | `apps/spark-cli/packages/bootstrap/tests/forge-builtin-model-runtime-integration.test.ts` | `builtin:zai` goes from Built-in + Personal Overlay through Resolver/Registry/ModelFactory into the Adapter unchanged |
| Account vertical chain | Same as above | The Start Plan Account member constraint takes effect, and the Personal Provider Overlay keeps the last override |
| Request Auth vertical chain | Same as above | The hidden off-peak Provider can be created exactly from the ordinary Registry, and the Request Auth Source binds only at execution time |
| Missing Request Auth | `apps/spark-cli/packages/adapters/tests/model.test.ts` | generate/stream both return `ModelRequestAuthMissing` before any network call |
| Model pinning | `apps/spark-cli/packages/bootstrap/tests/provider-registry-model-runtime.test.ts` | A Registry update only affects Models created later |

The real Built-in integration test only captures the Adapter's creation parameters; it sends no network requests and adds no execution Registry, capability DTO,
Provider snapshot or test-only production API.

### 6.2 Runtime Branch Coverage Audit

| Runtime branch | Direct evidence |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Ordinary request | `packages/adapters/tests/model.test.ts`, `packages/core/tests/runtime-model-lifecycle.test.ts` |
| Compact      | `packages/core/tests/compact-media-capability.test.ts`、`packages/core/tests/compact-summary-model-request.test.ts`                                                      |
| Memory       | `packages/core/tests/memory-agent-loop.test.ts`、`packages/core/tests/runtime-memory-extraction.test.ts`                                                                 |
| Subagent     | `packages/core/tests/subagent-inherited-model-factory.test.ts`                                                                                                           |
| Off-Peak     | `packages/core/tests/runtime-model-selection.test.ts`、`packages/bootstrap/tests/v4-native-commands.test.ts`、`packages/services/test/offPeakModelSelectionView.test.ts` |

These tests already read the same Active Model or ModelFactory directly, and no gap needing a new production branch or a second source of model facts was found.
The related CLI targeted set totals 9 files and 203 passing tests.

### 6.3 Key E2E Gate Status

The case-local manifests and replay fixtures of the four pending cases pass mechanical validation. The existing non-blocking warnings are that three title
fixtures have no E2E marker, and two markers of the Off-Peak fixture are uncovered; they do not change the fixture-contract pass conclusion,
and are left for human review to judge whether more observation points are needed.

The local pending replay completed the Desktop, CLI, Adapter and Bootstrap builds. The first run exposed a Zod
resolution conflict caused by an old dependency install state, which recovered after the repo-standard `pnpm bootstrap`; the next run got past the build, but the host had no `xvfb-run` or Docker/Podman, and the
Chrome WebDriver session exited before the business page and the case assertions. So this is recorded as a verification-environment blocker, not a product failure,
and not disguised as a green replay. The four cases stay in `manual-review/pending`; no promotion or Docker admission was performed.

### 6.4 Regression Results

- `@spark/provider`: 13 files, 115 tests pass; typecheck passes.
- `@spark/provider-node`: 4 files, 20 tests pass; typecheck passes. A concurrent package test once made the existing file watcher
  test receive an extra `watch-error`; the serial re-run passes stably, and the new completeness test always passes.
- Services targeted: 5 files, 30 tests pass.
- Real Built-in Bootstrap integration: 1 file, 3 tests pass.
- Root `pnpm typecheck`, `pnpm lint` and Desktop E2E typecheck all pass; lint keeps the repo's existing warnings and zero errors.
- Root `pnpm test:unit`: 1467 files pass, 1 skipped; 12418 tests pass, 25 skipped.

The only remaining gates are human review, formal replay and Docker admission of the four pending E2E. They continue once a graphics/Docker
run environment is available, and must not be bypassed by reworking Provider production code.
