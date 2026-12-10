# Sidebar Task View Switcher

## Current Behavior (2026-10-20)

The sidebar filters are 「按项目」 (By project) / 「按分组」 (By group) / 「最近更新」 (Recently updated) / 「按未读」 (By unread), each keeping its icon; the old two-level switch is not restored.
「按未读」 (By unread) uses Bell, and its set shares a source with the system badge; for ordering, pagination and read behavior see [Task Unread State](task-unread-state.md).
Groups and projects are independent of each other; for the specific contract see [Grouped View](task-grouped-view.md).
When the client has a valid new `view` it is kept; otherwise the old `organizeBy` is migrated: `grouped` → `grouped`,
`chronological` → `timeline`, `project` → `projects`. With no valid historical preference the default is by project.
Later explicit switches follow the new preference; switching does not change tasks, project order or execution directories.
With a desktop mouse, a single click on a task row opens the conversation immediately and a double click opens the rename dialog; neither behavior changes task identity, ordering or persisted preferences. In the 「按未读」 (By unread) view the first click clears unread and removes the row, so double-click rename is not enabled there and the context menu is kept.

## Historical Two-Level Switch (No Longer Used)

The view entry in the sidebar task area had two levels:

1. First-level slider: `Group` / `Project`
2. Filter menu in `Project` mode: `By project` / `Timeline`, and `Created` / `Updated`

The goal was to turn the users' most common "view tasks by project" and "custom groups" into an explicit switch, avoiding squeezing `Project`, `Group`, `Timeline` and sorting all into one dropdown menu. Non-project conversations add no first-level tab and instead become an independent second-level section in `Project + By project`.

## State Mapping

The existing task view data state continues to be reused, with no new server or protocol fields:

- `Group` -> `taskOrganizeBy = "grouped"`
- `Project` + `By project` -> `taskOrganizeBy = "project"`
- `Project` + `Timeline` -> `taskOrganizeBy = "chronological"`
- `Created` -> `taskSortBy = "created"`
- `Updated` -> `taskSortBy = "updated"`

The `Group` view does not respond to `Created` / `Updated` sorting. After switching back to `Project`, the last project sub-view and sorting preference continue to be used.

The sorting of `Project + By project` and `Project + Timeline` is two-layer semantics, not applied directly to the whole table
`taskSortBy`：

1. `prewarming/running` tasks, and tasks whose `hasBackgroundWork` is true (holding a dynamic workflow run / background bash /
   detached subagent), always sit at the very top of the current ordinary task list (2026-09-09 addendum: background work is merged into the running layer);
2. Inside the running layer, order by `createdAt` descending, and use only the stable `taskId` to break ties on equal creation time;
3. Only the non-running layer applies the `Created` / `Updated` preference.

So a concurrently running original task and fork child do not swap places as `lastActivityAt` alternately updates with streaming events; the fork
child is created later and stays above the original task while running. The same holds for two conversations each running one background workflow run:
run progress events keep advancing `lastActivityAt`, but both rows stay fixed by `createdAt` within the running layer and no longer swap.

A conversation holding a workflow run gets an extra line under the title in all three views (Project / Group / Timeline): "Workflow icon +
mini track light + current phase name" (2026-09-14 addendum: workflow run row), with data from the sidecar `workflowActivity`; this line only draws,
does not take part in sorting, and does not change the priority of the leading 16px slot. Row height changes 32 → 52 accordingly (at most two lines).
The spinner icon still only recognizes `prewarming/running`, and background work does not light the spinner. Pinned remains an independent structural area, and Grouped still obeys the user's
persisted explicit `sort_order`; neither is scattered across areas by the running layer.

The `Projects` / `Tasks` second-level sections use the independent renderer-local preference `zcode-sidebar-purpose-section-preferences`, persisting `projectsExpanded`, `conversationsExpanded` and `sectionOrder` respectively; on first use, old-version preference, bad data or unavailable storage, all are expanded by default and arranged as `Projects -> Tasks`.

## Interaction Layout

The task toolbar directly shows a compact two-segment slider, without an extra `Tasks` title:

```text
[ Group | Project ] [expand]   [new group] [archive] [filter]
Pinned
  • task
```

- The task toolbar outer layer uses `pl-2.5 pr-3`, and the slider uses a light pill style: the tabs shell actual height is fixed at `h-7`, the tab body height is `h-6`, horizontal padding uses `pl-1.5 pr-2`, icon and text use `gap-1`, and the width follows the `Group` / `Project` icon and text content without stretching horizontally across the toolbar; the tabs shell uses `bg-surface`, and the active background uses a borderless `bg-background` independent pill indicator that slides with the position and width of the current item, without large areas of brand color.
- The `Group` tab sits on the left and the `Project` tab on the right; initialization still keeps the `Project` view, so the existing default task entry does not change.
- In `Group` / `Project` / `Timeline` / `Archived` modes the pinned area is fixed to render below the slider and action buttons and above the ordinary task list; the list container adds no extra top/bottom margin, avoiding too large a gap from the slider.
- The `Group` body keeps receiving only non-pinned, non-archived tasks; pinned tasks move to the global pinned area on the same page and appear only once. After pinning via the shared task menu at the top right, the current task must still be findable on the `Group` page, and the whole page must not vanish because the grouped body filters out pinned membership.
- A pinned task's original group membership and user ordering stay unchanged; after unpinning it returns to its original group or top-level position. The pinned area stays hidden when it has no data and is not loading, with no empty title rendered.
- The `Expand all` / `Collapse all` buttons are fixed right next to the slider, as close neighbor actions of the current view switch; secondary actions such as `New group`, archive and filter stay on the right of the toolbar.
- When switching views, `Expand all` / `Collapse all` optimistically keep position, icon and disabled state per the previous frame's display model; they are removed only after the new view reports back as empty, avoiding the action area first losing a button or briefly greying out and then restoring, which makes the whole row flicker.
- `New group` keeps its original icon-only button in the `Group` view; the text is exposed via tooltip and `aria-label`, avoiding an action area on the right that is too wide.
- When `Group` is selected, the right side keeps the common actions `Expand/Collapse all`, `New group` and archive; the project sub-view and sort filter menu are hidden, and the task toolbar no longer shows a search button.
- When `Project` is selected, the filter menu shows:

```text
View
✓ By project
  Timeline
---
Sort by
✓ Updated
  Created
```

The task area of `Project + By project` is fixed as:

```text
Pinned
Projects          [drag]     [chevron] [+]
  workspace rows
Tasks             [drag]     [chevron] [new task]
  conversation rows
```

- `Pinned` shows only when it has data or is loading; conversation/project pinned tasks each appear only once.
- The `Projects` and `Tasks` titles always show and each expands/collapses independently; clicking the title or the remaining title row outside the right-side action and drag handle toggles the section; expanded shows a down arrow, collapsed shows a right arrow.
- The dedicated drag handle supports mouse, touch and keyboard. Users can swap the positions of the two sections; an empty or collapsed section can still be moved, the expanded state and content follow the section, and `sectionOrder` is persisted immediately after the swap.
- The arrows and right-side actions are hidden in the pointer default state and shown on section hover, keyboard `focus-within`, menu open or when the device does not support hover; the action is a sibling of the trigger, clicking only runs the action and does not change the section expanded state.
- The `+` menu on the right of `Projects` reuses `Open folder` and `Remote connection`; `MessageCirclePlus` on the right of `Tasks` creates a draft fixed in the conversation backing workspace.
- Tasks in `Tasks` use the same single-line row as ordinary workspace tasks: the internal backing workspace directory name (for example `default`) is not shown, and no grey dot is shown for the ordinary idle state; real state indicators such as unread, error and running are kept.
- Collapsing a section only hides content and does not clear the workspace row expanded state, task cache or DnD order. When there is no real project, no conversation backing tab, or workspace tabs are temporarily empty during restore, both titles and their own empty states are still rendered.
- Task queries use all workspace targets; only workspace rows, DnD, expand/collapse and project empty-state filtering are restricted to `workspacePurpose=project`.
- `Group` keeps showing non-project tasks: ungrouped at the top level by default, and can enter ordinary groups; a `default` workspace group must not be auto-generated for the backing path.
- The `Group` top pinned area and grouped body use the same workspace scope but each keeps independent membership: the former shows only pinned, the latter excludes pinned, and duplicate rows are forbidden.

- `Expand all` / `Collapse all` keep working by the current view semantics: in Group mode they control groups; in Project mode they control both the `Projects` section and all project task groups, without affecting `Tasks`; in Timeline they are not shown since there is nothing to bulk expand.
- At narrow widths the toolbar may wrap: the slider takes the available width first, and action buttons wrapping to the next line must still stay visible, so long translated text does not squeeze the icon buttons.

## Web Remote Control Constraints

The Web remote-control sidebar still uses only the `Project` first-level mode and does not show the `Group` slider item. The reason is that the remote task list comes from `listWorkspaces()` / the replayable task index, and there are currently no remote-restore semantics for user-defined groups.

Mobile remote control keeps the vertical scrolling and height-drag logic of the top navigation area; this change does not modify `clientMode`, `deliveryKind`, task stream, snapshot or the replayable recovery boundary.

The section order is a renderer-local preference: the current window updates immediately, other open windows need not sync in real time, and after remount the same persisted value is read. For the full boundary and cases see `docs/ui/sidebar-purpose-section-order.md`.

## Compatibility

- Continue reusing `readSidebarTaskPreferences()` / `persistSidebarTaskPreferences()`.
- Continue to be compatible with desktop, Web, macOS, Windows, Linux, and Zai Light / Zai Dark.
- Copy goes through the existing i18n keys; any new copy must add both `en-US` and `zh-CN`.

## Phone Remote Control Task List Gestures (2026-10-14)

The phone `/remote` reuses the project sidebar component, and interaction capability is decided by the entry's `isWebRemoteControl`, not inferred from window width as a desktop capability.

- Project titles register no sort dragging (including keyboard sorting) and allow vertical touch scrolling; a tap still expands or collapses. The same applies to projects in the pinned area.
- All conversation views (projects, pinned, groups, timeline) do not respond to hover, and do not switch the action area or hide meta info because of touch-generated focus. One tap opens the conversation. Double-click rename is not enabled on touch; long press opens the task menu.
- The phone keeps the existing persistent actions and keyboard open capability; the desktop continues to support project sorting, conversation hover and focus actions.
- No change to task identity, sort persistence, shared Host or the replayable chain.

```text
Phone entry → shared sidebar display config → project sorting disabled / conversation fixed display → tap → existing open chain
Desktop entry → default interaction config → project sorting / conversation hover + focus → tap → existing open chain
```

### Project Action Column Alignment

The right-side action buttons of the Projects title bar and the project rows all use `icon-sm`, `gap-1` and 4px right padding; the expand-all/collapse-all and file-list button centers are aligned, and the new-project and new-conversation button centers are aligned. Light/dark themes and desktop/phone use the same geometry.
