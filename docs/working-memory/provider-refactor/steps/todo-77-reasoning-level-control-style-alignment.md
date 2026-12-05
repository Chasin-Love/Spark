# Todo 77: Reasoning level control style alignment

> Verification ownership update (2026-09-09): this doc's remaining under-tested / failed / manually-promoted items are all handed to [Todo102](todo-102-verification-debt-closeout.md), closing the standalone verification schedule in this doc; historical evidence is kept, and the handoff does not mean the tests pass.

> Later Desktop graphical E2E under-testing is uniformly closed out by Todo 78; this Todo no longer schedules it separately.

> 2026-09-07 ruling correction: the "no new external Reasoning container" below does not reflect the latest product requirement. Two titled containers, "推理设置" and "高级设置", were already confirmed as additions, and the missed fix is executed by Todo 88 / R13; this Todo's control size and centering requirements remain in effect.

> Status: completed (UI unit tests, type checks and lint passed; desktop graphical E2E pending a rerun in the Mac environment)
>
> Date: 2026-09-04
>
> Relationship: a small-scope visual wrap-up of Todo 75's model settings page UI polish.

## Problem

The model capability options use the shared `Button`'s `outline + lg` style; the reasoning levels are built from a custom `div` and a native `button`. Today the two differ in height, corner radius, background and text alignment rules:

```text
Model capability options: h-8 / rounded-lg / shared Outline / centered layout
Reasoning levels:         h-7 / rounded-md / bg-surface / native button default layout
```

This is not caused by an outer container. The reasoning level control itself never reused the shared button's size and alignment rules, so inside the same model edit dialog it looks smaller, colored differently, and its non-editing text lacks explicit horizontal and vertical centering.

## Goals

- Reasoning levels and model capability options use the same height, corner radius, default border and background level;
- Non-editing level text is explicitly centered horizontally and vertically;
- No height jumps when switching between editing, static and add-button states;
- Keep the reasoning levels' drag, click-to-edit, delete, keyboard operation, ordering and Personal Override border semantics;
- Never turn reasoning levels into checkboxes, never change Reasoning values, Mapping, save or runtime behavior.

## Implementation boundaries

1. Prefer reusing the shared `Button`'s size and color rules; avoid copying a second button system into the Reasoning Editor.
2. A reasoning level may still show a hover delete button inside the same shell; if the full `Button` cannot be used directly, extract or reuse only the necessary `buttonVariants` without changing DOM interaction responsibilities.
3. Static text buttons use `inline-flex items-center justify-center`; the edit input keeps the same height and stretches with the content within the existing min/max widths.
4. The add button matches the level shell's height; Focus, Hover, drag and disabled states keep using the design system's semantic colors.
5. No new external Reasoning container; no changes to Mapping, MFJS or the Footer layout.

## Verification

- First add or update `ProviderModelReasoningLevelEditor` unit tests covering static centering, unified sizing, editing-state sizing and delete button interaction.
- Update the model settings UI E2E, verifying only visible structure, actual size consistency and edit/drag behavior, never binding to unnecessary internal class names.
- Verify Chinese / English, dark / light and the narrow-window layout.
- Run the related UI unit tests, `pnpm typecheck`, `pnpm lint`; the desktop graphical E2E is made up in the Mac environment.
