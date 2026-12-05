# Todo117: keep the account domain on Provider save, complete plan selection, and remove account disabling

> Status: 2026-09-11 implementation, local review, related unit tests, and shared-browser verification passed; final batch acceptance and push pending. Real-phone shared-host / Pro joint debugging not run, not counted as tested this round.

> Latest adjudication (2026-09-11): built-in account Providers are all non-disableable, replacing the original "only hide the entry, existing enabled=false stays effective". Manual Key Providers (including instances created from preset templates) can still be enabled/disabled.

## Background and root cause

Air logs show that after the Provider Overlay was saved at 15:12:34, `providerFamilyDomain` was cleared from `bigmodel`; then a team was selected with entitlement true, but the account domain was still missing, and Account State's `current=false` made plan models unselectable. The logs did not record that save's full parameters, so it cannot be asserted which control the user clicked.

`ModelProviderSection.handleSave()` actively cleared the account domain based on the post-save `executable`, conflating config execution eligibility with the user's connection choice. A plan switch only wrote the plan selection and could not restore the account domain; the settings page falling back to the login identity looking normal also says nothing about the Host's persisted selection being complete.

## Adjudicated changes

### 1. Remove the post-save auto-clearing

- A Provider save only saves the config, updates existing views, and does necessary refreshes; the branch that cleared the account domain when the current domain had no executable Provider is removed.
- Remove `hasUsableProviderInFamilyDomain`, used only by that branch, and its dead dependencies.
- Disabled, missing Key, no entitlement, or incomplete config only affects execution eligibility; it never changes the account selection, timestamps, or migration markers.
- The normal sign-out and unbind clearing logic stays. The Overlay merge mechanism is not modified.

### 2. Save the complete selection when the user actively switches plans

```text
The user actively selects a BigModel team (including reselecting the current item)
  → compare the account domain with the complete plan identity
  → on change / missing account domain: in the same settings update
       providerFamilyDomain = bigmodel
       connectionSelections.bigmodel = the selected team identity
  → reuse the existing Provider refresh and the shared execution-eligibility judgment
```

- The plan identity keeps the existing kind, organization, project, product, and other fields; the other account domain's selection is kept, and no new identity structure is invented.
- "Selection unchanged" must check both the account domain and the plan; reselecting the same item can restore a missing account domain. When both are identical, the existing retry/dedup semantics apply.
- Account-domain writes follow the existing settings timestamp and migration-marker conventions, adding no state fields.
- Triggered only by an active selection; opening the page, auto-hydration, background refresh, and entitlement changes must not auto-select a domain or plan.
- Implementation-audit addition: the current page auto-writes an invalidated team as personal after a team-subscription refresh. That effect directly conflicts with the previous item, so this item also removes the auto-reselection and its dedicated judgment function; an invalidated entitlement is still surfaced by the shared eligibility judgment, never by switching plans.
- When the target is unavailable, the shared judgment presents unavailable; do not loosen the Resolver, secretly substitute a model, or force-enable a Provider.

### 3. Remove the master-disable capability from account Providers

- Judged by `access.type === "zhipu-account"`, every account Provider using that type shows no Provider master enable/disable entry in the settings UI; never judged by name or a hard-coded Provider ID.
- `api-key` and `zhipu-coding-plan-api-key` keep the master switch; a manual Coding Plan Key is not an account connection.
- Built-in account Providers are not master-disableable: the UI shows no entry, the shared config-write boundary rejects new disable operations, and shared resolution treats an existing account `enabled=false` as no longer effective; hiding only the switch while leaving an unrecoverable disabled state is not allowed. The settings view and execution eligibility read the same result, never faking enabled in the UI alone.
- The generic Provider outer `enabled` schema stays, and manual Key Providers' enable/disable semantics are unchanged; no Family switch, state cache, or data migration is added. Existing account-disabled values lose their effect without batch-deleting files or touching real user data, the implementation reusing the shared config and resolution boundaries.
- "Cannot disable" does not mean executable: the shared judgments of current connection, entitlement, credentials, config completeness, and available models keep applying; no forcing `executable=true` for accounts.
- Per-model-row enable/disable switches are unchanged; already pinned running executions are unaffected.
- This adjudication replaces the original account-type enable/disable display and disable-effectiveness requirements; paired with Todo118, the first migration does not import old built-in account disabled values. This round does not incidentally implement Todo115's title bar, menu, and manual Key switch layout adjustments.

## Scope and acceptance

- No refactor of single-connection, account sync, auth, Registry, Model Selection, or first migration; shared write/resolution only adds the account-non-disableable constraint above, first migration is Todo118's job, and no new auto-inference mechanism is introduced.
- Desktop and mobile Web reuse the shared components and settings service, adding no Host/Agent and not changing the continuous/replayable boundary. Untested ends are explicitly recorded.
- [ ] Add tests first: saving the current domain's Provider, when disabled / no entitlement / incomplete with no executable Provider, does not additionally clear the account domain or change the plan.
- [ ] Add plan-interaction tests: both account domains, same-item reselection restoring a missing domain, switching plan/team identity, an exactly identical selection following dedup; background refresh never writes a selection.
- [ ] Verify that after recovery from a missing domain, a team model meeting the original shared eligibility is selectable; no entitlement or a non-current connection is still not executable, and a disabled manual Key Provider is still not executable.
- [ ] An existing account enabled=false no longer disables that Provider; a new account disable submitted through the formal write entry is rejected, and the account settings view / shared execution result agree, never passing by fake UI display. Cover personal, team, Start, off-peak accounts, and both families separately; a model's own disabled stays effective.
- [ ] Add shared UI interaction tests: account types have no master switch, both manual Key types have one and save normally; model switches keep their behavior; cover Chinese/English and desktop/mobile widths.
- [ ] Implement the three local fixes and clean up the invalidated branches and dependencies; do not expand into fixing other existing issues.
- [ ] Batch-run the related unit tests, interaction E2E, typecheck, lint, and architecture checks; review with runtime evidence, without repeating large-scale regressions for each small item.
- [ ] Fully review every requirement of this Todo, record evidence and untested limits, and only mark complete after committing. Real user config changes need separate authorization.

## Implementation and item-by-item review (2026-09-11)

- Saving only writes the Provider; the by-executable domain clearing and its dedicated helper are removed. An active plan switch writes the complete account domain/timestamp/migration marker/original plan identity in the same update; dedup against the persisted domain, not a display fallback. The original sign-out path is kept.
- The mounted React regression additionally reproduced "background empty team list → auto-save personal"; that effect and its dedicated functions/stale tests were removed. dep:refs found only that business call across the domain; test references were separately checked with rg. The team list still displays normally, eligibility still comes from the shared result, and no account query or auto-reselection was added.
- The shared Resolver ignores an account's old false, the shared save rejects a new account false; original data is not deleted. The settings Facade and Registry use the same resolution result. Two families x four modes, no-entitlement/non-current, model disabled, and manual Key disabled are all covered.
- 503 batched unit tests passed; then added assertions for system disable reasons / missing Key and team-project changes, 18 rerun items passed (with overlap, not additive). Four real-browser card cases passed, Chinese/English, light/dark, 390 and 1200 widths; accounts have no master switch while model switches remain, and manual Key enable/disable, Key retention, single-link, and error retry do not regress.
- Root typecheck passed, lint 0 errors / 41 warnings, architecture 0 violations. The first browser launch lacked libatk and ran fine after using the existing `/tmp/zcode-xvfb-LMxR8B/root/usr/lib/x86_64-linux-gnu` isolated dependencies; no system or user config was modified.
- Scope review: no changes to Model Selection, execution objects, account sync, Overlay merging, or the remote-control protocol. Full-page callback/mount tests and shared-card browser coverage do not impersonate the real Host/phone link; the final batch still gets the delivery review.
