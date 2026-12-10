# Project drag insertion indicator

## Behavior

- When dragging a sidebar project over another sortable project, show a 2px blue line at the target edge with an 8px hollow circle at its left end; it uses the `icon-blue` theme token and stretches with the sidebar width.
- Sorting up shows it before the target project, sorting down shows it after; the position follows the existing reorder move animation, an expanded project uses the whole project node boundary, and it must not land inside a task row.
- Only valid project reorders within the same pinned section (cross-Host allowed) get the hint; the original position, unsortable projects and native task drags show nothing. Pointer and keyboard share the hint, and release or Escape cancel clears it immediately.
- The indicator takes no layout space, does not intercept the pointer and is hidden from assistive technology; project collapse, menus, file entries and the original reorder animation are kept.

## Ownership and boundaries

Display is derived directly from the existing `useSortable` active / over / index, with no new React state, timers or persisted fields. The current controller-side sidebar preference is the sole owner of display order; commit reuses preferences.reorder, saved as (hostId, projectId), local and offline remotes can be interleaved, and no remote position is written.

```text
pointer / keyboard → dnd-kit active + over → blue line at target edge
                                  → release → preferences.reorder → controller → readTree
                                  → Escape → clear transient state
```

Desktop and phone share ProjectNode; the shared-host, workspaceIdentity, desktop continuous and mobile replayable boundaries are unchanged, with no protocol or migration involved. Acceptance uses both themes and the narrow layout, without treating a 390px desktop simulation as real phone remote-control verification.

## Acceptance

Extend the VP31 pending E2E: no indicator before dragging; downward pointer drag and upward keyboard drag each show the single correct target and direction; check line width, theme color, hollow circle and layout boundaries; cleared after cancel and after commit, with order kept after refresh. Screenshots cover dark/light themes and the 390px layout.

## Verification record (2026-09-15)

- Electron `desktop-e2e-20260915035627450-p99736-fbdae0bb806b2ae3`: 6/6 passed; the 1200px / 390px Zai Light and Zai Dark insertion-line screenshots were checked. On narrow screens it waits for the existing auto-collapse policy to finish, then re-expands via the sidebar button.
- The real dev app confirmed via CDP that the insertion line shows while dragging and Escape clears it; no project order change was committed.
- `pnpm typecheck`, `pnpm lint`, desktop `typecheck:e2e`, fixture check and the HEAD incremental architecture check passed. lint keeps 48 pre-existing warnings; the full-branch architecture check already had the `resolveConversationWorkspaceTarget.ts` unmanaged-new-file when work started, unrelated to this change.
- Cases stay pending; real phone shared-host, SSH/WSL and Windows/Linux GUI were not run. This change only touches UI display, not host communication or persistence.

## Drag rendering budget (2026-09-15)

User Trace-20260915T121805: at startup 41 projects rendered for 4 consecutive rounds, including 656 ControlHintTooltip renders; the longest main-thread task was 1410ms, layout about 6ms, the rest mostly React and DEV debug logging. The cause: useSortable context updates flowed straight into the full project content.

- The ProjectNode sort shell exclusively owns the useSortable subscription, node ref, transform and insertion line; title/action menu/task content become an independent memo boundary that does not subscribe to the drag context. Only the stable activator ref, listeners and attributes pass to the title; an activation change refreshes at most the active project's content, while target and bystander project content stays reused.
- Normal shallow prop comparison is kept: project, task, availability, collapse and callback changes must update promptly; no function-ignoring comparator, no second copy of project data, and no hiding the jank by delaying or disabling debug logging.
- Sort data only changes with hostId/pinned. The same-pinned-section rule is kept, allowing cross-Host, keyboard ARIA, native task drag-in and whole-block moves of expanded projects.

```text
Pointer/Keyboard → DndContext → ProjectNode shell (transform / insertion line)
project projection / action callbacks ──────────→ memo project content (title / menu / tasks)
release → preferences.reorder → controller sidebar preference; Escape → clear transient state
```

Acceptance: unit tests simulate activating, moving, retargeting and canceling across 41 nodes, with bystander nodes not re-rendering tooltip/task content and the active item's ARIA and latest callbacks working; VP31 adds at least 41 items of real pointer dragging, blue line, cancel and frame-gap/longtask sampling in an isolated HOME. In the release build, the maximum sampled frame gap while dragging is under 100ms; performance numbers vary by environment, so raw metrics are kept and compared against a same-condition dev app recording. The existing keyboard reorder persistence, both themes, 390px and menu regressions keep running. The shared UI applies to desktop/Web; phone replayable, Host/CLI, protocol and migration are unchanged.

### Performance fix verification

- Same dev app, 41 items, same pointer activate→drop above→Escape gesture, sampled with PerformanceObserver + rAF (not directly compared with the user's original CPU-profiler Trace): before the fix, max frame gap 366.6ms, longest longtask 387ms, ControlHintTooltip 1152 times; after the fix, two runs gave 67.6/34.1ms, 77/59ms, and 8 times each. Project order was identical before and after, the blue line appeared and cancel cleared it.
- Final release-build Electron run `desktop-e2e-20260915044016567-p17170-a27487f8d3a22534`: 7/7 passed; the performance fixture actually had 42 items (including the init project), max frame gap 17.6ms, no longtask, raw metrics in that run's `project-drag-performance.json`. The 1200px dark and 390px light insertion-line screenshots were checked.
- The new unit tests went red first: a single activation triggered 164 tooltips; after the fix, activation/cancellation trigger at most 4 each and move/retarget 0, while project titles and the latest action callbacks still update. The 4 related test files pass 16/16.
- Synced the old Server unit test's title ARIA assertion: it keeps the previous main-directory availability fix's `aria-disabled={!canOpen}`, false when the title is expandable; sort disabling is still controlled by useSortable.disabled, and this change did not alter that product semantic.
- root typecheck, desktop typecheck:e2e, lint (48 pre-existing warnings, 0 errors), fixture check, format and the HEAD incremental architecture check passed. The full branch still has the pre-existing `resolveConversationWorkspaceTarget.ts` unmanaged-new-file; no new violations were added.
- Cases remain pending; real phone shared-host, SSH/WSL and Windows/Linux GUI were not run. Only shared UI render boundaries were adjusted, not data/communication semantics.
