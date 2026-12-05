# Desktop Unread Badge (retired, merged into a new spec)

This document is a v0 draft; the implementation behind the data flow it describes (`countAllUnreadTasks`, `useRootPlatformEffects`, `unreadTaskCount.ts`)
is deleted. For current facts see [windows-taskbar-unread-badge.md](windows-taskbar-unread-badge.md):

- The unread authority is still the tasks-index `unreadAt`; automation terminal states are persisted by host `setTaskUnread` and
  cleared by `useWorkspaceTaskNavigation` after a user click; these constraints remain in effect.
- Count sync path: `ProjectDirectoryProvider` counts unreads in the authoritative tree → `syncWindowUnreadCount` →
  main forks per platform (win32 overlay / darwin·linux `setBadgeCount`).
- The badge semantics are "unreads added during this app run" (per-host baseline split), no longer this document's
  "all background-completed unreads".
