# Current chain of the input box model, Provider and Team Plan

Updated: 2026-07-15

> **Historical chain description, superseded by the Provider Refactor.** The descriptions in this text of the App Provider Snapshot,
> `modelProviderService` and pushing the Registry to the workspace are no longer current fact. The current UI consumes the target
> Environment's Model Selection View; Provider and Account Overlay are resolved inside that Environment.
> For the current design see `docs/working-memory/provider-refactor/design/`.

## Conclusion

The input box is not the source of truth for the provider registry or session config. The current chain has three boundaries:

```text
App modelProviderService + entitlement + family settings
  -> V4ComposerToolbar 构造可见模型目录
  -> 用户选择
      draft: draftConfigRef + workspace default + 预热 session CAS
      session: V4 switchModelConfig CAS
  -> CLI runtime config（会话权威）
  -> ConversationSnapshot.config（工具条当前值）
```

- The app provider snapshot decides "which providers/models can be shown and selected".
- `ConversationSnapshot.config` decides "what model an existing session is actually on now".
- A draft has no historical session facts, and builds its initial value from the global last selection, the workspace directory and this draft's explicit selection.
- Team Plan is a connection identity of the BigModel family, not a new model type; the runtime provider is still
  `builtin:bigmodel-coding-plan`, and the team organization/project only decide credentials and request context.

## Current code entry points

| Module                                                                                       | Responsibility                                                                   |
| ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| `packages/ui/src/v4/composer/V4ComposerToolbar.tsx`                                        | Merges V4 config, provider snapshot, family settings and entitlement to build the menu |
| `packages/ui/src/ModelConfigSelect.tsx`                                                    | Pure display, selection, lock hints and the "管理模型" (Manage models) entry                                 |
| `packages/ui/src/lib/modelSelectionGroups.ts`                                              | provider/model grouping, sorting and runtime id mapping                            |
| `packages/ui/src/chat-input-toolbar/modelSelection.ts`                                     | Live value normalization, family/Plan visibility, unavailable-model fallback pure functions         |
| `packages/ui/src/v4/composer/useDraftConfigControl.ts`                                     | Draft hydration, optimistic echo, workspace default and first-send config                  |
| `packages/ui/src/v4/SessionPane.tsx`                                                       | V4 config command, provider registry auto-recovery and send barrier                |
| `packages/ui/src/hooks/useModelProviders.ts`                                               | App provider snapshot hydration and shared updates                                   |
| `packages/ui/src/lib/modelProviderRuntimeSync.ts`                                          | One-way sync of the app registry to opened workspaces                             |
| `packages/services/src/model-provider/modelProviderService.ts`                             | Provider registry, family domain, Team Plan runtime projection               |
| `packages/services/src/coding-plan-subscription/bigmodelCodingPlanSubscriptionProvider.ts` | Team Plan product, project and key warm-up                                        |

## Data sources of the model menu

### Provider catalog

`useModelProviders` first reads `getAllCached()`, then reads `getAll()` in the background; after the settings page saves, the shared snapshot updates immediately,
and changes to key runtime fields are then synced to all opened workspaces. The Spark Agent menu uses only the app provider registry
to build provider/model groups, and does not mix the native available list returned by the CLI back into the full catalog.

Before a Provider enters the menu it must at least satisfy:

- enabled；
- Has models;
- Has a usable credential or is allowed by the dedicated auth rules of Coding/Start Plan;
- The endpoint format is usable by the Spark Agent runtime;
- Provider family, the current connection selection and entitlement have not filtered it out.

While the catalog is still hydrating entitlement/provider, temporarily invisible historical models are not immediately judged unavailable. Once hydration completes and the model truly does not exist,
an existing session can pick the first visible fallback through `modelAutoPosition.ts` and write the selection back to the CLI.

### Session current values

An existing session's provider/model/thought reads only `snapshot.config`. The workspace `configOptions` provide the catalog and draft
default, and no longer override an already bound session through `taskConfigOptionsByTaskId`, task meta or last-selected.

The draft current value is merged by `useDraftConfigControl`:

1. The global last selection under the current workspace identity;
2. workspace model catalog；
3. This draft's explicit user selection (highest priority);
4. The renderer draft mode preference and the app follow-up setting.

## Family and connection mode

`providerFamilyDomain` is the first-level boundary of the current login/runtime family, allowing only `zai | bigmodel`. Within a family:

- `modelProviderFamilyModes[family]` selects the OAuth/Plan or API Key category;
- `modelProviderFamilySelectedKeys[family]` selects the specific Start, Individual, Team project or API Key item.

The input box shows only models for the current connection mode, and does not switch connection mode inside the menu. The connection mode is changed on the Model Provider settings page,
and the family header in the input box shows only a short badge. Custom providers still use the provider second-level menu; mobile remote control hides the "管理模型" (Manage models) entry.

After selecting a model:

- Existing session: `SessionPane` sends `switchModelConfig`, and revision/CAS with the send barrier guarantee ordering;
- Draft: first update `draftConfigRef` and the workspace catalog optimistic value, then send the same V4 command if there is a warmed-up session;
- When the CLI returns `provider.notInRegistry`, sync the registry by `workspaceIdentity` / `remoteSessionId`, resolve
  `runtimeModel` and retry only once;
- Success or noop must finally be confirmed by the snapshot config, and the dropdown's local value cannot replace the runtime fact.
- When the family connection mode falls back automatically due to an entitlement refresh, `SessionPane` must switch the old
  runtime provider in the current snapshot to the new connection mode via `switchModelConfig` CAS; it must not only update the settings page selected key
  or the provider registry, otherwise the connection mode and the input box model diverge.

For the detailed model chain see `docs/chat/model-resolution-chain-audit.md`.

## Coding Plan and Start Plan

- Z.ai Coding Plan can be kept while authenticated or the snapshot is not yet hydrated; BigModel Coding Plan must have a valid
  entitlement, and a Team selected key uses the dedicated team-context judgment.
- When a paid Coding Plan has a valid entitlement, the same-family Start Plan is hidden; only an explicit `no_plan` allows the Start
  Plan fallback. In-flight queries, network failures and invalid tokens must not be disguised as `no_plan`.
- Start Plan models are limited by an allowlist, so that decommissioned models in the cache do not keep appearing.
- Context usage reads only the plan identity the current model belongs to; it must not reuse another account/family's usage from the sidebar.

## Current Team Plan semantics

Team Plan is open only in the BigModel family. One account can have multiple organizations/projects; the connection key must contain both
`organizationId + projectId`. The visible name prefers the real `organizationName`; when missing, it does not disguise an ID, project name or the generic
"Team Plan" as the organization name.

Each purchased team project warms up its project-level API key independently:

```text
GET /api/biz/v1/organization/{organizationId}/projects/{projectId}/api_keys
  -> 复用 name=zcode-team-api-key 且 keyType=2
  -> 不存在则 POST 创建
  -> 仅当前选中的团队项目按需 copy secret
  -> runtime 使用 apiKey.secretKey
```

- Requests must carry the `bigmodel-organization` and `bigmodel-project` headers.
- Cannot reuse the personal preset's `zcode-api-key`, nor a same-name key with `keyType != 2`.
- When warming up all team projects only ensure the key exists and do not bulk-copy secrets; a single-project failure does not block other projects.
- `apiKeyStatus=available | unavailable` is the product state. unavailable items are kept on the settings page with the reason explained, but the input box and
  auto connection selection must not treat them as sendable connections.
- runtime/quota consume only the organization/project that the current `modelProviderFamilySelectedKeys.bigmodel` points to; mixing other team
  keys into the current Agent registry is forbidden.

## Multi-endpoint and identity boundary

The provider registry authority is in the app/desktop Local Host, and is pushed one-way to the Local/Remote Host carrying the target workspace scope
and its workspaceKey CLI. Remote workspace sync,
V4 model recovery and runtime resolution must carry `workspaceIdentity` and `remoteSessionId`; the cache key cannot use only
`workspacePath`. Mobile `/remote` attaches to the existing host/session and does not create another provider registry or Agent runtime.
