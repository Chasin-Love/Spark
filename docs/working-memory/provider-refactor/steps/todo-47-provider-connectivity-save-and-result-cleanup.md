# Todo 47: Provider connection-test save timing and result contract cleanup

> Status: completed
>
> Date: 2026-08-31
>
> Source: review of the Provider settings page connection-test chain

## 1. Problem

The Provider settings page proactively saves the current Provider draft before a connection test, to avoid idle/blur auto-save racing the test. This product intent
is correct, but the current implementation also uses `savePersonalModelConfig` / `deletePersonalModelConfig` to rewrite the model Personal Rule:

```text
test connection
   |
   +--> save the Provider draft
   +--> rewrite/delete the Model Rule with the Renderer model snapshot
   `--> refresh the Worker Registry, then test the formal Model
```

Formal model editing already uses the atomic `savePersonalModelDraft` with Settings revision validation. The old two Model Config write interfaces bypass
revision validation, can overwrite a newer Personal Rule with a stale Renderer snapshot, and also form a second model-save protocol.

The connection-test result also keeps two layers of dead abstraction:

- Services maintains a second error classification based on HTTP status, error text and nested `cause/data`, but the UI only consumes the error message;
- the UI re-projects the single formal Model test into `ModelConnectivitySummary`, and keeps the deleted multi-Endpoint
  `noEndpointResult` branch.

## 2. Confirmed boundaries

### 2.1 Still proactively finish saving before the test

The fix cannot be simplified to "just test". The Provider input box may still be sitting in the UI debounce, not yet in the Service's Provider
operation queue; only waiting for existing operations cannot cover this window.

Target timing:

```text
current Provider input draft
          |
          v
cancel/consume the same idle debounce
          |
          v
reuse the sole blur/idle Provider Draft Commit
          |
          v
wait for that Provider save queue to complete
          |
          v
Worker refreshes the formal Registry
          |
          v
create and test the formal Model by providerId/modelId
```

- Only add one save when an uncommitted Provider draft actually exists;
- the connection test must not rewrite Model Config itself;
- if a test is ever launched from the model edit dialog in the future, the dialog must first finish its own atomic `savePersonalModelDraft`; the old interfaces must not be restored;
- Personal Config, Registry and the formal Model remain the sole config and execution authority; no test-specific Provider/Model is created.

### 2.2 The old Model Config write interfaces fully retire

Delete the upper public entries and forwarding of `savePersonalModelConfig` and `deletePersonalModelConfig`, including:

- `IProviderSettingsService`；
- `ProviderSettingsFacade`；
- `ProviderSettingsMutationTarget`；
- public forwarding in Provider Runtime / Config Runtime;
- UI hooks, connection-test helpers, mocks and old-interface tests.

Model editing uniformly uses `savePersonalModelDraft`. The underlying exact Personal Rule add/delete/update is only an internal implementation of that atomic operation, no longer exposed
as a second protocol callable by UI/Services at will.

### 2.3 The connection result keeps only the real message

The current UI has no error-category interaction; this round deletes Services' `auth`, `model_not_found`, `rate_limit`, `network`,
`server`, `unknown` guessing and deep HTTP-status searching. The result contract converges to:

```ts
type ModelConnectivityResult = { success: true } | { success: false; error: { message: string } };
```

If the product later needs different actions per error type, it must reuse the formal Model/Adapter's structured errors, not classify
by strings in Provider Settings again.

### 2.4 Delete the old multi-Endpoint UI projection

Delete `ModelConnectivitySummary`, `resolveModelConnectivitySummary`, `noEndpointResult` and the corresponding old tests. Components directly consume
`ModelConnectivityResult`: success shows the model identity, failure shows the error message returned by the formal execution chain.

### 2.5 This Todo does not change the request attribution Header

`x-forge-session-type` is the model-request source attribution Header consumed by the Coding Plan server. All formal model requests keep sending it, using
`main`, `subagent` or `other` by source; the Provider connection test is an auxiliary call with no owning Agent/Subagent and keeps sending `other`.
This Header is not part of Provider Config, and this Todo adds no Provider special-casing.

## 3. Implementation order

1. First add failing tests proving the connection test flushes the Provider debounce that has not entered the Service queue, and tests only after the save completes;
2. make idle, blur and the connection test reuse one awaitable Provider Draft Commit;
3. delete the Model Config save/delete branches in the connection test;
4. completely delete the old Model Config write interfaces from the UI, Services, Facade, Runtime and Config Service public surfaces;
5. simplify `ModelConnectivityResult`, deleting the Services duplicate error classification;
6. delete the UI Summary and multi-Endpoint remnants, rendering the formal result directly;
7. clean up stale comments, duplicate input types, mocks, test fixtures and unreferenced exports;
8. update the Provider Settings Design and Feature Graph, recording the sole save/test chain.

## 4. Tests

- UI unit tests: clicking test before idle fires, blur racing the test, repeated clicks, save failure, test failure;
- Services unit tests: Provider operations serialize, real error messages pass through, no more classification;
- Provider unit tests: all model editing goes through revision-guarded `savePersonalModelDraft`, old interfaces mechanically zeroed;
- Bootstrap/Core targeted tests: after the Worker refresh, the formal Model is created exactly, and minimum reasoning keeps taking `values[0]`;
- Desktop E2E: after typing Provider fields, test immediately without blurring, confirming the request uses the latest config and produces exactly one effective draft commit;
- `rg`/`dep:refs` prove zero residue of the old interfaces, Summary and `noEndpointResult`;
- `pnpm typecheck`, `pnpm lint`, related format checks and `git diff --check`.

## 5. Done criteria

- Pre-test saving shares one commit primitive with ordinary Provider auto-save;
- the connection test does not write the Personal Model Rule with a Renderer model snapshot;
- `savePersonalModelConfig`, `deletePersonalModelConfig`, `ModelConnectivitySummary`,
  `noEndpointResult` and the duplicate error classification are gone from production code and public types;
- the formal Registry/Model, Account dynamic credentials, `x-forge-session-type` and minimum-reasoning behavior are unchanged;
- after interaction, unit tests, typecheck and lint all pass, commit as a Conventional Commit.

## 6. Implementation result and verification

- Provider idle, blur, switch cleanup and the connection test now share `commitPendingDraft`; the test first waits for the same Provider
  draft commit to complete, then calls the formal `providerId/modelId` Model test entry.
- The connection test no longer receives the Renderer Model Config, and no longer saves or deletes the Personal Model Rule;
  the `savePersonalModelConfig` / `deletePersonalModelConfig` public entries are deleted from the UI, Facade, Runtime and protocol forwarding.
- The result contract is reduced to success or the real error message; `ModelConnectivitySummary`, `noEndpointResult` and the settings-page string error classification are deleted.
- `x-forge-session-type` did not enter Provider Config; formal requests keep being written by the unified execution chain as `main`, `subagent`, `other`,
  and the connection test uses `other`.
- UI, Services, Provider, CLI Adapter/Bootstrap/Core targeted unit tests pass; Desktop E2E typecheck passes. The desktop case
  `coding-plan-team-usage` finished building, but the current Linux environment lacks `xvfb-run` and Chrome failed to start a display session, so the runtime
  E2E stays environment-blocked and is not recorded as a business assertion failure.
