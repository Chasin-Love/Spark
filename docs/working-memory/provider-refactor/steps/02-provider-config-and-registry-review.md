# M2 new-code review

> Status: pre-launch review snapshot
>
> Date: 2026-08-20
>
> Initial review baseline: `origin/staging` `7c49a63ee381`, M2 branch `8fd68b123417`
>
> Current state: the settings form DTO and the public Adapter Factory dual track identified in the initial review have been deleted; current facts are governed by
> M2 Cleanup and the subsequent Implementation Log
>
> Stage goal: [`02-provider-config-and-registry.md`](./02-provider-config-and-registry.md)
>
> Retirement result: [`02-provider-config-and-registry-cleanup.md`](./02-provider-config-and-registry-cleanup.md)

## Conclusion

M2 has essentially completed the Provider fact-source switch. Official, Personal and Account Config form the sole Registry input; the old Provider Store, Catalog/Preset branches and Workspace Provider Snapshot no longer participate in the steady-state resolution of ordinary long-term Providers.

At the initial review, about `1.4k-1.9k` lines of the new production code belonged to the runtime transition boundary, and another `0.7k-0.9k` lines handled one-time legacy config and credential migration. These numbers explain the problems found in the initial review and no longer represent the current branch size; the settings form DTO, Runtime Config assembly of ordinary execution and several old Services stores have been deleted in the later closeout.

Two different natures need distinguishing here:

```text
one-time migration
└─ reads old facts, writes the new format, then exits the run chain

runtime transition boundary
└─ old/new types or execution mechanisms still connect within the same run
```

The former affects code size and maintenance cost, but does not constitute a steady-state dual fact source. The latter reflects that the settings UI, temporary models and Adapter boundaries still have follow-up closeout work.

## Change size

The numbers below come from `git diff origin/staging...HEAD`. Statistics exclude `pnpm-lock.yaml`; file classification counts production source, tests and Markdown docs, and due to rename detection and a few non-Markdown config files, category totals may differ from the Git total by a few lines.

| Content | Added | Deleted |
| --- | ---: | ---: |
| entire branch diff | 42,805 | 54,206 |
| excluding lockfile | 42,754 | 54,205 |
| production source and runtime config | 17,275 | 24,915 |
| tests | 15,441 | 28,237 |
| Markdown docs | 10,036 | 1,053 |

Of the new production content, `@spark/provider`, `@spark/provider-node` and Official Config total `6,436` lines, of which the pure domain and Node Source/Repository implementation is `4,120` lines and Official Config is `2,316` lines. This part forms M2's most concentrated new design skeleton.

## Fact chains already cleanly switched

Ordinary long-term Providers now follow the same chain:

```text
Official Config
      +
Personal Config
      +
Account Config
      |
      v
Process Provider Registry
      |
      +-- Settings / Selection View
      +-- Selection validation
      +-- Model creation
      └-- request execution
```

Production protocol Entry, Prompt CLI and TUI all start a process-level Registry and pass it into `createZCodeApp()`. With the Registry enabled, the old model list explicitly does not participate in model candidates, and the old `modelCatalog` serves only as first-time migration input. The steady-state responsibilities of the old `ModelProviderService`, OAuth Preset Repo, Catalog Sources and Workspace Provider Catalog have been deleted.

So the current main problem is not the old Provider Store still deciding execution in the background, but the new facts having to pass through several old interface shapes to reach not-yet-migrated consumers.

## Runtime transition boundary

### The settings page old form DTO has retired

The initial review found the settings page still round-tripping through the old form DTO:

```text
ProviderSettingsView
        |
        v
old ModelProviderConfig form DTO
        |
        v
user edits
        |
        v
ProviderConfigObject / ModelConfigObject
```

The later closeout deleted `providerSettingsLegacyProjection` and the corresponding reverse conversion. The Renderer form now directly carries
`ProviderConfigObject` and `ModelConfigObject`; after save, the Provider Settings Facade writes Personal Config and waits for the
Registry refresh. The edit draft is still Renderer-private state, but no longer uses the old endpoint, kind, modalities or reasoning
patch DTO.

### The Core no-Registry assembly branch has retired

The final closeout made `providerRegistry` a required dependency of `createZCodeApp`, and migrated the Bootstrap tests, Compact /
Memory E2E and Prompt Trajectory. The old `RuntimeModelConfig / ModelCatalog` no longer carries Provider facts for the bare
App Factory; tests needing custom models explicitly create a test Registry, and protocol Entry keeps using the process Registry.

This closeout deleted the code-level dual track originally reviewed in this section. `RuntimeModelConfig` is still used for the current Turn's temporary Provider
input and Core transition fields, and is no longer the App startup source of ordinary long-term Providers.

### Turn temporary models keep borrowing the Runtime Overlay

This part is about `200-300` lines, mainly located at:

- `apps/spark-cli/packages/bootstrap/src/app/turn-execution-model-source.ts`
- `apps/spark-cli/packages/bootstrap/src/app/turn-model-overlay.ts`
- `apps/spark-cli/packages/bootstrap/src/app/runtime-model-factory.ts`

Ordinary Providers are already served by the new Registry. Temporary inputs like idle tasks still convert through the old Turn Overlay into `ExecutionScopedModelSource`:

```text
ordinary long-term Provider -> Process Registry

Turn temporary Provider -> Runtime Overlay -> ExecutionScopedModelSource
```

This boundary is already limited to Turn scope and does not write into the Registry or Workspace Preferences. Workspace/Session-level Provider Overlay has been deleted. After the execution-scoped Provider design completes, the old Runtime Model Config and Catalog conversion can be deleted.

### The new Registry compiles into the existing AI SDK execution Registry

`provider-registry-model-runtime.ts` adds about `448` lines, compiling the Provider Registry into the existing `AiSdkModelRegistryConfig` and creating the M1 `Model` through the existing `AiSdkModelAdapter`.

```text
Provider Registry
        |
        v
AI SDK Runtime Registry
        |
        v
AiSdkModelAdapter
```

This is a runtime implementation projection, not a second fact source: whether a model exists, its Properties, Option Specs and Selection are all decided by the new Registry. It still exposes that the Adapter internally keeps another Provider representation, and reasoning parameters also need conversion here into the old `providerOptions` shape.

This layer can keep evolving with the Adapter/Reasoning topic and does not block M2's Config and Registry launch. If "transition code" is defined as everything that needs replacing in the future, it should count; if only dual fact sources are audited, it is not a failure item.

### Narrow compatibility of Account identity

The old account-less scoped `accessId` and the old Coding Plan Key keep a small amount of resolution and first-import logic, about `50-100` lines. The new Account Source only produces scoped accessIds with account identity; request-time compatibility is only used to recognize old Models/Sessions that already existed during migration.

The exit condition is the end of the compatibility window for old Sessions and the old Credential Store. New code must not produce account-less scoped Account Access IDs anymore.

## One-time migration code

One-time migration is about `0.7k-0.9k` lines, mainly concentrated in:

- `legacy-cli-personal-provider-config-importer.ts`；
- `legacyPersonalProviderConfigImporter.ts`；
- `legacyAccountProviderApiKeyLoader.ts`；
- the `importLegacy` boundary of Personal Config and Model Selection Repository.

They follow the same lifecycle:

```text
new config missing or version too old
        |
        v
read the old physical format
        |
        v
generate and validate the versioned new Config
        |
        v
backup, atomic write
        |
        v
only read the new Config from then on
```

This group of code contains the old Catalog, old Provider Models, old reasoning patches and compatibility defaults; it is complex, but is not called back by the Registry steady-state path. After the migration window ends, it should be deleted module by module, to avoid evolving into a long-term format compatibility layer.

## Complex but on-design code

Account Provider connection resolution, Personal/Team Key, request-time auth and Account Source code are similarly complex, but the complexity comes from accounts, entitlements and dynamic credentials themselves. They have converged to:

```text
account and entitlement facts -> Account Config
request credentials       -> Request Auth Service
static Provider  -> Registry
```

As long as these modules neither regenerate Provider static facts nor backfill the Registry from the old Provider Store, they should not be classified as compatibility debt merely for being complex.

## Follow-up closeout order

The core gate to keep before launch is: ordinary production entries must assemble the new Registry, the old Store may only be used for one-time migration, and the Turn Overlay must not expand to steady-state Providers.

The recommended post-launch closeout order:

1. Replace `turnRuntimeModel` and the old Overlay in the execution-scoped Provider stage.
2. In the Adapter/Reasoning stage, keep converging the AI SDK Runtime Registry projection, avoiding business layers re-understanding `providerOptions`.
3. After the compatibility window ends, delete the old Personal Config, Account Key and unscoped-accessId migration code.

The Registry dependency of production `createZCodeApp()` has become a required mechanical constraint, and test Harnesses must also explicitly assemble the Registry;
it is no longer a follow-up item. M2 can now enter launch closeout, but "the fact source is unified" must not be miswritten as "all old types and execution
mechanisms are already deleted". The former already holds; the latter still needs the explicit, measurable retirement steps above.
