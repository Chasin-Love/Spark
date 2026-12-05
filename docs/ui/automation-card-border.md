# Automation Card Border Spec

## Goal

The automation main view's content Cards must use the same semantic border level as the home page Cards, avoiding unrecognizable card boundaries in Zai Dark from too-light `border-surface` or inset shadow.

## Visual Contract

- The home idle template card, automation real task card, idle task card, scheduled and idle template cards, no-task empty state and no-workspace notice uniformly use `border-card-border`.
- Card background, corner radius, spacing and interaction states keep their existing contract; this round only settles border semantics.
- Inputs, menus, dialogs and table dividers keep their own semantic borders, not replaced along with Cards.
- Desktop and Web share the same styles; neither Zai Light nor Zai Dark may use hardcoded colors.
- The "create task" button at the top-right of the new scheduled task and new idle task detail pages uniformly uses the shared `Button`'s
  `variant="default" size="lg"`, with no extra `className`; the automation home entry keeps its own style.
- The "create scheduled task" text and dropdown segment also reuse the shared `Button`'s default variant; the business layer keeps only the segmented layout,
  structured like Changes Summary's Open segmented button: a `DropdownMenu` wraps the whole rounded container, with the main button and dropdown Trigger
  as sibling controls, with no outer border or extra divider, and the menu opens from the combined button's right edge at `align="end"`.
- The create entries at the automation home's top-right and empty state unify to the 28px-high `default` size; refresh uses
  `outline/icon`, and the segmented dropdown uses `icon-md`, making refresh and create equal height while keeping primary/secondary hierarchy.

## Regression Boundaries

- Never restore `border-surface` as the automation content Card border.
- Never use `shadow-[inset_0_0_0_1px_var(--color-surface)]` to simulate the idle task card border.
- `AutomationHistoryEmptyState` uses `rounded-xl border border-dashed border-card-border`, keeping the "no run records yet" empty state consistent across scheduled and idle detail pages.
