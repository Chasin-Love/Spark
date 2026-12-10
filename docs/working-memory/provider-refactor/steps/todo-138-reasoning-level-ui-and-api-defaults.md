# Todo138: empty model drafts and Model-layer reasoning level fallback

> Status: done. 2026-09-12; implemented per the final ruling and passed the verification below.

> Merge note: the source branch was numbered Todo134, now unified as Todo138. The source implementation's builtin revision was 23; after merging another revision 23 change that disabled Turbo it rose to 24, and the old version records in the body are kept as historical evidence.

## Background and final ruling

A new model showed disabled before its ID was filled in, coming from UI hardcoding in ProviderCardSections.createEmptyModel. The user required blank drafts to prefill no level, with actual models offering a two-level disabled/enabled fallback.

After discussion, the first draft ("leave Model generic levels empty, add two levels at the API layer") was withdrawn: the existing Model + API rules apply afterward and would override the Model layer's dedicated levels. The final version changes no layering, ordering, or overlay algorithm, introduces no field special cases, and declares no dedicated levels redundantly across layers.

## State after the change

### New model UI

With the model ID unfilled, the reasoning level is empty and disabled is not prefilled. Levels can be added; after an ID is entered, the existing resolution, draft projection, and personal override mechanisms apply. Clearing the ID sends no resolution request; with no user override it returns to the empty level. Explicitly edited levels are kept. Existing models, manual settings, and other initial capabilities are not reset.

### Model-layer generic fallback

```ts
reasoningLevel: {
  values: ["disabled", "enabled"],
  map: "{}",
}
```

Known models keep declaring their levels through later dedicated rules, with no requirement to add disabled/enabled per model. Without API info, the Model-layer two levels still apply, but that does not mean the config is complete or requests can be sent; completeness validation is not relaxed.

### Three API generic mappings

The API generic rules add no values, only changing the map's enabled branch:

- Anthropic Messages: disabled keeps thinking.type=disabled; enabled uses thinking.type=adaptive, output_config.effort=high.
- OpenAI Chat Completions: disabled keeps the off fields and effort=none; enabled uses thinking.type=enabled, enable_thinking=true, with reasoning_effort and reasoning.effort both high.
- OpenAI Responses: disabled keeps reasoning.effort=none; enabled maps reasoning.effort=high.

Other levels follow the original mapping, and model/API/site dedicated maps and personal overrides are kept. Only the generic expressions are adjusted; enabled is never sent verbatim as an API effort.

## Ownership and boundaries

```text
空 ID 草稿（UI，空档位，不解析）
  -> 输入 ID
  -> 现有 Host 解析：Model 通用两档 -> 专用模型档位 -> 原有后层覆盖
  -> 现有 UI 投影（保留显式编辑）
  -> 现有请求适配器执行 API map
```

The UI only owns unsubmitted drafts; rules and effective model config remain the Provider resolution chain's job. No protocols, state sources, timers, or sync chains are added, and the desktop continuous / phone replayable boundary is unchanged. Both ends reuse the same editing components.

When the user actively picks a model or initializes fresh, completeNewModelSelection takes the last item of the levels array, so a fallback model lands on enabled; restoring/re-resolving an existing selection does not use this completion strategy; this round accepts the natural result of two levels without changing the level-picking strategy or overwriting the user's saved selection. The builtin revision goes 22 to 23, with no schemaVersion change, file format, or migration added.

## Implementation and acceptance

- [x] Updated the empty model initial value, adding regressions for first open, resolution after ID input, clearing, and manual edit retention.
- [x] Verified the real builtin rules' generic two levels, dedicated levels, and personal map overrides; the resolver was not modified.
- [x] Executed the three API generic CELs, and captured real SDK final request bodies to verify disabled/enabled (mapping to high); other strengths are regressed by CEL and existing dedicated request cases.
- [x] Browser covered desktop/phone widths, light/dark themes, and Chinese/English, with run results recorded; not passed off as full Electron/remote-control verification.
- [x] Updated related specs/indexes, and committed after running the related unit tests, typecheck, lint, and architecture checks.

## Code locations

- UI：packages/ui/src/settings/model-provider-section/ProviderCardSections.tsx。
- Resolution/projection: useModelConfigResolution.ts, useProviderModelDraft.ts, ProviderModelDraftState.ts (regression only, no lifecycle change).
- Builtin: the first Model rule and the three generic Model + API maps in config/provider/forge-builtin.json.
- Rule order: packages/provider/src/config/schema.ts, model-config.ts (kept as-is).

## Verification record

- Red first, then green: the UI initial levels, real builtin resolution, SDK undeclared-enabled validation, and both browser sizes all reproduced the old behavior first.
- Related UI/builtin config unit tests: 153 passed; draft rules: 7 passed; real SDK serialized requests: 64 passed (including 6 disabled/enabled items across the three formats), using isolated fetch with no paid model requests.
- Typecheck and desktop E2E typecheck passed; lint 42 pre-existing warnings, 0 errors; architecture check 0 violations.
- Dedicated map historical baselines and the GPT-5.4, GLM-5.3 multi-levels are kept. Grok-4.3 has no dedicated level declaration, so it inherits the two levels like unknown models; its builtin default-off state is unchanged. Personal persistence is not rewritten.
- The two new browser cases passed; they verify first open has no levels/no requests, two levels after resolution, clearing the ID returns to the empty list, and manual edits are not overwritten by later responses. The test once wrongly waited on the suggested input's value, and per the run record now waits on the placeholder, with no production sync logic change.
- The browser tests use shared components and isolated services; no full Electron, phone remote control, or real vendor network calls were run.

Shared settings-page browser batch of 22: 21 passed directly; the phone provider batch was interrupted by a Vite HMR triggered by this round's comment cleanup; after pinning the file, both provider batch reruns passed. The test fault involved no product fix. The two new items also passed independently.
