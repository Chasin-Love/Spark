# Sidebar Footer Log Export

## Goal

Add the "导出日志" ("Export Logs") entry to the bottom-left account menu, so users can export the diagnostics bundle without entering the Windows title bar menu or the system menu.

## Behavior

- The entry sits in the account menu's support actions area, grouped with "问题反馈" ("Feedback") and "用户社群" ("Community").
- The menu copy reuses the Windows menu's `titleBar.menu.help.exportLogs`; the toast copy reuses the existing `sidebar.exportLogs.pending` and `sidebar.exportLogs.error`.
- Clicking reuses `platform.exportLogs()`; desktop main bundles the logs and reveals the export in the system file browser.
- Web keeps using the platform-layer fallback, showing an error toast when unsupported, with no new desktop-only branch.

## Implementation locations

- Menu entry: `packages/ui/src/WorkspaceSidebarFooter.tsx`
- Shared action: `packages/ui/src/lib/exportLogsAction.ts`
- The Windows title bar menu reuses the same action: `packages/ui/src/WindowsCaptionMenuButton.tsx`
