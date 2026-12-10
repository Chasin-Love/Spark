# Web Remote Control Mobile Task Timeline

> **Status: deprecated (confirmed at the 2026-10 staging merge).** After the virtual-project refactor, mobile home shares `ProjectSidebar` with desktop
> (see `docs/superpowers/specs/2026-09-09-virtual-project-design.md` §6.0.3 and deviation record D64),
> and the mobile-only task home, desktop→mobile task snapshot and related code described here are all deleted. The text below is historical background only, not an implementation basis.

The plain list on the mobile remote-control task home supports two organizations, switched through the "最近 | 工作区" ("Recent / Workspaces") segmented control on the right of the "全部任务" ("All Tasks") row (the preference is stored locally):

- Recent (default): tasks flattened across workspaces, grouped by the desktop timeline (today / yesterday / this week / earlier etc.); date groups are top-level sections, no longer nested under "最近" (Recent).
- Workspaces: keeps workspace grouping, expand/collapse, and the reconnect entry for disconnected remote workspaces.

The two views only affect the plain list; above it only the "已置顶" ("Pinned") section remains, and pinned tasks do not repeat in the plain list; running and pending states stay inside the task row, no longer get their own sections, and no state filter is offered (rules in [mobile task home](../web-remote-control/mobile-task-home-design.md#首页)).

Timeline task rows must keep the workspace identity, so same-named tasks in different workspaces are not confused; rows in the workspace view omit the workspace name. Tasks of a disconnected remote workspace also cannot be opened directly from the timeline, with interaction rules consistent with the workspace grouping mode.

The sort order (updated time / created time) lives in the page header "更多" ("More") menu. Sort logic is centralized in `packages/ui/src/lib/webRemoteControlMobileTaskHome.ts`, defaulting to `updatedAt` descending; switching to created time sorts by `createdAt` descending, still using the other time field and `taskId` as a stable fallback sort.

During the current stay, existing tasks keep a stable order and date buckets while state and time copy adopt the new snapshot; new tasks insert at the head of their group, and new groups append at the end. A successful refresh, returning home, or switching organization or sorting re-sorts. The workspace title aggregates the running/pending counts of its non-pinned tasks; details and exceptions are in the task home spec.
