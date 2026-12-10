# Desktop Logout Confirmation And Restart

## Background

Desktop logout changes the global auth context. Existing Spark Agent sessions, running tasks and background toolchains all depend on the current provider token and the derived Start/Coding Plan key. To stop old sessions from holding invalid context after logout, desktop logout needs to interrupt current runs and restart the App after user confirmation.

## Design

- The UI side keeps using the unified `ConfirmDialogHost`, adding no new dialog component.
- Root's `handleLogout` queries the running-session count maintained by the desktop main process before executing `oauthService.logout()`.
- If running agent sessions are detected, the confirmation copy shows the exact count; if none are detected, the copy still says the App will restart.
- "Disconnect and restart" is the primary action completing the logout flow, and the confirm button uses the unified ConfirmDialog's default primary button; the running-session risk is explained only through the title and description, never demoted to a warning/danger button.
- When the user cancels, no telemetry, logout or restart is triggered.
- After the user confirms, OAuth, provider family domain and display state are cleaned in the original order, then an App restart is requested through the desktop command.
- Desktop enters a "logging out" blocking state before the logout flow exposes the login entry, lasting until the App restarts: that is, after OAuth logout and settings writes succeed, before the login page opens and the user is cleared. During it, Root renders only the startup screen (`RootStartupLoading`), never the login page, login button or workspace. Reason: the OAuth flow lives only in the current Host's memory, so a login started before restart is lost when the Host exits, and after browser authorization completes, the new process can only report `OAuth state 不匹配或已过期` (OAuth state mismatch or expired).
- The blocking state does not begin at confirmation: it unloads the workspace, so if a step between confirmation and user clearing (read settings, OAuth logout, write settings) fails, the UI must stay as it was, never losing memory-only UI state (such as an already-dismissed profession guide).
- If any step inside the blocking state fails (refresh, clearing webview storage, or the restart command itself), exit the blocking state immediately and show the login entry (the user is already cleared by then), with the error thrown upward as usual; no timeout releases the block.
- Web / mobile remote does not enter the blocking state; it shows the login entry directly after logout.

```text
The user confirms logout
  read settings → oauth.logout → write settings        ← failure: keep the original UI
  └─ [desktop] enter the logging-out blocking state (startup screen, no login entry)
       open login page / setUser(null) → refreshProviderState
       → ClearCodingPlanWebviewStorage → RelaunchApp → new process
       failure → exit blocking state → login entry
```

## Boundaries

- The running-session count comes from the main process's existing host running task statistics, used only for the desktop confirmation copy; session/task business state is not sunk into main.
- Web / mobile remote does not use this restart command; the Web fallback returns 0 running sessions and stays a no-op.
- The restart command goes through the existing app quit preparation first, ensuring the host process and agent child processes are still cleaned up along the desktop exit path.
