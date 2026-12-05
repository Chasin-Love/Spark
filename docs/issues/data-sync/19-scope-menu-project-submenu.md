# 19: Scope menu projects tucked into each device's submenu

Status: done

**Parent:** [Data sync: pushing local config to remote devices](../../remote/data-sync.md)

**Revises:** the menu structure of [15: Scope menu grouped by device](15-scope-menu-by-device.md)

**Problem:** Ticket 15 laid out each device's "用户" and all its projects flat in one list, with the local group first. Once the local projects grow (40+ in practice), a remote device's "用户" sits dozens of rows down, and switching devices means a long scroll. Project names show only the last path segment, so same-name projects and long names truncated to the same string are indistinguishable.

**What to build:** The first level lists only "用户" and one "项目" entry per device; projects move into that device's submenu.

```text
[Local · 用户 ▾]
 ┌──────────────────────┐
 │ Local                 │
 │  ● 用户           ✓  │
 │  ▸ 项目        42 › │──┐  submenu (independent overlay, rounded-lg)
 │ ──────────────────── │  │ ┌──────────────────────────┐
 │ linux-amd64-dev       │  └▶│ 🔍 Search projects        │ ← shown only when there are more than 8 projects
 │  ○ 用户               │    │ ○ z-code       workspace │ ← same-name projects show the parent directory on the right
 │  ▸ 项目         5 › │    │ ○ z-code       worktrees │
 └──────────────────────┘    │ ○ ai-switcher            │
                             └──────────────────────────┘
When a project is selected, that device's "项目" row shows "项目名 ✓" and the trigger shows "设备 · 项目名" (device · project name).
```

- The first level's length depends only on the device count. Switching to a device's "用户": open the menu, click once.
- Picking a project: open the menu → hover or click that device's "项目" → click the project.
- The page-level menu and the in-form menu use the same structure; the in-form menu still lists only its own device.
- The prototype (one-off, not committed) compared two approaches: splitting into "设备" and "范围" dropdowns (one more control, two operations to pick a cross-device project), and this approach. The user chose this approach (2026-10-19).

## Acceptance criteria

- [x] The first level has one header per device, with "用户" (sometimes) and a "项目" entry (when the device has projects) below; projects are no longer laid out flat. Offline devices are still not listed.
- [x] The "项目" entry shows the project count on its right; when the selection is one of that device's projects, it shows the project name and a check instead.
- [x] The submenu lists all of the device's projects, scrollable; with more than 8 projects a search box shows at the top, filtering by project name and path (case-insensitive), with an empty state when nothing matches.
- [x] Same-name projects within one device show the parent directory name on the right; every project shows its full path on hover.
- [x] Ticket 15's rules for the trigger, default selection, fail-closed, offline and fallback are unchanged.
- [x] Desktop, Web and phone use the same structure, never swapping components by breakpoint (`DESIGN.md` "Responsive Behavior"); the submenu position is handled by the dropdown component's collision avoidance. Remote devices on Web and phone have no "用户", showing only the "项目" entry.
- [x] The submenu is an independent overlay: shell `rounded-lg`, options `rounded-md` (`DESIGN.md` "Menus and selection overlays").
- [x] Chinese and English copy complete; readable in light and dark themes.
- [x] Tests added before code changes.

## Verification

- Unit tests (`packages/ui/test/pluginScopeMenuDevices.test.ts`): first-level structure, project count and selected-item display, submenu project list, search threshold and filtering, empty state, same-name projects' parent directory, in-form menu.
- E2E: all cases that pick a project by Scope now open that device's "项目" submenu first (shared helper); DSYNC-15-01's menu structure assertions are revised per this ticket.

## Comments

- 2026-10-19 implementation: in a narrow window the submenu cannot fit `w-64` on either side, so its minimum width changed to not exceed the available width (following `ModelConfigSelect`'s approach). At 480px (the desktop minimum width) the submenu sits on the right at about 140px wide; below the desktop minimum (only possible on Web) the submenu gets very narrow, and project names are recognized via the full path on hover.
