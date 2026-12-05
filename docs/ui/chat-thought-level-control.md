# Chat Thought Level Control

## Goal

The thought level control in the chat input toolbar needs to directly show the current thinking level copy, so users know the current level without opening an extra overlay.

## Current implementation

- `packages/ui/src/chat-input-toolbar/ThoughtLevelCycleControl.tsx`
  - The control uses select menu interaction by default; clicking expands the thought level list supported by the current model.
  - The old click-to-cycle interaction is kept as the `interactionMode="cycle"` parameter, easy to restore where faster switching is needed.
  - The trigger shows the brain icon, the current level copy and a vertical level bar; the copy comes from the localized display name of the current `thought_level` option.
  - Switching the current level copy uses a light vertical scroll animation; with system reduced motion on, it swaps statically.
  - Desktop widths show the current level copy; narrow screens use the toolbar's `labelVisibilityClassName` to collapse the text, keeping phone Web from squeezing the input box.
  - The vertical level progress bar shows only in the composer's `sm` to `xl` range: ultra-narrow widths below `sm` hide the bar, keeping only the brain icon; at `xl` the bar hides once the current level copy appears.
  - The V4 composer hides the dropdown arrow at narrow widths below `xl` but keeps the brain icon and the level bar rules above; shrinking further below `sm`, the trigger collapses to a square icon button. The arrow returns at `xl`.
  - The tooltip switches by whether the current level copy shows on the button: when the copy is visible it shows the feature name, `Thought Level` in English and “思考级别” in Chinese; when the copy collapses because the input box narrows, the tooltip title becomes the current level copy.
  - By default clicking expands the select menu; with `cycle` mode restored, clicking only cycles the level and never pops a tooltip.
  - `Ctrl+T` always keeps quick-switch semantics, jumping straight to the next thought level in the current display order without opening the select menu.
  - `aria-label` keeps using the current level copy so screen readers read the current value directly.

## Level copy and order (Todo153)

The model config provides the optional levels and their order. The control only projects for display, never re-sorting by value or name; the dropdown menu, click cycling and `Ctrl+T` all use the same config order, wrapping from the last item to the first. The config declares minimal before low and ultra after max, low to high; on is toggle semantics, not pinned between high and extra high.

| Raw value                                                          | Chinese | English  |
| ------------------------------------------------------------------ | ---- | ---------- |
| disabled / false / no / none / nothink / no-think / no_think / off | 关闭 (Off) | Off |
| enable / enabled / on / true                                       | 开启 (On) | On |
| minimal                                                            | 极低 (Minimal) | Minimal |
| low                                                                | 低 (Low) | Low |
| medium                                                             | 中 (Medium) | Medium |
| high                                                               | 高 (High) | High |
| xhigh / extra-high / extra_high                                    | 极高 (Extra high) | Extra high |
| max                                                                | 最高 (Max) | Max |
| ultra                                                              | 极致 (Ultra) | Ultra |

Copy matching trims and lowercases the value; selection and submission keep the raw value, and same-named options are not merged. extra-high/extra_high are reserved aliases, with no other spellings added.

light, shallow, balanced, default, normal, standard, deep, maximum, very-high, very_high lose their fixed grouping and, like other unknown values, show the name the source provides, still selectable. Strength or off-ness is never guessed from the name, and no levels are added or configs rewritten automatically.

The level bar treats only off-type values as zero strength; non-off items increment by their position in the config's non-off sequence. Even when an off item is not first, later items are not discounted into wrongly showing zero progress. Unselected/invalid values keep zero progress and the placeholder; a single-level valid selection is read-only.

Acceptance covers Chinese/English copy, unknown name fallback, raw value submission, custom order, menu/keyboard/touch/cycle consistency, the level bar, and empty/invalid/single-level boundaries. Desktop and phone sizes and dark/light themes use the shared control; automatic tasks and Subagents reuse the same rules.

## Compatibility boundaries

- Todo153 adjusts the UI display and removes frontend name sorting, keeping the source order; it does not change currentValue writes, the workspace default thought level, request parameter mapping or the task realtime chain.
- Desktop and Web share the same React component; phone is only affected by responsive text visibility, with remote replayable semantics unchanged.
- `Ctrl+T` does not rely on the trigger click, so the default select interaction cannot override the shortcut quick switch.
