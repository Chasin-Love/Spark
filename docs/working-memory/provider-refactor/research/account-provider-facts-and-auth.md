# Account Provider Config, Access Scope and Request Authentication

> Investigation date: 2026-08-17
>
> Scope: the boundary design of M2 Account Access Source and the later ModelFactory
>
> Document identity: historical state-of-the-art research. Account Config, request-time authentication and the Remote Environment authority boundary have been
> [`../steps/02-provider-config-and-registry-human-in-the-loop.md`](../steps/02-provider-config-and-registry-human-in-the-loop.md)
> decided and entered the current Design and M2 implementation; the body keeps the context as of the investigation.

This doc sorts out fact ownership in the existing Start Plan, Personal Coding Plan and Team Plan chains. It records the current state and migration boundaries, without changing the current Provider Family selection behavior.

## Conclusions

The current implementation packs three kinds of data with different lifecycles into the same Provider Registry Snapshot:

```text
Provider / Model static definitions
        +
account and plan allowance scope
        +
JWT / Runtime API Key / one-time security-check Header
        |
        v
the old SparkProviderRegistrySnapshot
```

The new chain needs to be split by fact lifecycle:

```text
Official Config
├─ Account Provider's providerId, label, apiFormat, baseURL
├─ the full model set and order declared by the Provider
└─ Model Properties, Option Specs and reasoning mapping

Account Access
├─ the Account Providers the current account actually allows publishing
├─ the modelIds each Provider currently allows publishing
└─ the non-sensitive account access identity that must be pinned when a Model is created

Request Auth
├─ login Token / JWT
├─ Personal Coding Plan API Key
├─ Team Project Runtime API Key
├─ one-time security-check Header
└─ refresh and retry strategy after failure
```

The Registry only combines the first two kinds of facts. Request-time authentication does not enter the Registry, nor is it serialized to the Renderer.

## Why Account Access Still Needs an Access Identity

The current Personal Coding Plan and Team Plan can share the same `providerId`. If a Model only stores `providerId + modelId` and each request re-reads the "currently selected connection", the following sequence appears:

```text
Loop A creates a Model
└─ Personal Coding Plan selected at the time

the user switches to Team Plan
└─ the Account Service's current connection changes

Loop A's next request
└─ if credentials are fetched by providerId alone, it silently switches to Team Plan
```

This violates the established Model lifecycle: the model identity and execution config held by one continuous execution stay stable. So the entries Account Access publishes to the Registry need a pinnable access identity. It only locates "which account/plan connection to ask for request credentials" and contains no Secret.

M2 uses the following semantics:

```ts
interface AccountProviderAccessEntry {
  providerId: ProviderId;
  modelIds: readonly ModelId[];
  accessId: string;
}
```

ModelFactory copies `accessId` when creating a Model. Each model request uses that ID through the Request Auth Service to get the currently valid credential. A token refresh can affect the next request, but cannot swap the Personal connection for the Team connection, nor change the Provider or Model.

## Current Family Behavior

`filterResolvedProviderFamiliesForRegistry()` currently picks one effective Provider in each of the Z.ai and BigModel Families:

```text
API Key mode
└─ API Provider

OAuth mode
├─ Team Plan selected -> Coding Plan Provider
├─ Personal Coding Plan available -> Coding Plan Provider
└─ otherwise -> Start Plan Provider
```

This behavior carries both product selection and old Registry dedup. M2 does not change it for now. The Account Access Source should first project the same "current effective Provider + model scope", and a later independent design decides whether one Family may publish multiple connections at once.

## Current State of Static Model Facts

Existing static facts come from multiple places:

- `/client/configs` provides remote Providers, models and Schemas.
- `presetModelDefaults.ts` provides the fallback model set of the GLM Provider.
- `modelProviderServiceStorage.ts` provides fallback Providers, Endpoints and models.
- `model-provider-types.ts` stores the Start Plan free models and reasoning special cases.
- The China LLM Catalog and runtime code keep supplementing Properties, Option Specs and the Provider Options Patch.

These sources must not keep independently feeding the Registry in the target design. Stable facts need to move into Official Config; the usable model IDs returned by account interfaces only serve as the filter scope of Account Access.

Start Plan is currently the clearest example: `billing/balance` returns the model IDs the plan allows, and `client/configs.builtinModels` supplements model facts for these IDs. In the new design, Official Config should maintain the full set of model facts, and Balance only returns the currently usable subset. When Balance and Official temporarily disagree, the Account Source must explicitly adopt last-known-good or report the config inconsistency, never temporarily creating half-complete models with only a modelId in the Registry.

## Endpoints and Product Environments

Account Provider Endpoints currently have environment branches like production and testing. For example the Z.ai Coding Plan uses `resolveZaiBusinessBaseUrl(process.env)`, and Start Plan uses the forge-plan gateway derived from the current Spark Endpoint.

Once Official Config becomes the single fact source, the Registry and Provider Factory must not rewrite these fields with `process.env` again. Each product environment should get an already fully resolved Official Config:

```text
Production Official Config
└─ production endpoints

Test Official Config
└─ test endpoints

Dev / injected Official Config
└─ local or developer endpoints
```

They use the same Schema and can be generated per environment by the publishing service; a runtime Source still only reads one complete document. This way environment selection belongs to Official Config publishing and injection, not a fourth fact source of the Registry.

## Request Authentication Status Quo

The three Plans have different request credentials:

```text
Start Plan
├─ the spark JWT from login
└─ a one-time security-check Header obtained before the request attempt

Personal Coding Plan
├─ OAuth access token for querying account and plan
└─ create or copy a model-call API Key through business interfaces

Team Plan
├─ the selected organization / project
└─ create or copy a Runtime API Key for that project
```

The old implementation sometimes wrote or projected a copied Key or JWT as the Provider `apiKey`. The new Account Access Source must not follow this shape. The Request Auth Service needs to fetch request material by the pinned access identity, and handle caching, refresh and forced refresh after auth failure itself; these strategies do not change the Registry View.

## Decisions Still Needed Before Implementation

The Account Access Source implementation needs one product semantic settled first:

```text
Option A: each Provider Family publishes only the currently effective connection
Option B: publish multiple usable connections at once, and let ModelSelection carry the connection identity
```

Option A keeps the current behavior and keeps `providerId + modelId + options` sufficient to express a Selection. Option B would widen the selector, Session persistence, the Submission protocol and Model identity boundaries. M2 adopts option A; whether or not it expands later, a Model must pin its creation-time `accessId`, avoiding drift with the global selection at runtime.
