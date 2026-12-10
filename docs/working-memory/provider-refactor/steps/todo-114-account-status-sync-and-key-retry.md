# Todo114: Account Unavailability Reason Sync and Personal-Plan Key-Fetch Failure Consolidation

> Merged numbering note: the upstream original number was Todo105; renamed to Todo114 when merged into this branch on 2026-09-10, avoiding a conflict with the existing "personal/team model list trimming" Todo105. The T105 case IDs and temporary evidence paths below are kept as-is for traceability.

> Status: implemented, targeted unit/integration tests and component-browser verification passed; on 2026-09-10 the user authorized merging first, recording ToDos, then implementing. The full Electron / phone remote-control link was not tested live and is not counted in this pass evidence.
> Baseline: `fix-account-status-sync` branched from staging, with `origin/fix/coding-plan-not-purchased-status` (`da708b7d4a`) merged, no conflicts.

> 2026-09-16 behavior update: the proactive retry on personal-plan credential failure changed to the user clicking "Log In Again"; the concrete contract is in the [failure-state spec](../../../ui/coding-plan-entitlement-failure-state.md). The text below is the original implementation history; the "zero login callbacks" interaction assertion no longer applies.

## 1. Background and Rulings

The original branch fixed "logged in, server explicitly says no personal plan, yet showing not connected": Host sends `unavailableReason` with the Account State, and the UI distinguishes not-subscribed from fetch-failed. This fits the Provider refactor's single source of truth, without restoring the UI's second entitlement probe.

Review found two gaps to fill: Host sends the new field, but the strict sync schema used by the CLI did not accept it and would reject the whole Account snapshot; when personal Coding Plan Key fetching fails, Z.ai classified by local login information, while BigModel fixedly reported not connected.

User confirmations:

- The sync schema accepts an optional reason field, keeping strict validation; no restructuring of the whole state, no requirement for reason and availability to use a discriminated union.
- The two families' personal-plan Key-fetch failure classification aligned. Interface domains, Authorization and secretKey adaptation stay as-is.
- **Logged in but no Key obtained should prompt "Fetch Failed", retryable; a missing Key alone must not force re-login.** Local user information only proves a past login, not that the Token is still valid.
- Only explicit evidence of login credential invalidation is enough to require re-login. The current Key-fetch service normalizes all failures to null; this round does not expand the failure protocol, and does not treat null or a model API Key 401/403 as OAuth invalidation.
- Not logged in still goes through the original connection entry; a successful query explicitly finding no plan still shows not-subscribed with a subscribe entry. Start, Team, Off-Peak are not extended or adjusted.
- Keep the original branch's existing reason naming; `credential-failed` this round means fetching/validating the credential failed, without asserting OAuth has expired.

## 2. Modified Structure and Boundaries

### Sync State Members

```ts
unavailableReason?:
  | "not-authenticated"
  | "not-connected"
  | "credential-failed"
  | "not-entitled";
```

The reason enum is defined once in the shared schema, the type is derived from the schema, and Providers reuse it through the existing shared dependency. Sync still uses `forgeProviderUpdateAccountConfigParamsSchema`, with no new command, no lowered strictness and no separate state owner.

### State and Retry Chain

```text
Host fetches the personal plan Key
  ├─ Key missing + no local login info → not logged in / connection entry
  ├─ Key missing + local login info present → fetch failed
  └─ Key present → subscription query → available / explicitly not subscribed / existing unknown state
                  |
                  v
       Account State (Host sole owner)
            ├─ shared sync schema → CLI receives the full snapshot
            └─ Settings View → fetch-failed card
                                 |
                               Click retry
                                 |
                       existing settings-manual refresh
                                 |
                         Host re-fetches and publishes
```

Card retry reuses the existing refresh and its concurrency/version guards, without clearing OAuth, initiating login, or adding timers, caches or state-sync bypasses. Desktop and phone use shared settings components and services, and the Host/Agent sync path is unchanged; continuous/replayable, owner/lease and remote attachment are not modified.

## 3. Implementation Order

1. First add failing tests for the protocol round-trip, both vendors' missing-Key classification and the card retry scenario.
2. shared adds the reason schema and Providers reuse the derived type, completing the sync states members.
3. services unify both vendors' missing-Key judgment into the existing helper, without changing the Key-fetch network adaptation or caching.
4. The UI offers retry on personal-plan fetch failure, reusing the existing refresh entry; other plans and the upgrade flow keep their original login actions. Existing translations, components and loading states are reused.
5. Verify, re-review, write back actual evidence and commit; this round was not authorized to push or create an MR.

## 4. Verification and Compatibility

- Protocol: the four reasons round-trip losslessly; absence of reason still accepted; wrong reasons and unknown fields rejected; a snapshot mixing available/unavailable Providers is accepted whole.
- Services: Z.ai/BigModel each cover missing-Key states with/without login info, sending no subscription request; existing cases for success with/without subscription and other plans regress.
- Interaction: clicking retry on fetch failure triggers a refresh, not login; a failed retry can be retried again, success restores the current state. Real settings-page scenarios are E2E-verified, distinguishing desktop narrow-window from real phone test evidence.
- Runtime is verified through the real schema and state production/consumption functions; source-string assertions alone cannot replace protocol regression.
- Run targeted tests, typecheck, lint, architecture:check; E2E adds typecheck:e2e. Environment blocks record actual results, not faked as passing, and are not an excuse to rebuild the whole E2E infrastructure.
- Only an optional runtime field is added; no new file storage, database table or migration. App and CLI must ship together; old CLI strict does not accept the new field, so cross-version mixed use is not claimed compatible.

## 5. Actual Delivery and Remaining Issues

### Push Gate Supplement (2026-09-10)

The user asked to push the fix back to the original MR !2594's `fix/coding-plan-not-purchased-status` branch. The first pre-push affected tests: 14,484 passed, 2 failed; both failures came from the existing share components' React reference-stability checks: SessionPane passes an inline callback to the memo-confirmed Dock, and Selection Dock's default preflight creates an object each time.

To pass the normal push gate, only reference stabilization was done: the former uses a useCallback depending on `sessionId` and `updateShareDockState` to keep the current-session binding; the latter lifts the read-only idle default to a module constant. Original function bodies, state ownership, display and interaction kept, without changing the share protocol or permission rulings. Existing failing tests serve as regression; committed separately for identifying this gate-supporting fix.

After the fix, the reference-stability and share-related four test files pass 45/45, and typecheck, lint (41 warning / 0 error), architecture check and format checks of both files pass. This round is reference stabilization with no new share interaction, so the share E2E is not rerun; the full push gate then re-ran.

### Accepted Browser Interaction Case (Fixed Before Implementation)

T105-UI01: render the Z.ai and BigModel personal-plan "Fetch Failed" cards respectively; click retry, the button cannot be resubmitted while the controlled refresh is unfinished; after the first refresh still fails, retry again, and after the second restores to explicitly-not-subscribed, subscribe is shown. Login callbacks are zero throughout. Covers 390px Chinese light and 1200px English dark, saving browser errors, screenshots and refresh counts.

The case enters `packages/ui/test/browser/manual-review/pending/account-provider-key-retry.*`, reusing the existing Vite + Playwright component-browser workflow. It proves the actual card interaction; Host's actual resolution → protocol is verified separately by integration tests; the component fixture is not claimed to be full Electron or phone shared-host E2E.

### Delivery

- The sync protocol adds an optional reason field and stays strict; the `shared/account-provider-state` public subpath provides the single reason schema and derived type, Providers keep the original export names. The lightweight subpath avoids Provider builds pulling Node environment definitions through the shared main entry; package dependencies or sync commands unchanged.
- Z.ai/BigModel personal plans uniformly handle missing Key by the corresponding family's local user information. The existing early return for missing account identity upstream, other plans, caching and network adaptation are unchanged.
- The personal-plan `credential-failed` card gets its retry action through Detail; it calls the existing `useModelProviders.refresh()` → `settings-manual`, reusing its loading/version guards and error logging. The button does not trigger OAuth login; Start/Team and the upgrade flow keep their existing actions.
- The new source schema module and test files are code organization, not new storage files in the user data directory.

### Verification Evidence (2026-09-10)

- Tests added first produced 8 expected failures: 4 protocol reasons, 2 BigModel classification, 2 retry button; all fixed after implementation.
- Final 7 targeted test files 280/280 passed: protocol round-trip/strict rejection, model config build closure, plan availability, account Connection Resolver, Account State projection, card detail, navigation projection. `/tmp/todo105-final-unit.log`.
- The service integration test uses real Family Availability → Connection Resolver → Account Config Resolver → sync schema: both vendors' missing Key publish `credential-failed`, and the available Start Plan in the same snapshot is not blocked. Source search did not replace runtime protocol verification.
- Component-browser T105-UI01 four groups passed: two vendors × (390px Chinese light / 1200px English dark). Real clicks verified retry request counts, disabled-while-refreshing, clicking again after failure, the subscribe button after recovery, zero login calls, no page JS exceptions. Log `/tmp/todo105-browser.log`; screenshots and browser logs `/tmp/forge-todo105-browser/`. The initial environment lacked Chromium / libatk; ran after installing the browser and reusing existing temporary dynamic libraries; the first English assertion mistakenly wrote Failed to fetch, corrected to the product's existing translation Fetch failed, without changing product copy.
- `pnpm typecheck` passed (including desktop `tsconfig.e2e.json`); `pnpm lint` 0 error / 41 warning, the warnings not in this change's production code; `pnpm architecture:check --changed` 0 violation / 0 baseline / 0 new. Format and `git diff --check` passed.
- The changed modules shared, provider, services, ui are all unmanaged modules in the current policy, and context declares no independent CONTRACT; this round added no cross-layer IO or mutable state owner.

### Boundaries and Remaining Verification

- The current Key fetch returning null still does not distinguish network, Key creation or OAuth failures; no new "explicitly OAuth invalidated" detection or reason enum was added. Missing Key does not trigger forced re-login.
- The browser fixture only proves actual component interaction; full Electron, real account API and real phone shared-host/SSH were not run. The former follows the original branch's recorded environment/fixture gaps; remaining product-link verification is uniformly registered to Todo102, without claiming end-to-end full coverage.
- The current Linux browser lacks Chinese fonts, so Chinese screenshots show missing-glyph boxes; Chinese DOM copy and click assertions pass, but screenshots cannot serve as Chinese glyph/typography acceptance evidence.
- The App/CLI paired-release requirement is unchanged; a new App with an old CLI is still incompatible with the new field. No user config written, no storage migration added, not pushed to remote, no MR created.

The original branch's historical doc is `docs/coding-plan/connection-status-semantics.md`; its "Fetch Failed → Re-login" and §7.2's unadjudicated candidates have been superseded by this Todo's user rulings.
