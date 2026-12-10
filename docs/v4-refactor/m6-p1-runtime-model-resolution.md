# M6 Phase 1: CLI provider/credential resolution (runtimeModel) historical design

> **Status: superseded by the Provider Refactor, kept only for the option choice and migration trail.** The current norm is that the
> Provider Registry and ModelFactory of the target Environment create the Active Model; `workspace model catalog`, the `runtimeModel` fallback,
> `workspace/updateProviderRegistry` and the credential snapshot push are gone. For the current facts see
> `docs/working-memory/provider-refactor/design/`。

Fill in the groundwork for v4 "model switching only supports a direct switch within the same provider": make **cross-provider / switching connection mode** really take effect in the runtime.
Builds on `m6-model-selection-parity.md`; the user ruled full alignment while keeping the default fallback and the coding-plan logic.

## 0. One-line conclusion (key finding after surveying both sides)

**The app never hand-builds runtimeModel.** The old toolbar only pushed the "model ref selection", and the real `runtimeModel`
(credentials/endpoint/Start-Plan JWT header/Team-Plan projectId+key/official version safety check header/thought narrowing) is
resolved lazily by the **surviving service layer** (`packages/services/.../forgeAgentService.ts` + `modelProviderService.ts`)
**from the app's provider registry snapshot** on every RPC dispatch. This service layer is **shared infrastructure,
not the deleted UI toolbar, and not in the CLI `forge-protocol/` forbidden zone**, so v4 can reuse it as a whole.
→ **"Keep coding-plan + default fallback" comes almost free: just reuse the resolution/registry snapshot of the service layer, no rewrite.**

## 1. Current facts (survey of both sides)

### CLI side (apply primitive + fallback)

- The v4 handler `forge-protocol-v4/commands/handlers/model-config.ts:41` only does `app.setModel(formatModelRef)`,
  **which only reselects a model within the current registry and does not change the provider client** (the comment at :36 admits it).
- The core primitive that really changes the provider client (v4 can call it natively without touching the forbidden zone):
  **`record.app.setModelCatalogOverlay(overlay)` (installs a provider registry with credentials → `modelAdapter.replaceRegistryConfig`, `app/model-catalog-overlay.ts:69`) → then `app.setModel(...)` + optional `setThoughtLevel`.**
- The overlay is built by `createModelCatalogOverlay(catalog, env)` (`forge-protocol/workspace-model-catalog.ts:1181`)
  from `context.workspaceModelCatalogs`; the catalog is pushed in by `updateProviderRegistry`.
- **No-bridge rule** (`bootstrap/tests/v4-native-boundary.test.ts`): the v4 directory forbids importing any `forge-protocol/`
  path (including server-operations **and** workspace-model-catalog); but `record.app.*` / `record.app.runtime.*`
  can be called freely. **The binder `v4-bridge.ts` is in the old directory and may legally import the primitives of workspace-model-catalog** → the overlay build goes through host capability injection.
- **CLI fallbacks to keep** (all outside the apply write path, untouched in this Phase and kept as is):
  `reconcileResumedRuntimeSettings` (`server-operations.ts:3106`: `runtime_model_authoritative` :3136 + `persisted_model_unavailable` keeps the current value and warns :3145),
  `derivePersistedRuntimeSettings` (:3013), `ensureSessionModelAvailableForNextTurn` (:2535, **already bound as the v4 `ensureModelReady` hook**), `DEFAULT_MODEL`/`createModelConfigMissingError` (`model-config.ts:33/47`).

### App/service side (resolves runtimeModel + coding-plan + fallback)

- **Two layers**: toolbar (three handlers of `modelChangeActions.ts`: push the model-ref + decide restart + push the registry)
  → service (`forgeAgentService.ts`: `const runtimeModel = params.runtimeModel ?? await resolveRuntimeModelConfig({...})`, resolved lazily from `modelProviderService.getProviderRegistrySnapshot()` and sent down with the RPC).
- **runtimeModel resolution engine** (service, shared, **reuse, do not rewrite**): `resolveRuntimeModelConfig` (`forgeAgentService.ts:1569`) + `createRuntimeModelConfig` (:645) + `modelProviderService.buildProviderRegistrySnapshot` (:803).
- **Coding-plan/start-plan/team-plan credential injection is all in the service layer** (⚠️ keep):
  `pickResolvedFamilyProvider` (connection mode Start/APIKey/Coding/Team selection, :196),
  `buildStartPlanRuntimeAuthorizationHeaders`（Start Plan `Authorization: Bearer <jwt>`，:541）、
  `resolveSelectedBigModelTeamPlanRuntimeApiKey`（Team Plan org/projectId + project key，:559）、
  the helper that strips the one-time official version safety check header (:516),
  `resolveSupportedRuntimeThoughtLevel` (drops thought if the target model does not support it, :615),
  the Team Plan removal guard (if the provider is filtered out, throw unavailable and do not silently fall back to a personal key, :1615/:855).
- **runtimeModel schema**（`shared/forge-protocol/index.ts:523` `forgeModelRuntimeConfigSchema`）：
  `{revision, generatedAt, model{providerId,modelId,variant?}, provider(providerId,kind,apiFormat?,baseURL?,apiKey?(inline/credential/env),apiKeyRequired?,headers?,providerOptions?,models[]…), thoughtLevel?}`。
- **service contract**: `IForgeAgentService.setModel({..., model, runtimeModel?, modelProviderFamilySelectedKeys?})` / `updateRuntimeModelConfig({..., runtimeModel, applyModelSelection?})` / `updateProviderRegistry({..., registry})`.
- **App fallbacks to keep** (most belong to Phase 2; this Phase only needs to reuse the part the service resolver brings itself):
  the built-in fallbacks inside `resolveRuntimeModelConfig` (history missing→undefined so the agent recovers :1583; provider removed→throw unavailable :1615; stale default→first available in the registry :1678).
  The toolbar-side `resolveUnavailableModelListFallback` / `resolveLoginProviderFirstModel` / `<synthetic>` / context-window guard / recovery path belong to **Phase 2** (not done in this Phase, but the design must not block them).

## 2. Core design: 1c hybrid (user ruling 2026-07-07)

How runtimeModel (with credentials) gets into the CLI: after comparing three options, **1c hybrid was chosen**: normally go 1b (the CLI resolves from the pushed
registry), and when the provider is not in the registry (just added / race / remote) fall back to 1a (the app resolves runtimeModel and pushes it with the command).
This lands the user's words verbatim: "prefer what the app passes (registry) / if none use the current CLI value / update sync (re-push)".

| Option                          | App side                                                                                            | v4 protocol                                                   | CLI side                                                                                                             | Assessment                                                                                                          |
| ------------------------------- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| **1a push runtimeModel on every switch**  | reuse the service resolver to resolve runtimeModel and put it in the `switchModelConfig` payload                         | `switchModelConfig` additive `runtimeModel?` (heavy schema) | the host capability merges `runtimeModel.provider` into the catalog + builds the overlay + setModel                                    | closest to the old version (legacy `session/setModel` always carried runtimeModel), most stable, supports remote; but credentials ride on every command and v4 protocol coupling is a heavy schema |
| **1b CLI resolves from the pushed registry** | send only `{provider,model}` (current state), ensuring the registry has been pushed (re-push on connection/credential change)                    | zero change                                                    | the host capability builds the overlay from `context.workspaceModelCatalogs` + setModel                                          | cheapest (no protocol change, no credentials flying around), closest to v4 "CLI authority"; depends on registry freshness                                     |
| **1c hybrid (recommended)**             | normally 1b (registry authoritative); when the provider is not in the CLI registry (just added / race / remote) fall back to 1a with runtimeModel | additive `runtimeModel?` (optional, for fallback only)                | host capability: use the runtimeModel if the payload has one; otherwise build the overlay from the registry; if both are missing → throw unavailable so the app re-pushes and retries | lands exactly the user's three-step: **prefer what the app passes (registry) / if none use the current CLI value / update sync (re-push)**; the fallback chain is complete            |

**Recommend 1c**: it matches the user's mental model verbatim ("prefer what the app passes to the cli; if none use what the cli returns; update sync"), with the registry as the norm and runtimeModel only as the race/remote fallback. To land quickly first, do the **1b minimal closed loop** first (relying on the existing registry push), then add the 1a fallback.

## 3. Step-by-step implementation (1c)

**Layer A: v4 protocol (additive)** `packages/shared/src/forge-protocol-v4/command.ts:65`

- Add `runtimeModel?` (optional) to `switchModelConfig`. The schema reuses `forgeModelRuntimeConfigSchema` of `@spark/shared/forge-protocol` (a reference inside the shared package, not a CLI service bridge; if the coupling is a concern a v4 mirror can be defined, decision in §5).
- `createSession.config` likewise supports carrying it (the correct provider from the first send), consumed by `applyRequestedSessionConfig`.

**Layer B — CLI binder + handler**

- `commands/types.ts:41` `V4CommandCoreHost` adds the capability `resolveAndApplyRuntimeModel(sessionId, { model, runtimeModel? }): Promise<{applied:boolean, reason?}>` (a transitional hook whose end of life is the v4-ification of the config surface, same tier as `ensureModelReady`).
- `v4-bridge.ts:42` coreHost implementation (legal in the old directory):
  - the payload carries runtimeModel (1a fallback) → `applyRuntimeModelConfigToWorkspace` merges it into the catalog;
  - otherwise take the pushed registry from `context.workspaceModelCatalogs.get(workspaceKey)`;
  - `syncAppWorkspaceModelCatalog` → `app.setModelCatalogOverlay(overlay)`; provider missing→return `{applied:false, reason:"provider_not_in_registry"}` (do not throw, leave it to the handler to give a structured ACK so the app re-pushes and retries).
- `handlers/model-config.ts:41` `switchModelConfig`: call `host.resolveAndApplyRuntimeModel(...)` **before** `app.setModel`; `applied:false` → `failed` ACK (reasonCode `provider.notInRegistry`), not silent; the rest keeps setModel/setThoughtLevel/emitModelSelected. `applyRequestedSessionConfig` is wired the same way.

**Layer C: renderer/service (app side)**

- 1b norm: ensure registry freshness, reusing the existing `updateProviderRegistry` push; **trigger a re-push on connection mode change (P4b) / adding a provider** (aligned with the old `syncModelProviderRegistryBeforeCustomModelWrite`).
- 1a fallback: expose the service resolver for v4 to call: `IForgeAgentService` adds `resolveRuntimeModelForV4({model, modelProviderFamilySelectedKeys})` (a thin wrapper over the existing `resolveRuntimeModelConfig`, **zero rewrite of coding-plan/fallback**); SessionPane `handleSelectModel` resolves runtimeModel and resends once on a `provider_not_in_registry` receipt.
- Keep the toolbar fallbacks (the main body of Phase 2, but this Phase must not block them): the context-window guard's confirmation/compaction when switching to a small-window model in a session (`modelSwitchContextWindowGuard`, reserve 64k); the restart-runtime decision (switching models for a non-GLM external agent type needs a restart, **GLM does not restart**, so the v4 main GLM basically never triggers it).

### 3.1 Phase 2 app fallback closeout semantics (2026-07-09)

Phase 2 restores only two old behaviors and does not rebuild the full old toolbar state machine:

```text
用户选模型
  -> SessionPane 发 switchModelConfig(provider, model, thought)
  -> CLI ACK: failed/provider.notInRegistry
  -> app 强制 syncWorkspaceModelProvidersToAgent(force=true)
  -> app 调 service resolver 解析 runtimeModel
  -> SessionPane 再发一次 switchModelConfig(provider, model, thought, runtimeModel)
  -> 第二次 ACK 作为最终结果，不再循环
```

Constraints:

- `provider.notInRegistry` is recovered automatically only once. If it still fails the second time, the original failed ACK and log are kept and presented by the existing error UI/debug buffer.
- The app side only syncs the provider registry and attaches `runtimeModel` to this retry; it does not change stream, snapshot, queue or replay semantics.
- The desktop is still the `desktop-continuous` realtime chain; the phone `/remote` is still the `web-remote-replayable` recovery chain. The provider registry is a workspace configuration control plane, and replayable recovery messages must not be spliced into desktop continuous, nor may the phone bypass the replayable gap/snapshot boundary.
- A remote/split-screen pane must pass `remoteSessionId` to the provider registry sync; the identity/isolation key is uniformly `workspaceIdentity?.trim() || workspacePath`, and the execution path still uses `workspacePath`.

Restore the custom provider selection when prepare/configOptions fails:

```text
workspace configOptionsStatus=error
  -> 用户仍能在模型菜单点 custom provider value
  -> app 写 last-selected + selectedSupplierKey=custom:<providerId>
  -> app 写 workspace default model
  -> app restartWorkspaceProcess(bumpRuntimeEpoch=true)
  -> app force prepare/readWorkspaceState
  -> configOptions 回填，模型菜单恢复
```

This path serves only prepare failure recovery; it does not restore the old full `modelSwitchStage` UI, the context-window guard, the cross-provider busy lock details or the old restart decision matrix.

## 4. Checklist to keep (acceptance cross-check)

- **coding-plan/connection mode** (kept by reusing the service resolver): Start Plan Authorization header, BigModel Team Plan org/projectId+project key, the one-time official version safety check header (the `applyModelSelection:false` sub-agent path, an edge case, log a TODO first), family connection selection, thought narrowing, Team Plan removal without silent fallback.
- **default fallback**: CLI resume `reconcileResumedRuntimeSettings` (two bugfixes) + `ensureModelReady` + `DEFAULT_MODEL`/missing error (kept as is); service `resolveRuntimeModelConfig` three fallbacks (history missing/removed/stale first available).
- **P4b coordination**: the connection mode Select `onConnectionValueChange` = write `modelProviderFamilySelectedKeys` (AppSettings) → registry cache invalidation → re-push (1b norm takes effect) / or resolve the new connection runtimeModel and resend (1a). **After P1 is done, P4b ≈ only adds "write the family key + trigger a re-push".**

## 5. Decision points

1. ~~1a/1b/1c~~ **Decided: 1c hybrid (user ruling 2026-07-07)**. Implementation order: first the 1b core closed loop (the CLI resolves from the registry), then layer the 1a fallback (the app resolves runtimeModel + `provider.notInRegistry` resend).
2. v4 command `runtimeModel` schema: **lean toward referencing the shared `forgeModelRuntimeConfigSchema`** (DRY, inside the shared package and not a CLI service bridge) + a provenance comment; switch to a v4 mirror if the coupling turns out too heavy during implementation.
3. The one-time official version safety check header (Start Plan sub-agent, `applyModelSelection:false`): **log a TODO in this Phase and do not wire it** (an edge scenario belonging to the sub-agent safety check path).

## 7. Implementation order (1c): progress

1. ✅ **v4 protocol additive** (`command.ts` runtimeModel?, referencing the shared schema), commit `c9c67b061`.
2. ✅ **CLI binder host capability** `resolveAndApplyRuntimeModel` (v4-bridge reuses the workspace-model-catalog overlay build, no-bridge compliant) + the types.ts interface.
3. ✅ **CLI handler** (switchModelConfig/applyRequestedSessionConfig call the capability before setModel, `provider.notInRegistry`→structured failed ACK).
4. ✅ **L2 + no-bridge gate** (4 new cases + 6 existing applyRequestedSessionConfig migrated signatures; model-config 18 / v4-commands 13 / shared-schema 8 / boundary all green; CLI turbo typecheck 20/20).
5. 🚧 **app fallback (1a), Phase 2 closeout**: the norm 1b is enough (the registry is pushed at workspace prepare, the CLI catalog has all configured providers → `catalog.providers.has` hits → cross switch takes effect). 1a covers the desync edge "the provider is in the app but not pushed to the CLI" (just added / race / remote): SessionPane receives `provider.notInRegistry` → `syncWorkspaceModelProvidersToAgent({ force: true })` re-pushes the registry → the service `resolveRuntimeModelForV4` resolves runtimeModel → `switchModelConfig` retries once with runtimeModel. On prepare/configOptions failure it only restores the custom provider selection, the workspace default write, and restart + prepare, and does not restore the old global stage UI.
6. ⬜ **e2e** (batched, run exclusively): pick a custom-key provider model → the projection switches provider + really send a round, verifying the 1b norm closed loop.

> **The P1 core (CLI enablement of cross-provider switching) is done and backed by L2; the 1a edge fallback + e2e are the closing items.**

## 6. Tests

- L2 (v4 CLI): cross-provider switch → overlay applied → `getModelRef` changes provider; provider not in the registry → structured `provider.notInRegistry` ACK; same-provider direct switch still takes the existing path; resume reconcile two-fallback regression.
- L1: the service resolver thin wrapper passes through (coding-plan/team-plan snapshot hits do not regress, reusing existing modelProvider tests).
- e2e (batched, run exclusively): pick a custom-key provider model → the projected config switches provider + really send a round; switch connection mode (after P4b lands).
- First fill in `docs/conversation-session-case-catalog.md` + the coverage matrix.
