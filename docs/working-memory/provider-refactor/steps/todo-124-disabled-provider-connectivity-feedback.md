# Todo124: Connection-test entry and failure hint for a disabled Provider

> Status: implemented 2026-09-11; partial review, unit tests, and shared-browser verification passed; the batch's final acceptance and push are pending, and real multi-end joint testing is untested.

## Problem

After a Provider is disabled, the settings page keeps its config and model list, but the Resolver no longer publishes that Provider to the execution Registry. The model row's test button only checked testing-in-progress, whether the model ID is empty, and whether the callback exists, not the Provider's enabled state. Clicking it sends the connection test down the formal Model creation chain, the Registry returns `provider-not-found`, and the user sees "provider does not exist", easily mistaking the config for lost.

## Small-scoped changes

1. When the connection test can confirm the provider is currently not executable, show "This provider is currently unavailable and the connection cannot be tested", no longer interpreting states like disabled as missing config. When the model itself is unavailable, use "This model is currently unavailable and the connection cannot be tested". Cover both Chinese and English.
2. With the Provider disabled, the model row's test button is greyed out and may hint "Please enable the provider first". No change to Provider config or the model row's other actions.

```text
Settings page reads Provider enabled → test button greyed when disabled
                                     |
Test invocation arrives (e.g. state changed after a click)    |
                ↓                    |
Existing shared execution eligibility / formal chain validation ←--+
                ↓
Available → normal test; unavailable → clear hint, no temporary enabling or model swapping
```

## Implementation boundaries

Implementation contract: read the current Settings Facade's eligibility facts after the existing waitForProviderOperations. First check whether the Provider exists/is enabled, then whether the target model itself is disabled/misconfigured, then the shared executable; do not re-check Key/entitlements. A confirmed eligibility failure returns a ModelConnectivityResult.error with an optional code (provider-unavailable / model-unavailable) and a default message; the UI localizes by code, and other error messages pass through verbatim. The result belongs to the existing App settings service, and the Agent execution protocol is unchanged; after the check, the target environment keeps the final formal validation.

- Reuse the existing shared config/execution eligibility results; do not rewrite Key, entitlement, or model-config validation rules in the UI or test service, and add no state cache or sync-wait mechanism.
- Handle the hint at the connection-test boundary; do not globally replace the Registry's `provider-not-found`, and do not modify other business error contracts.
- Do not uniformly rewrite all test failures — network, auth, signing — into "unavailable"; keep the real error information. When an eligibility problem cannot be confirmed, the error cause must not be casually rewritten either.
- Do not change the Registry publish rules, ModelFactory final validation, or the principle that connection tests reuse the formal request chain; never secretly enable the Provider, bypass config, switch models, or clear saved selections.
- The similar problem of individually disabled models is checked in passing during implementation; it must not expand into redoing all test button states or the whole error system.
- Desktop and mobile shared settings entries stay consistent; no change to layout or the existing remote-control transport boundary.

## Implementation and acceptance

- [ ] Update the relevant settings/connection-test specs first, add discriminating tests, then change the code.
- [ ] With the Provider disabled the test button cannot fire; after re-enabling it recovers under existing conditions, without changing each model's own enabled state.
- [ ] When the test entry is called directly, or the Provider gets disabled after a click, show the provider-unavailable hint and produce no model request that bypasses the disable.
- [ ] Model-itself-unavailable errors are distinguishable from Provider-unavailable; normal tests and network/auth/signing error messages are unaffected.
- [ ] Settings interaction E2E covers disable, re-enable, and the hints, across shared desktop/mobile and internationalization; unfinished environment verification is recorded honestly.
- [ ] Run the related unit tests, typecheck, and lint in a batch; review shared-judgment reuse, error classification, and absence of config side effects before closing the Todo.

## Code entries

### This round's implementation and re-review

- Provider enabled travels from the card along the existing list to the test button; disabling only affects the test button; re-enabling keeps each model's own state and config.
- The service reads the Settings Facade's current shared facts after the existing operation queue completes, and ineligible cases skip the formal test; known Provider/Model eligibility errors return locally stable codes for the UI to present in Chinese/English. No duplicated Key/entitlement checks, no global change to Registry errors, no appended state waiting.
- Later formal request failures pass through verbatim, with the target Environment's final validation still kept; no promise that config never changes after one read, and no cross-process strong-consistency wait built on it.
- 4 service failure cases went red first; 74 cases passed running together with 119 and others; after adding missing Provider/Model and no-rewriting of upstream signing errors, the service's 10 cases passed (including overlap with the previous batch). 4 shared-browser cases passed; disable/re-enable, Chinese/English, both themes, and mobile and desktop sizes were tested.
- Root typecheck/lint and architecture passed; the item-by-item review produced no model-request bypass, auto-enable, selection rewrite, or remote-control protocol change. Real Host/mobile shared-host joint testing was not run; the final batch still gets a delivery re-review.

- `packages/ui/src/settings/model-provider-section/ProviderFormControls.tsx`: the model row test button conditions.
- `packages/ui/src/settings/model-provider-section/InlineEditableProviderCard.tsx`, `ProviderCardSections.tsx`: Provider state and test callback passing.
- `packages/services/src/model-provider/providerFacadeServices.ts`, `providerSettingsConnectivity.ts`: connection-test service entry and error returns.
- `apps/spark-cli/packages/bootstrap/src/app/session-facade.ts`: auxiliary tier backfill and the formal connection-test entry.
- `packages/provider/src/resolver.ts`, `registry.ts`: existing execution eligibility and validation facts, in principle unchanged.
