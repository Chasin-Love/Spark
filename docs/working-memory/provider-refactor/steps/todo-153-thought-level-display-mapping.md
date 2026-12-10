# Todo153: Thought-Level Display Mapping and Config-Order Alignment

> Status: implemented, with local unit tests, browser interaction and visual verification done; not pushed. The full native / phone remote-control chain was not re-run.
> Date: 2026-09-16.
> 2026-09-16 user-authorized implementation: modify the shared UI control and the Chinese/English copy; model config and request parameters stay unchanged.

## Goal and Scope

Unify the Chinese/English copy of thought levels, distinguish minimal from low, fill in ultra, and remove frontend forced classification that lacks a clear contract. Menus and cycle switching respect the order declared in the model config, no longer guessing strength by name.

Related: [thought-level control spec](../../../ui/chat-thought-level-control.md), [Todo66 option display format](./todo-66-option-map-variable-naming-and-display-formatting.md), [Todo138 generic reasoning fallback](./todo-138-reasoning-level-ui-and-api-defaults.md). This item covers the old display mapping and frontend ordering convention; it does not reopen Model Config, default selection or request-mapping decisions.

## Confirmed Display Mapping

| Raw value                                                                   | Chinese | English  |
| --------------------------------------------------------------------------- | ---- | ---------- |
| `disabled`、`false`、`no`、`none`、`nothink`、`no-think`、`no_think`、`off` | 关闭 | Off        |
| `enable`、`enabled`、`on`、`true`                                           | 开启 | On         |
| `minimal`                                                                   | 极低 | Minimal    |
| `low`                                                                       | 低   | Low        |
| `medium`                                                                    | 中   | Medium     |
| `high`                                                                      | 高   | High       |
| `xhigh`、`extra-high`、`extra_high`                                         | 极高 | Extra high |
| `max`                                                                       | 最高 | Max        |
| `ultra`                                                                     | 极致 | Ultra      |

- 「不思考 / No thinking」 is uniformly merged into 「关闭 / Off」; only the copy is unified - the raw option values are not merged, deleted or rewritten.
- minimal is shown independently as 「极低 / Minimal」, no longer sharing a name with low.
- `extra-high` and `extra_high` already existed and are kept after the final decision; this item adds no other spelling aliases.
- When matching copy, keep the existing trim-and-lowercase behavior; selection, saving and submission still use the raw value.
- ultra only gains display support; it does not automatically add this level to models, and does not assume every interface accepts raw `ultra`.

## Removing Fixed Classification and Unknown-Value Fallback

The fixed copy mapping and name-inferred ordering for the following values in the frontend are removed:

`light`、`shallow`、`balanced`、`default`、`normal`、`standard`、`deep`、`maximum`、`very-high`、`very_high`。

These values may still exist as legal custom levels; display the source-provided `entry.name`, keeping the existing generic fallback path. Unknown values are handled the same way: options are not filtered, and they are not replaced with the closest known level. In particular, default is no longer interpreted as medium.

## Order and Interaction Boundaries

- The level array in the model config is the source of order; the frontend keeps the received option order, builds no separate name-rank table, and does not guess levels from `entry.name`.
- Configs should be declared from low to high: 关闭 (Off), 极低 (Minimal), 低 (Low), 中 (Medium), 高 (High), 极高 (Extra high), 最高 (Max), 极致 (Ultra); i.e. minimal before low, ultra after max. This convention is not a frontend re-sorting algorithm, and this item does not batch-rewrite existing configs.
- 「开启」 (On) is switch semantics; a two-level model shows 「关闭 → 开启」 (Off to On) per its config, no longer fixed between 「高」 (High) and 「极高」 (Extra high).
- The dropdown menu, button cycling and `Ctrl+T` use the same source order, wrapping to the first item at the end; the current selection is not changed because a display name changed.
- The ladder bar expresses relative position by the actual option order; off-type entries count as zero strength. The existing rules are kept: placeholder and zero progress for unselected/invalid values, read-only for a single valid level, illegal values not submittable.
- Desktop and phone share the display contract; Chinese/English, light/dark themes, keyboard and touch all need verification; other pages reusing the component take effect in sync.

## Research Basis and Compatibility Boundary

On 2026-09-16 the CLI beyond the built-in configs, protocol projection, historical migrations, tests and external docs were checked. "Not present in built-in configs" cannot imply "nobody uses it externally".

- `extra-high` and `extra_high` are xhigh alias spellings already present in external tools and user configs, so these two are kept; default is for restoring the default and cannot be fixed to mean medium.
- Display names like Balanced and Deep are common in external tools, usually with actual values medium and high; this only proves the vocabulary exists and cannot establish a value-equivalence contract common to all sources.
- This project's `packages/shared/src/model-config.ts` accepts any non-empty, non-duplicate string levels (i.e. user-defined names); the config value domain must not be narrowed by shrinking the display table.
- ultra in external tools may also carry runtime orchestration semantics. Here 「极致 / Ultra」 is a display decision; no external runtime policy is imported into Spark, and the request-layer `reasoningLevel.map` is unchanged.
- For the other unmapped words, this round found no basis sufficient to support a global forced classification; it is not claimed these words were never used.

Kept: saved selections, raw values, validity checks, Provider/model identity, the default selection policy and request-parameter mapping. No schema, migration, builtin revision, runtime state or cross-device sync mechanism is added.

## Implementation Entries and Acceptance

Main entries: `packages/ui/src/chat-input-toolbar/thoughtLevelOptions.ts`, `ThoughtLevelCycleControl.tsx`, the Chinese/English locales; check the V4 composer and other pages reusing the control. For config projection see `packages/ui/src/lib/modelThoughtOption.ts`, `forgeSessionProjection.ts`.

- [x] First update the existing thought-level control spec, checking the shared-control callers in session, scheduled/idle tasks, Subagent and Repo Wiki; add TL-01/02 acceptance entries.
- [x] First add expectation tests, then change the implementation: verify the final mapping item by item in Chinese and English; when minimal and low appear together their copy differs; ultra shows correctly; all off aliases unify to Off/关闭.
- [x] Verify extra-high/extra_high are kept; the ten unmapped values and other unknown values show the source name, remain selectable and submit the raw value.
- [x] Verify with an explicit custom order that menus and cycle switching no longer re-sort; cover minimal/low, max/ultra, off/on and wrap-around.
- [x] Cover existing boundaries like the ladder bar, empty/invalid values, single-level read-only and same-value confirmation; copy unification does not change the current selection or dedupe options.
- [x] Real shared-control and Subagent-field browser interaction covers desktop/touch-phone sizes, Chinese/English and light/dark themes; targeted unit tests for callers like automation tasks pass. The full native and phone remote-control chains were not re-run; browser candidates stay pending, no auto-promotion.
- [x] typecheck, lint, architecture check and affected tests pass, with diff review done; verification scope and environment limits are below.

## Delivered This Round

- 2026-09-16: only this Todo and the implementation index were added; the product implementation and the acceptance above had not been executed yet.
- 2026-09-16 follow-up implementation: deleted the frontend name-rank/sorting functions; unified the off copy, added minimal/ultra, kept both extra-high aliases; unknown values fall back to the source name. Off detection only reads the raw value, and the ladder bar computes progress by the non-off item's position in the source array, avoiding wrong progress when an off item sits in the middle. Unknown strings also cover constructor/**proto**, avoiding false hits on the mapping table's prototype properties.

## Verification Record

- Before the change, 45 targeted tests failed and a real browser run reproduced `minimal` showing Low instead of Minimal; after the change, the three level/control/same-value-confirmation files passed 102 items and six caller test files passed 90 items, 192 in total.
- `node --test packages/ui/test/browser/manual-review/pending/thought-level-display.test.mjs`: eight groups passed (390/1200 x Chinese/English x Zai Light/Dark), covering the real menu, touch, keyboard selection, the production shortcut hook, click cycling and the Subagent field. Screenshots and logs are in the temporary artifact directory `todo153-thought-level-display`, keeping the menu and post-selection frames.
- The current Linux uses the existing isolated library and Chinese fonts, provided through `LD_LIBRARY_PATH` and `FONTCONFIG_FILE`, without modifying the product runtime environment. The first round's Chinese-fixture misuse of the locale prop and keyboard-earlier-than-Radix-focus verification issues were fixed; screenshots were retaken after the entry animation finished, and the Chinese fonts plus the four size/theme representative images were visually inspected.
- `pnpm typecheck`, `pnpm lint`, `pnpm architecture:check --changed` pass; lint has 47 pre-existing warnings, 0 errors. Format, link and diff checks pass.
- Full Electron, phone remote-control reconnect or real provider requests were not run; this change did not touch those chains. Browser evidence does not masquerade as that verification or as formal desktop E2E admission.
