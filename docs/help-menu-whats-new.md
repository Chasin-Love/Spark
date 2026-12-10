# Help Menu What's New

- The Desktop help menu adds a `What's New` / `更新日志` (changelog) entry.
- The main process routes the link by current app language: `zh-CN` opens `https://forge.z.ai/cn/changelog`; other languages open `https://forge.z.ai/en/changelog`.
- Menu copy lives in `packages/shared/src/desktopMenu.ts`; click behavior goes through `DesktopCommandIds.OpenChangelog -> desktopCommandHandlers.openChangelog`, so URL rules do not scatter across the menu template.

## Workspace / Settings Question-Mark Menu

- The Workspace header, new-task header and Settings page share the same question-mark menu component.
- The question-mark menu uniformly hosts the high-frequency help actions: report a problem, request a product feature, user community, product docs and export logs.
- Export logs does not touch the Electron API at the UI layer; it keeps going through `IPlatformService.exportLogs()` and the unified toast state, keeping the Desktop / Web fallback boundary consistent.
- The Settings page puts the question-mark entry at the top of the right content panel and reuses the new-task window-button avoidance offset, avoiding click-area conflicts with the Windows / Linux custom-drawn window control buttons.
- The Sidebar footer account menu no longer repeats feedback, user community, export logs or the settings entry, so the same actions do not appear in two entries; the settings gear stays outside the footer, and the account menu keeps usage, theme, language, zoom and login-state actions.
