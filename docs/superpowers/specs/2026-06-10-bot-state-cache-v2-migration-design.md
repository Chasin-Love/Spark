# Bot State/Cache V2 Migration Design

## Background

Bot currently uses `bot-state.json` for runtime state and draft selections, and `bots-model-cache.json` for the model-provider cache. After the model-provider config migrated to `config.json`, Bot can still read historical provider ids or old model snapshots from the old state/cache, so `/model` shows the old `providerId/modelId` as the current model, while selecting a provider reports the model provider not found.

`model-providers.json` already has migration logic to `config.json`. Bot's state/cache should not reimplement provider-config migration, but reuse `modelProviderService.getAll()` for the migrated authoritative provider data, then upgrade Bot's own runtime state and cache to the new files.

## Goals

- Add `bot-state.v2.json` and `bots-model-cache.v2.json`.
- New-version Bot prefers reading and writing the v2 files.
- When a v2 file does not exist, read the old `bot-state.json` and `bots-model-cache.json` only as migration input.
- After migration, do not modify or delete the old files; old app versions keep working with the old logic.
- Bot provider/model snapshots follow the provider data migrated into `config.json`.
- Avoid keeping draft models that cannot resolve in the new provider structure.

## Non-Goals

- Do not merge Bot runtime state into `config.json`.
- Do not change the write logic of the old `bot-state.json`, `bots-model-cache.json` or `model-providers.json`.
- Do not change Bot command semantics, the authorization model, workspace selection rules or third-party platform adapter protocols.
- Do not migrate or expose provider API keys; the Bot model cache still only stores non-sensitive fields usable for selection display.

## Files and Versions

The top-level structure of `bot-state.v2.json` contains:

- `version: 2`
- `migratedAt`
- `source?: { stateUpdatedAt?: number }`
- `bots`: the v2 form of the existing bot state

The top-level structure of `bots-model-cache.v2.json` contains:

- `version: 2`
- `updatedAt`
- `migratedAt?`
- `source?: { cacheUpdatedAt?: number }`
- `providers`: the sanitized provider/model snapshot from `modelProviderService.getAll()`
- `modelIdRemaps?`: only old-to-new model mappings provably unique at migration time, for state-migration reuse

The v2 cache's provider list is not a direct copy of the old cache. The old cache is only auxiliary input, used to understand whether an old draft model or old cache entry can still map to a new provider.

## Migration Flow

On Bot service initialization, load in order:

1. If both v2 state/cache exist and the schema is valid, use the v2 files directly.
2. If any v2 file is missing, read the corresponding old file as read-only migration input.
3. Call `modelProviderService.getAll()` for the current authoritative provider list. That call keeps reusing the existing `model-providers.json -> config.json` migration logic.
4. Generate `bots-model-cache.v2.json`:
   - the provider snapshot comes from the current authoritative provider list;
   - sensitive fields are filtered out;
   - the migration source time is recorded;
   - verifiable unique mappings are generated for old providers/models.
5. Generate `bot-state.v2.json`:
   - keep non-provider fields like workspace, active task, pending permission, platform offset, reply mode, mode, thoughtLevel;
   - run provider/model validation and migration on `draftOptions.model`;
   - on match failure or ambiguity, clear that draft model, returning Bot to the safe no-model-selected state.
6. Later runs only read and write the v2 files, never writing the old state/cache again.

## Model Migration Rules

Migrate a draft model in conservative order:

1. If the old value's `providerId` exists in the authoritative provider list and the `modelId` still belongs to that provider, keep it directly.
2. If the `providerId` does not exist, but the old cache can provide a provider name, and `(provider name, modelId)` matches exactly one provider in the authoritative list, migrate to that provider id.
3. If the old value only contains a modelId, and that modelId appears only once in the authoritative provider list, it can migrate to that provider.
4. Anything else counts as not safely migratable: clear the draft model and log one `warn`.

No fuzzy matching here, no guessing providers by similar names, and no random choice when the same modelId hits multiple providers.

## Compatibility and Rollback

- After a new version writes the v2 files, old versions can keep using the old files; since the new version never modifies the old files, it does not break old-version reads.
- If the user rolls back to an old version, that version cannot see the v2 files and keeps reading the old state/cache.
- If a v2 file is corrupt, the new version can regenerate the v2 files from the old files and the current provider config; if the old files are also corrupt, it starts with empty state/cache.
- Deleting the v2 files triggers a re-migration, but does not restore provider/models already invalidated in the old files.

## Logging

Migration only records low-frequency lifecycle logs:

- `info`: a v2 file is missing and migration starts; migration completes.
- `warn`: old state/cache read failure, invalid v2 schema, a draft model that cannot migrate safely.
- `error`: v2 file write failure and Bot cannot keep loading state.

Logs use the service-layer `createServiceLogger(scope)` and never record API keys or full provider secrets.

## Verification

Add Bot service storage/migration unit tests covering:

- when v2 files exist, prefer v2, not reading old files as authoritative data.
- when v2 files do not exist, migrate from old state/cache, writing only the v2 files.
- keep the draft model when providerId/modelId are still valid.
- migrate the draft model when the providerId changed but provider name + modelId match uniquely.
- clear the draft model on multi-provider matches or no match.
- the generated model cache provider snapshot comes from `modelProviderService.getAll()`, not a direct copy of the old cache.
- the migration output contains no provider API key.

After completing the implementation, run:

- related Bot migration unit tests
- `pnpm typecheck`
- `pnpm lint`
