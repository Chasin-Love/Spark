# ZAI / BigModel Provider Family Domain Boundary

> **Historical implementation notes, superseded by Provider Refactor's Provider Group, Account Overlay and Access Config.**
> The `AppSettings.providerFamilyDomain`, `ModelProviderService` and Registry filter chain below are no longer
> the current Provider source of truth. The current design is in `docs/working-memory/provider-refactor/design/`.

Spark's ZAI / BigModel built-in model provider mutual-exclusion boundary is decided by the provider family domain after the user connects successfully. The OAuth login state still records the currently logged-in provider, but is no longer the sole source of truth for the model provider runtime domain.

## Sources of truth

- The current model provider runtime domain uses `AppSettings.providerFamilyDomain`, valued `"zai"` or `"bigmodel"`.
- `providerFamilyDomain` is written only on a successful OAuth login or API Key save in WelcomeScreen.
- `providerFamilyDomainMigrated` marks whether old data has been migrated, avoiding an auto-restore from the old `oauth:active_provider` after the user signs out.
- The current App OAuth login provider keeps using `oauth:active_provider`, representing only the auth fact.
- The ZAI login mirror uses `oauth:zai:*`, where `forgejwttoken` is the ZAI Start Plan runtime's JWT.
- The BigModel login mirror uses `oauth:bigmodel:*`.
- The standalone provider connection is no longer a source of truth.

## Mutual-exclusion rules

- With no `providerFamilyDomain` selected, WelcomeScreen shows the ZAI and BigModel connection entries.
- With `providerFamilyDomain === "zai"`, the ZAI group is available and the BigModel group is system-disabled and filtered from the provider registry.
- With `providerFamilyDomain === "bigmodel"`, the BigModel group is available and the ZAI group is system-disabled and filtered from the provider registry.
- Switching to the other provider family takes effect only after a successful OAuth login or API Key save; cancel or failure never changes the current domain.
- ModelProviderService clears the derived apiKey of non-current domains, writing `systemDisabledReason: "oauth_provider_inactive"`. That reason keeps its historical name; its current semantics is provider family inactive.
- Unlinking a ZAI / BigModel provider is equivalent to an App logout of the matching active provider; no standalone provider connection unlink API exists anymore.
- A ZAI logout also clears the derived apiKey / availability of `builtin:zai-coding-plan` and `builtin:zai-start-plan`; a BigModel logout clears `builtin:bigmodel-coding-plan`.
- On signing out/unlinking the current `providerFamilyDomain` or deleting the current domain's last usable credential, clear `providerFamilyDomain` and update `providerFamilyDomainUpdatedAt`. `providerFamilyDomainMigrated` stays true.

## Runtime projection

- The provider registry only syncs the ZAI / BigModel group matching the current `providerFamilyDomain`.
- ZAI Start Plan projects `forgejwttoken` into the registry only when `providerFamilyDomain === "zai"`.
- Coding Plan key refresh should only happen after a login or explicit Connect; ordinary preset metadata sync never restores an old key across providers.

## Data migration

- If `providerFamilyDomain` already exists, the user's choice is not overwritten.
- If `providerFamilyDomain` does not exist and `providerFamilyDomainMigrated !== true`, migrate once from old state at startup:
  - When `oauth:active_provider` is `"zai"` or `"bigmodel"`, write the same domain.
  - With no active provider but only one family holding a locally usable credential, write that family.
  - With credentials on both sides or neither, write no domain and wait for WelcomeScreen to let the user choose.
- Whether the inference succeeds or not, write `providerFamilyDomainMigrated = true`, avoiding repeat migration later.
