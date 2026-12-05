# Electron window not closed after the project list replay ends

Status: needs-triage

2026-10-17 runtime diagnostic record. Not yet determined whether this is an Electron automation cleanup problem or an app quit problem; no business logic changes, and force-kill cleanup does not count as a pass.

- Case: `conversation-session-project-behavior.test.ts`, including a full Electron restart with the profile preserved and project drag-and-drop.
- Actual: the quit log shows `forceQuit enabled`, `host process cleanup completed`, `preparation finished, resuming quit with windows=1` in sequence, then the WebDriver DELETE session times out at 30 seconds.
- Reading via Main/renderer CDP at the same time: the window is still visible, not destroyed, not loaded; the renderer is complete, shows the project list, no confirmation dialog. Main has no `will-prevent-unload` listener; the normal macOS close handler and the app before-quit handler are still present.
- Evidence: the raw run log of `pending-promotion-repair-order-current-1-3-20261016-02001f1247`; `pending-promotion-20261016-02001f1247/project-behavior-quit-70253.json` saved the on-site readings.
- Two other delete cases this round failed because a refresh returned to the API key login page; they are fixed and evidenced separately from the quit timeout. The other 11 passing assertions cannot substitute for the whole spec quitting successfully.

```mermaid
sequenceDiagram
    participant D as WebDriver
    participant M as Electron Main
    participant H as Host
    participant W as Window
    D->>M: DELETE session
    M->>H: quit preparation and resource cleanup
    H-->>M: quit done
    M->>M: app.quit requested again
    Note over W: CDP still observes a visible window
    M--xD: quit not completed within 30 seconds
```

Next, compare the quit event order with and without a full restart, drag-and-drop, and native close/ChromeDriver close, to confirm which layer blocks the close. Do not mask the problem by raising the quit timeout or force-killing early.

## Additional evidence

`pending-promotion-repair-view-current-1-1-20261016-02001f1247` fixed the refresh-login and timeline wait conditions;
all 13 test assertions passed; the final DELETE session cleanup still timed out, the runner produced no summary, exit code 1.
So this spec still counts as failed; the 13 passing assertions cannot be counted as full promotion acceptance. No business quit code changed.

## 2026-10-20 rerun evidence (staging 52cd1bc1d3)

`pending-resume-52cd-extra-a-914-pending-20261019` passed all 13 assertions; the final DELETE session still timed out, the runner exited with code 1 and no summary. Two full restarts mid-run (00:25:15, 00:25:22) both completed closing; the final quit started at `00:26:04.771`, the Host resumed quit (windows=1) after the `05.310` cleanup, with no subsequent all-windows-closed，`34.786` DELETE timed out. Kept as pending; not yet confirmed whether the root cause is business quit or driver cleanup.
