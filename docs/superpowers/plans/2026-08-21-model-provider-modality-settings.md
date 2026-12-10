# 3.9.0 Model modality settings implementation plan

> This plan takes `docs/superpowers/specs/2026-08-21-model-provider-modality-settings-design.md` as the product boundary. Interaction semantics are confirmed, so implementation can proceed test-first.

## Change classification

- `presentation`: remove the advanced collapse and lay out all fields flat; add input type selection and a fixed Text output display, with Audio/PDF not shown for now.
- `draft-default`: new-model defaults context=1M, maxOutput=128K, input/output=Text; existing models echo back their input facts and keep the unknown source.
- `validation`: ID required, numeric fields are positive integers, input Text is required and cannot be unchecked, output is fixed Text.
- `commit-effect`: modalities and explicit source are written atomically into the provider model config.
- `persistence`: OpenCode config's `modalities` + `forge` source marker round-trip.
- `recovery`: no new recovery state; only verify provider registry hot update and remote explicit sync.

## Impact grading

| Level          | Relationship                                     | Reason                                              | Main evidence                                     |
| -------------- | ------------------------------------------------ | ---------------------------------------------------- | --------------------------------------------------- |
| must-inspect   | `ProviderModelMetadataDialog` / draft helpers    | direct new interactions, defaults and commit fields | `packages/ui/src/settings/model-provider-section/*` |
| must-inspect   | shared model provider type/schema                | modalities exist but lack explicit-source semantics | `packages/shared/src/model-provider-types.ts`       |
| must-inspect   | provider storage                                 | every model writes modalities; source cannot be derived from the array | `modelProviderServiceStorage.ts`                    |
| must-inspect   | provider -> Spark protocol projection            | the boundary between custom legacy unknown and explicit false lives here | `packages/shared/src/forge-protocol/index.ts`       |
| must-inspect   | active session registry refresh                  | must take effect after save without switching models | bootstrap provider registry tests                   |
| conditional    | desktop-attached remote sync                     | the remote runtime depends on the local provider snapshot | `remoteWorkspaceProviderSync.ts` and architecture docs |
| should-inspect | chat/automation/Subagent/Repo Wiki model options | shared registry, but the commit sink must stay isolated | feature graph model surfaces                        |
| invariant-only | mobile replayable / task snapshot / queue        | must not carry or restore modality settings         | web remote architecture constraints                 |

## Implementation slices

### 1. Update the spec and test catalog first

- Done: updated `2026-06-04-model-provider-model-editor-design.md`, adding the flat fields, defaults and modality rules to the current model editor spec.
- Update the feature graph's provider settings / model capabilities relationships and new code seed.
- Add stable case IDs in the desktop local provider P0 case catalog; note the remote integration coverage and the invariant reason for no mobile E2E.

### 2. Shared schema and persistence: write failing tests first

Tests cover first:

- `ModelProviderModelConfig` can express explicit source, but old objects don't require the field.
- `createModelProviderModelConfig` preserves/normalizes input/output and source.
- OpenCode config writes `modalities`, source writes to `model.forge`.
- read/write round-trip doesn't lose source; old configs missing source keep `undefined`.
- changing only context/max token doesn't upgrade legacy text-only to explicit false.

Implementation files:

- `packages/shared/src/model-provider-types.ts`
- `packages/services/src/model-provider/modelProviderServiceStorage.ts`
- corresponding shared/services tests

### 3. UI draft and selectors: write failing tests first

Tests cover first:

- add draft defaults, edit draft echo, fixed ordering and dedup.
- context=1M, maxOutput=128K defaults, input Text lock and fixed output Text rules.
- `modalitiesTouched=true` after modality change; editing other fields doesn't touch the source.
- cancel doesn't commit; save commits the complete model draft at once.
- all fields laid flat, the three Text/Image/Video input type options directly visible and wrappable, scrollable small-screen dialog, keyboard operable, complete zh/en copy.

Implementation suggestions:

- Extend `ProviderModelMetadata.ts`'s draft and commit resolver.
- Create local shared component `ProviderModelInputModalityOptions.tsx`, reusing existing design tokens with flat checkbox/pill, and lock Text; no Popover.
- Remove Collapsible from `ProviderModelMetadataDialog.tsx`, laying max output, input modalities and fixed Text output all flat.
- Update the add/edit draft wiring in `ProviderCardSections.tsx` and `ProviderFormControls.tsx`.
- Update `en-US.ts`, `zh-CN.ts`.

### 4. Capability projection loop: write failing tests first

Test matrix:

| Source                | input          | Expected protocol capability                |
| --------------------- | -------------- | ------------------------------------------- |
| legacy custom, not explicit | `[text]`   | image/pdf both omitted, stays unknown         |
| custom, explicit      | `[text]`       | `supportsImages=false`, `supportsPdf=false`   |
| custom, explicit      | `[text,image]` | `supportsImages=true`, `supportsPdf=false`    |
| custom, explicit      | `[text,pdf]`   | `supportsImages=false`, `supportsPdf=true`    |
| catalog-backed        | existing facts | keep the current authoritative projection     |

Focus the implementation on `shouldProjectProtocolMediaCapabilities`'s source judgment; don't treat `modified` as a capability source and don't extend the audio/video protocol.

Add active-session tests: when a provider registry revision update hits the current model, `modelInputMediaCapabilities` hot-updates; after switching to text-only, later provider-visible request media are textualized while real session history stays unchanged.

### 5. Remote and multi-end boundary verification

- local desktop: after save, the local runtime uses the new revision.
- SSH/WSL/Docker desktop-attached: the local authoritative snapshot is delivered by `workspaceKey` and `remoteSessionId`; the remote doesn't read/write its own provider config as authoritative.
- Web/mobile: the settings UI stays responsive if reachable; task continuous/replayable, snapshot, queue, owner/lease have no field or behavior changes.
- Windows/macOS/Linux: no platform APIs introduced; only verify common Popover/Dialog interactions.

### 6. E2E and final quality gate

Desktop E2E reuses the real model provider settings path, covering at least:

1. Add a custom model, verify the 1M/128K/Text defaults, select Image/Video, and confirm the config round-trips after save.
2. Edit the same model to uncheck Image; after save the revision changes and provider requests no longer contain image blocks.
3. Closing the dialog doesn't save.
4. Echo stays consistent after restarting the app.

After implementation, run in order:

```text
focused unit tests
        |
        v
provider settings desktop E2E
        |
        v
remote provider sync integration/E2E
        |
        v
pnpm typecheck
        |
        v
pnpm lint
```

## Candidate Cases and pruning

| ID          | Scenario                                                    | Status   | Handling                                            |
| ----------- | ----------------------------------------------------------- | -------- | ----------------------------------------------------- |
| MOD-SET-001 | new model defaults 1M context, 128K max output, Text input/output | accepted | UI + draft unit                                     |
| MOD-SET-002 | edit explicit image/video and save; old hidden audio/pdf values not lost | accepted | UI + storage + protocol                             |
| MOD-SET-003 | legacy custom changes only context                          | accepted | must stay unknown                                   |
| MOD-SET-004 | current session receives negative capability hot update     | accepted | bootstrap/runtime integration                       |
| MOD-SET-005 | desktop-attached remote sync                                | accepted | remote integration                                  |
| MOD-SET-006 | audio/video input entering requests immediately             | pruned   | Video saves facts only, Audio not shown yet; protocol/runtime unsupported |
| MOD-SET-007 | non-Text output options and rendering                       | pruned   | output fixed Text                                   |
| MOD-SET-008 | mobile replayable restoring modality settings               | pruned   | app-global registry fact, not part of task snapshot |
| MOD-SET-009 | pure non-text Agent models                                  | pruned   | input/output Text always present                    |

## Risks and rollback

- The biggest risk is narrowing legacy unknown to false by mistake; it must be locked with absence-of-source tests.
- Second risk: a user editing a built-in model blocks remote authoritative updates; the read-only boundary and `modified` merge rules must hold.
- Third risk: the UI implying audio/video is already usable for Agents; it must be solved with scoped copy or narrowed options.
- When rolling back the UI, stop writing explicit source; saved source fields must stay backward-compatible and ignorable by old versions, and user modalities must not be deleted.

## Definition of implementation complete

- Product boundary confirmed and written into the spec.
- Unit, integration, desktop E2E and remote sync evidence complete.
- `pnpm typecheck` and `pnpm lint` pass.
- Feature graph and test case catalog updated.
- Commits follow Conventional Commits, without `--no-verify`.
