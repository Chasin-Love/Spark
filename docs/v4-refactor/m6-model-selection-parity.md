# M6 Model-Selection Parity - composer "model picker" logic completion plan

> **Status: implemented; this doc is kept as the M6 migration trail.** Current entries are
> `packages/ui/src/v4/composer/V4ComposerToolbar.tsx`, `useDraftConfigControl.ts`, and
> V4 `commands/handlers/model-config.ts`; the old `ChatInputToolbar` paths below only represent the reconciliation baseline.

Boundary principle continued from `m5-composer-parity.md`: **old shell, new core** - display components reuse the old `ModelConfigSelect` / `ChatInputToolbar`
pure components; state orchestration and write paths are all v4 (read projection `snapshot.config`, write v4 commands, no bridges, new never calls old).

Reference baseline: z-code-2 (live old version) `packages/ui/src/chat-input-toolbar/*`, `packages/ui/src/lib/*`,
`packages/ui/src/ChatInputToolbar.tsx`、`apps/spark-cli/packages/*`。
Current carriers: `packages/ui/src/v4/composer/V4ComposerToolbar.tsx`, `SessionPane.tsx`,
`apps/spark-cli/packages/bootstrap/src/zcode-protocol-v4/commands/handlers/model-config.ts`。

> When M5 restored the composer, "old shell, new core" was right, but it only aligned "what the selector looks like + values read from projections";
> **the selection logic around the selector (persistence / fallback / entitlement gating / connection method / cross-provider credential resolution)
> was entirely missed in migration**. This doc reconciles systematically and gives an execution plan. The items already registered in `m5-composer-parity.md §六`,
> usage breakdown / cache-hit / usage panel, merge into Phase 4c and are not scheduled again.

## User rulings (2026-07-07)

1. **Scope = full alignment**, including Phase 1 (CLI provider credential resolution) + Phase 4b (connection-method switching).
   Without this layer, the coding-plan list "clicks but never switches" and picking any other provider's model are both decorative.
2. **"Remember last selection" = restore the old global semantics**: Spark-Agent models remembered globally across workspaces,
   custom provider per-workspace; including legacy key migration.
3. **Implementation isolation**: in the separate worktree `z-code-m6-model` (branch `m6-model-selection`,
   based on feature/v4-vertical-slice 52fb19e61) change+commit+test; the main directory has another concurrent session, cherry-pick/merge later.

## 1. Gap list (capability × old implementation × v4 status)

### A. Remember last selection (persistence) - real gap
| Capability | Old source | v4 status |
|---|---|---|
| last-model persistence (global key `zcode-last-agent-model`, Spark-Agent `__global__`, custom per-workspace) | `lib/zcodeModelPreference.ts:15,50,230,289` | ✗ only workspace-default (per-workspace) `useDraftConfigControl.ts:221` |
| legacy key migration (workspace-scoped / path-only → global) | `zcodeModelPreference.ts:246-286` | ✗ |
| thought-level persistence + GLM-5.2 default-max | `zcodeModelPreference.ts:16,327,505-553,571` | ✗ |
| Startup seeding + re-validate against catalog | `chat-input-toolbar/modelSelection.ts:609-660` | Partial: draft falls back to workspace-default `V4ComposerToolbar.tsx:146-150`, no global seed/re-validation |

### B. Fallback / auto-positioning - real gap
| Capability | Old source | v4 status |
|---|---|---|
| Current model not in selectable group → fall back to first available / clear | `modelSelection.ts:678` + state machine `ChatInputToolbar.tsx:1937-2085` + `setTaskVisibleModelListFallback:1923` | ✗ no self-heal on invalidation, shows raw id |
| Auto-select provider's first model after login | `modelSelection.ts:755` (`resolveLoginProviderFirstModel`) + `:733` | ✗ |
| `<synthetic>` placeholder | `modelSelection.ts:350-414` | ✗ synthetic shown raw |
| Deferred positioning during entitlement hydration | `modelSelection.ts:690-697,785` | ✗ |
| Empty config degradation | — | Present: `SessionPane.tsx:792-801` + `modelMenuVisible` `V4ComposerToolbar.tsx:338` |

### C. Coding-plan list correctness - partial gap
| Capability | Old source | v4 status |
|---|---|---|
| Group building + coding-plan grouping/badge | `lib/modelSelectionGroups.ts:810,76,537` | ✅ `buildModelSelectGroups` `V4ComposerToolbar.tsx:215-227` |
| **Entitlement visibility gating** (unauthorized not shown, start↔coding mutually exclusive) | `modelSelection.ts:830-884` applied in `ChatInputToolbar.tsx:1123-1170` | ✗ only passes `shouldIncludeModelProviderInSelection`; `entitlements` only feeds start balance `V4ComposerToolbar.tsx:129-184` |
| **Connection-method Select** (Start/Individual/Team/API Key) | `ModelConfigSelect.tsx:365` + `onConnectionValueChange`; options `modelSelectionGroups.ts:371-498` | ✗ `onConnectionValueChange` not passed `V4ComposerToolbar.tsx:375-391` |
| coding-plan usage panel | `chat-input-toolbar/CodingPlanContextUsage.tsx` + `ChatInputToolbar` ~150 lines | ✗ (`m5-composer-parity §六` phase 2) |
| context-usage breakdown + cache-hit | `chat-input-toolbar/contextUsage.tsx` | ✗ `SessionUsageState` missing fields (`m5-composer-parity §六` phase 1) |

### D. CLI write-path provider / credential resolution (C's foundation) - real gap
| Capability | Old source | v4 status |
|---|---|---|
| Model switch resolving provider client + credentials + connection method for runtime | `chat-input-toolbar/modelChangeActions.ts:462,647,982` + `useToolbarRecoveryModelChange.ts` | ✗ `handlers/model-config.ts:36-37` ("credentials not done... only same-provider direct switch"); only `app.setModel` `:64` |

### E. Polish
- `showManageModelsAction={false}` (`V4ComposerToolbar.tsx:379`); `isItemLocked={()=>false}` (`:331`); debug logs `[v4-toolbar]/[v4-draft-config]/[v4-pane]`; compression guard keeps its death date (re-discuss if needed).

## 2. Phased execution plan

Dependencies: **4b depends on 1**; 2 (CLI side) benefits from 1; 3/4a/4c mostly independent.
Recommended order: **4a + 4c → 1 → 4b → 2 → 3 → 5**.

- **Phase 1 (D)**: CLI `switchModelConfig` gains provider/credential/connection resolution (authoritative, no client-side re-resolution); `command.ts` payload additive `connection?`; missing credentials → structured failed ACK; `applyRequestedSessionConfig` synced. L2 + e2e.
- **Phase 2 (B)**: CLI resume validation with invalidation self-heal + client `useV4ModelAutoPosition` hook (port `modelSelection.ts` pure functions: synthetic/login-first-model/hydration delay/invalidation dispatching switchModelConfig). L1 + e2e.
- **Phase 3 (A)**: port `zcodeModelPreference`'s global layer (key scoping/migration/thought/GLM-5.2 default-max); `useDraftConfigControl` as draft seed; workspace-default keeps the per-workspace layer. L1 + e2e (after workspace switch still the last global selection).
- **Phase 4 (C)**: 4a entitlement gating (lightest, data at hand); 4b connection-method Select (depends on 1); 4c usage panel + breakdown/cache-hit (aligning `m5-composer-parity §六`). Each with L1/e2e.
- **Phase 5 (E)**: manage-models, running lock, log cleanup; compression guard left for a ruling.

## 3. Acceptance criteria
- Each Phase carries L1/L2 + e2e; first complete `docs/conversation-session-case-catalog.md` and `docs/testing/conversation-session-e2e-coverage-matrix.md`, then write cases.
- Discipline: no bridges in `zcode-protocol-v4/`; new code does not call the old protocol; protocol additive + sync `10-protocol-spec.md`; removable old paths get a death date and are deleted.
- Before running e2e: `node scripts/build-desktop-agent-cli.mjs` to rebuild the CLI bundle; `unset ELECTRON_RUN_AS_NODE`.

### Model trigger identity consistency (2026-07-13)

- Model selection identity is `provider + model id`; switching cannot be judged by model name alone.
- Menu items and the collapsed trigger must share the single fact source `modelSelectGroups + normalizedValue`: the trigger exactly matches a menu item by full encoded value and shows that item's `name`. Taking the display name a second time from the provider config's `model.name` is forbidden, because historical config may leave old aliases inconsistent with the actual model id.
- The collapsed trigger always shows only the menu item's model name; provider is used only for menu grouping, exact selection, and command identity, and must not appear in trigger copy; even when same-named models span multiple providers, "model name · provider" must not be shown. Phone Web remote control keeps reusing the existing compact truncation rules.
- When the current encoded value is not in the selectable group, keep using Phase 2's synthetic / invalid-model placeholder logic; internal values are not exposed directly to users.

State chain:

```text
用户点击 provider A / glm-5.2
          |
          v
onValueChange(encoded(provider A, glm-5.2))
          |
          v
CLI switchModelConfig -> snapshot.config(provider A, glm-5.2)
          |
          v
rawModelValue = encoded(provider A, glm-5.2)
          |
          v
modelSelectGroups 精确命中同一菜单项
          |
          `--> 触发器始终只显示：glm-5.2
```

### Cross-model thought compatibility and command observability (2026-07-14)

- `switchModelConfig`'s `thought`, in the model-menu switching scenario, is the source model's current value; it does not mean the user also picked the same-named thinking tier for the target model. Cross-model/cross-provider, it must not be forced onto the target model; the target model's tier is chosen by runtime per global preference and its own capabilities, and `ModelSelected` must publish runtime's final actual value.
- Only when provider/model is unchanged does `thought` represent an explicit thinking-tier switch; unsupported values keep returning failure and cannot be silently disguised as success.
- `createSession.config` may carry thought left by the previous model. After applying the target model, override only when the target's `listThoughtLevels()` explicitly supports it; otherwise keep the target model's default tier, so a warm-up session cannot be left in a half-done "runtime switched, projection still old model" state by `Unsupported reasoning effort`.
- ACK, event projection, and runtime must agree in direction: once model identity switches successfully, publish `ModelSelected` with the actual thought; after the model has changed, the whole command must not fail because an attached thought is incompatible.

State chain:

```text
源 snapshot: GLM-5-Turbo / enabled
              |
              | 用户只选择 DeepSeek-V4-Flash
              v
switchModelConfig(provider=deepseek, model=deepseek-v4-flash, thought=enabled)
              |
              v
runtime.setModel(deepseek/deepseek-v4-flash)
              |
              +--> enabled 被视为源模型附带值，不强制写入目标模型
              |
              v
runtime 实际 thought（目标模型兼容值，例如 max）
              |
              v
ModelSelected(deepseek/deepseek-v4-flash, max) -> accepted ACK -> snapshot/UI

同模型只切 thought：
snapshot model identity 不变 -> setThoughtLevel(用户显式值) -> 成功发布 / 不支持则失败且模型不变
```

## 4. Execution progress
- [x] **Phase 4a - entitlement gating** (`5c14a3927`): `filterModelProvidersByEntitlement` pure function + V4ComposerToolbar group-building integration + 7 unit tests.
- [x] **Phase 3 - global last-model persistence**: `seedDraftOptionsFromGlobalPreference` (draft catalog seed, re-validated against catalog) + `useDraftConfigControl` writing global/first-emit consistency seeds + `SessionPane` mid-session switches also writing global + 4 unit tests.
- [~] **Phase 2 - fallback/auto-positioning (slice1+2 done)**: slice1 trigger display (`<synthetic>`/unavailable-model fallback placeholder "Select model" (「选择模型」), `resolveModelSelectTriggerDisplay`); slice2 session-state invalid-model self-heal switching to first available (`resolveV4ModelAutoFallback` pure function, 8 unit tests + toolbar effect, entitlement hydration exclusion + guard debounce). **slice3 login-then-auto-select-first-model deferred** (v4 lacks a login event signal; `resolveLoginProviderFirstModel` is ready, to be wired when the login surface is v4-ified).
- [ ] Phase 4c - usage breakdown/cache-hit + usage panel
- [~] **Phase 1 - CLI provider/credential resolution (core done, `c9c67b061`)**: 1c hybrid, CLI overlay host capability (setModelCatalogOverlay→setModel, no bridge) enables cross-provider switching; 4 new L2 + no-bridge gate green. **Wrap-up items**: 1a app-side re-push/resend edge fallback + e2e (see `m6-p1-runtime-model-resolution.md §7`).
- [ ] Phase 4b - connection-method switching (depends on P1)
- [~] **Phase 5 - polish**: manage-models and running lock done; model trigger identity/display same-source fix done; other polish to wrap up.

### Leftovers / to track
- Phase 3 covered: draft selection / mid-session switch → write global; new draft → seed replay (cross-workspace). **e2e pending** (after switching workspace the Spark-Agent model is still the last global selection); first complete case catalog + coverage matrix.
- Phase 4a's team-plan exemption depends on `useSettings`' `modelProviderFamilySelectedKeys` (live config surface); connection-method switching itself belongs to Phase 4b.
