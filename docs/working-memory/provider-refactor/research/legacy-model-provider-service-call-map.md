# Legacy IModelProviderService Call Surface

> Investigation date: 2026-08-17
>
> Scope: M2 Host Settings / Selection RPC migration
>
> Document identity: historical call-surface evidence from before and after the M2 migration. The body keeps the "current" state as of the investigation; major consumers have migrated,
> and legacy DTOs, Snapshots, interfaces and fallbacks not yet physically retired are tracked by
> [`../steps/02-provider-config-and-registry-cleanup.md`](../steps/02-provider-config-and-registry-cleanup.md).

## Conclusion

`IModelProviderService` is not a domain service that can be replaced as a whole. It carries config settings, model selection, account plans, connectivity tooling and the Host→Worker migration bridge at the same time. The new chain retires legacy methods by purpose:

| Legacy method | Current main use | Target owner |
| ------------------------------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `getAll` / `getAllCached` | settings page, model selection, usage UI, legacy execution sync | Settings View or Selection View; no longer distinguishing "trigger remote sync" from "read-only cache" |
| `save` / `delete` | settings page and API Key login form writing Provider | `ProviderSettingsService` writing Personal Config |
| `getDisplayOrder` / `saveDisplayOrder` | settings page and selector ordering | ProviderConfig / ModelConfig's own ordered Overlay; the legacy standalone Preference retires |
| `resolveWorkspaceModelSelection` | mixed resolution of legacy Provider, Workspace Preference and config files | deleted; unified Spark Agent echo uses only the prepare response, App Recent and Model Selection View |
| `getEndpointSuggestions` / `getModelsByEndpoint` | Endpoint suggestions and remote model probing of the legacy Add Provider form | the current settings form now fills Provider Config explicitly; the two legacy interfaces with no production caller and the `client/configs` query implementation are deleted |
| `getCatalogProviders` | settings page reading the legacy Catalog | retired after Official Config replaced Catalog |
| `testModelConnectivity` | explicit connectivity test on the settings page | standalone Connectivity Service; results do not enter the Registry |
| `refreshPresetProviders` | syncing remote Builtin/Preset and rewriting the legacy Store | retires after Official Config Source / Account Access Source each refresh |
| `refreshCodingPlanApiKey` / `clearCodingPlanApiKey` | login, reconnect and plan switching | Account Request Auth / Account Access Service |
| `setProviderRuntimeHeaders` | Start Plan one-time security-check Header and temporary Header | deleted; one-time Headers pass only through request-level Runtime Header responses |
| `getProviderRegistrySnapshot` | settings connectivity test and a few legacy compatibility calls | local startup gating and model selection now read the Selection View; the complete Snapshot remains only for remaining execution compatibility and retires eventually |
| `applyToProvider` | syncing the legacy selection and complete Provider config to the Agent | deleted; Submission carries the Selection and the Worker builds its own Registry |

The legacy Preset sync network-failure fallback no longer creates a Start Plan. The compatibility fallback of API Key Providers is kept for now; an Account
Provider must form the Account Overlay from account connection and entitlement facts, not be inferred from a local model whitelist.

## New Host Service Surface

The new Runtime first exposes two independent RPC services:

```text
ProviderSettingsService
├─ getView
├─ save / delete Personal Provider
├─ save / delete Personal Model Config
└─ reorder Personal Provider / Model

ModelSelectionService
├─ getView
└─ validate(ModelSelection)
```

They share the same `ProviderRegistryService`, obtaining model data by reading the latest View. The legacy `IModelProviderService` global Registry
change event has retired; the Renderer reads no file, Catalog or Account Access, and performs no Overlay.

## The Four Kinds of Responsibility the Current Settings Page Actually Contains

`ModelProviderSection` and `useModelProviders` currently orchestrate four different kinds of work in the same page and Hook. Splitting by responsibility during migration is safer than replacing component files one by one.

| Responsibility | Current entry | Target boundary |
| ------------------------- | ----------------------------------------------------- | --------------------------------------------------------------------------- |
| Provider / Model config editing | `getAll`, `save`, `delete`, standalone display order | `ProviderSettingsService` |
| Account and plan connection | OAuth, Credential, Subscription, Coding Plan key refresh | Account Access / Request Auth; does not enter Settings Config |
| Connection test | connectivity test | standalone settings helper service; results do not enter the Registry; legacy Endpoint suggestions and remote model discovery are deleted |
| Runtime sync | pushing the complete Registry Snapshot to open Workspaces after saving | deleted once the Worker builds its own Registry |

The Config part of the settings page can be rewritten against the new View first, while account cards and connectivity operations keep calling their existing services. During migration, account state must not be written back into Personal Provider Config, and keeping the connectivity test must not keep the legacy `save/getAll` as a source of truth.

## Ownership of Legacy Fields in the New Config

The legacy `ModelProviderConfig` contains config, Catalog markers, account state and runtime data at once. The fields that actually enter the new Provider Config:

| Legacy field | New field or ownership |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| `id` | outer `providerId` key |
| `name` | optional `label`; displays `providerId` by default |
| `logoUrl`                                                    | `logoUrl`                                                                     |
| `apiFormat`                                                  | `apiFormat`                                                                   |
| `endpoints.baseURL`                                          | `baseURL`                                                                     |
| `apiKey` | `apiKey` of the API Provider |
| `apiKeyUrl` | `apiKeyManagementUrl` of the API Provider |
| `headers` | static `headers`; the current settings page offers no editing, but Official / Account Providers may use them |
| members and order of `models` | `models` of the Provider Config |
| model properties/options/reasoning | precise Personal `ModelConfig` or Official `ModelConfigRules` |
| `source`, `modified/deleted`, `systemDisabledReason`, timestamps | do not enter the new Config; expressed by the config layer, member results, Account Access or runtime state |

The legacy `endpoints.paths` does not migrate into the new public Config. The current settings page already allows choosing only one `apiFormat`; the save boundary cleans up historical multi-protocol paths and keeps the user-entered full address in `baseURL`. At runtime the corresponding default operation path is used by `apiFormat`. Saving paths again in the new Config would re-create the retired endpoint dual-track.

Only the backend channel is established for now; the existing UI has not switched to the new types. Switching the settings page requires completing at the same time:

```text
freeze the legacy save/delete write entry
        |
        v
run the last legacy Config -> Personal Config import
        |
        v
ProviderSettingsService becomes the sole write entry
        |
        v
delete legacy UI writes and standalone display-order writes
```

These four steps must be in the same migration sequence; legacy writes must not continue after the new Personal file is generated.

## Consumers Still Requiring Separate Handling

`getAll/getAllCached` is still called by Usage, the official-version security check, Provider Family migration and Bot compatibility branches. Local Bot candidacy, status display and startup migration have switched to the Selection View; local Repo Wiki display and warmup have also left the legacy Snapshot. Session create/resume/set/send, V4 draft warmup, replayable/Bot V4 create and Automation model switching no longer derive ordinary runtimeModel from the legacy Snapshot, and a local V4 model-switch failure no longer restores from the legacy Snapshot; the legacy reads remain only for Entries without the new services assembled, desktop-attached remote and explicit compatibility calls. The remaining calls do not all need the same kind of data:

- Calls that only display or select models now read the Selection View.
- Calls that need to edit explicit config now read the Settings View.
- Calls that need plan identity or credentials now read the Account Service.
- Calls that need to execute a model create a Model through the Registry.
- Calls existing only for Host→Worker sync are deleted with the migration bridge.

So the UI switch must not be implemented as "converting the new View back into `ModelProviderConfig[]`"; that would keep the legacy complete structure as an implicit source of truth with the same mixed semantics.

## Migration Semantics of the Client Proxy

`RemoteServiceAccess` creates a proxy directly from the channel name; the proxy object existing does not mean the peer has registered the channel. So the optional fields on `IServiceAccessor` are only migration-period TypeScript assembly compatibility and must not use `service !== undefined` as remote capability negotiation.

The current settings page reads Provider Settings from the Local Host of its own window. Until the new Registry of the remote Environment is connected, it keeps using the legacy Remote service chain. Once every Entry has registered the new channel, delete the optional markers; if cross-version Host capability probing is needed later, add an explicit protocol capability instead of inferring from whether a proxy object exists.
