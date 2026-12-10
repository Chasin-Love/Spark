# Todo 75: Merge the model settings page UI polish and adapt it to the current architecture

> Verification ownership update (2026-09-09): this doc's remaining under-tested/failed/manual-promotion items are uniformly handed to [Todo102](todo-102-verification-debt-closeout.md), closing the standalone verification schedule in this doc; historical evidence stays, and the handoff does not mean tests passed.

> Later Desktop graphical E2E test debt is uniformly closed out by Todo 78; this Todo no longer schedules it separately.

> 2026-09-07 ruling correction: the “不再有高级设置分组” (no more advanced settings group) statement below only recorded the merge result at the time and has been superseded by a later user ruling. Two titled containers should be added: “推理设置” (reasoning settings, level + Mapping) and “高级设置” (advanced settings, MFJS), not collapsed; the missed fix is executed by Todo 88 / R13.

> Status: done (code and local verification complete; desktop graphical E2E pending a Mac environment)
>
> Date: 2026-09-04
>
> Source: `fix/model-settings-ui-polish`

## Goal

Merge the designer branch's model settings page UI improvements into the current m2, and do the necessary cleanup on the current Provider refactor code. Only display, layout, interaction and their tests change, never Provider, Registry, Overlay, model selection persistence or request runtime semantics.

## Changes kept

- The model edit dialog's field layout and the arrangement of model ID and the enable toggle;
- Icon-based options for input modalities and model capabilities;
- The Reasoning level editor's size and new entry;
- Model list padding, the divider while dragging and the add model button;
- The settings page header action buttons and the Provider save feedback styling;
- The model settings UI unit tests and E2E coverage added on the designer branch.

## Cleanup after the merge

- The current product has no “高级设置” (advanced settings) layer, so the related collapse, grouping and doc wording are removed;
- Reasoning levels use the normal UI font per the designer's plan;
- E2E keeps structure and behavior verification, reducing binding to specific CSS classes, pixel spacing and internal implementation;
- Confirm the model ID input and enable toggle both work in narrow windows, adding no extra responsive semantics;
- Keep Audio/PDF and other underlying compatibility data, never silently deleted because the UI narrows.

## Execution and acceptance

1. Merge `origin/fix/model-settings-ui-polish`, recording the merge result.
2. Do the cleanup above on the current m2 code, checking the Provider abstraction and save chain are unchanged.
3. Run the model settings unit tests, E2E, `pnpm typecheck` and `pnpm lint`.
4. Fully review the change scope, confirming no obvious regression across desktop/Web, Chinese/English, dark/light themes.
5. After verification passes, commit and push the current m2 branch.

## Implementation result

- Merged `origin/fix/model-settings-ui-polish`, keeping the designer branch's UI changes and test coverage.
- Removed the nonexistent “高级设置” (advanced settings) product layer; Reasoning, Mapping and MFJS Tool Schema now show directly as normal model config.
- Implementation, E2E and the design doc are in sync; Provider, Registry, Overlay, model selection persistence and request runtime semantics are untouched.
- Passed 7 model settings UI test files, 74 tests, `pnpm typecheck`, `pnpm lint` and the pre-push affected tests; desktop graphical E2E was not run in this environment and needs a follow-up run on Mac per the existing process.
- Merge commits: `700b5ba77c`, `d10f45c65f`; pushed to `provider-refactor-m2`.
