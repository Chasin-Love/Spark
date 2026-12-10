# Populated task list visual fidelity fix record

## Background

- Date: 2026-07-23
- Design state name: `Automations - Task list all`
- Scope: the populated `All` state of the desktop Automations main view

Before the fix, one Idle-time task and one Scheduled task were created in the isolated Electron mock environment,
and compared item by item against the target Figma node in a 1440×960 CSS viewport. Runtime evidence showed the two task kinds used
two separate grids, Keep-awake sat after the tasks, and the header's unselected tab and create button styles also differed from the design.

## Root cause

1. `OffPeakTaskList` and the Scheduled task list each own their two-column grid. Even when the parent shows both kinds
   of tasks, they each start on a new row and can never form the same row as in the design.
2. The Scheduled task area unconditionally renders the `Task created` heading, so the mixed `All` state gains a section level
   that does not exist in the design.
3. Keep-awake was placed after the task list; the list state never expressed the "control bar first, tasks after" reading order.
4. The populated action row reused the default primary button and ghost tab instead of the Figma-matching outline action
   and surface pill appearances.

## Fix

- When `All` contains both Idle-time and Scheduled tasks, the parent builds one unified two-column grid:
  - two columns on desktop, one column below the mobile breakpoint;
  - fixed 132px row height;
  - 16px gaps both horizontally and vertically;
  - Idle-time cards first, Scheduled cards right after.
- The mixed state uses `display: contents` to remove the two sublists' extra layout boxes while keeping the card components, menus, keyboard interaction,
  and each one's data semantics.
- The mixed state hides the `Task created` heading; single-kind lists keep their original heading and list structure.
- The populated state moves Keep-awake before the task grid and tightens the action-row-to-banner spacing to 16px;
  the empty state keeps the existing "big empty card → Keep-awake" order.
- In the populated action row:
  - unselected tabs keep the surface pill;
  - `Create via chat` uses the outline appearance;
  - `Idle-time task` keeps the primary button.

## Boundaries

- Phone `/remote` does not host Automations; this change never touched remote routing or realtime semantics.
- The display conditions of Scheduled-only, Idle-only, empty state, and remote workspaces are unchanged.
- This round only fixes the audit's high and medium severity issues; lower-severity items like the content column's horizontal offset, sidebar information architecture, and the Keep-awake brand color
  are out of scope.

## Verification

- `packages/ui/test/automationsPopulatedListFidelity.test.ts`
  - populated Keep-awake sits before the task grid with the correct spacing contract;
  - mixed `All` shares one grid;
  - the mixed state hides the extra heading;
  - the tab pill and outline action styles.
- Isolated Electron mock E2E (1440×960 CSS viewport):
  - Idle-time and Scheduled card tops are both `273px`, widths both `393px`, column gap `16px`;
  - Keep-awake sits at `213-257px`, fully before the task grid;
  - the unified grid computes columns as `393px 393px`, and `Task created` is not rendered.
- Repo mechanical gates:
  - `pnpm typecheck`
  - `pnpm lint`
