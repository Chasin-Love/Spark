# Left sidebar hover tooltips

## Behavior

Tooltips for the left project/task navigation, groups and timeline, the bottom account/settings/mobile remote-control entries, and the top-left sidebar and task navigation tool area all appear after the mouse stays continuously for **300ms**.

```text
Hover into trigger → Radix counts 300ms → tooltip shows
       └─ move out early → canceled
Switch triggers → 300ms restarts (delay not skipped)
```

- The sidebar-wide shared Tooltip Provider configures the delay, `skipDelayDuration=0` and the strict delay policy. Within the strict scope each tooltip uses its own Radix timer, so a shared quick-open state cannot bypass the delay during the same pointer movement; no per-tooltip Providers are added outside the sidebar. Timing, move-out cancel and keyboard focus stay with Radix, with no business timers added.
- Plain tooltips only show a description, close when the trigger is left, enable no hover corridor into the tooltip content, and the overlay does not intercept mouse events, so an old tooltip cannot block a neighboring button's new tooltip; the interactive remote details still use the original HoverCard.
- The project row "more / show file tree / new task", section and group actions, task actions and status, workflow info, the bottom entries, the in-sidebar file tree button and Git status all inherit the same policy. A grouped task's whole row must not override it with a separate zero-delay Provider.
- The new project button in the "Projects" section and the new task button in the "Tasks" section get tooltips added, reusing the existing i18n copy and accessible names.
- The sidebar's native `title` tooltips switch to the shared Tooltip, including group names, draft name/directory, old project descriptions, home-only workspaces, in-sidebar file paths, file tree more/clear search, account info and menu disabled reasons. Trigger size, drag, click and keyboard behavior are preserved.
- The remote project details HoverCard already uses 300ms and keeps it; the close delay and the copy interaction inside the details are unchanged.
- Ordinary task titles already have a 1-second hover scroll, so no title Tooltip is added; the open timing of click menus, Popovers and Dialogs is unchanged. Tooltips outside the sidebar keep their original policy.
- The mouse hover delay does not change keyboard focus tooltips or touch tap behavior. Desktop and phone share the components, in both languages and Zai Light / Dark.

## Verification

- SBT01: a brief pass shows nothing; it appears after a stay; neighboring buttons wait again each time; moving out cancels.
- SBT02: the project row's three buttons, the project/task section new buttons, search/filter and the bottom entries show correct copy, and clicks still perform the original actions.
- SBT03 (user-confirmed 2026-10-18): the left grouped whole row/actions and the remote details follow 300ms; the file tree migrated to the right tab uses native title, verifying tooltip content and the more, refresh, clear search actions, without requiring the Radix delayed tooltip.
- SBT04: desktop/phone layouts, both languages and light/dark themes; touch taps do not wait for the tooltip, keyboard usability is kept.

Browser candidates mount real production components and inject service data; Desktop candidates verify the full app entry. Candidate cases stay manual-review/pending and do not substitute browser fixtures for remote transport or native multi-platform verification.

2026-10-18 SBT03 refinement: the right more menu, file rows and clear buttons keep the native `title`; the refresh button keeps using `ControlHintTooltip`, only verifying tooltip content and the refresh action, without imposing the left side's 300ms floor.
