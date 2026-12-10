# Remote duplicate connection fails before renderer attachment is created

Status: needs-triage

2026-10-17 promotion replay record. Per the user's request, only the business issue is recorded; this round does not modify the business implementation.

## Symptom and evidence

When creating a remote project and opening the draft, the Host is connected, yet Main reports `远程 workspace route 尚无可用 renderer attachment` (remote workspace route has no available renderer attachment); the page stays on the local project, and the remote case has not reached the attachment or fault-injection step.

- `packages/desktop/.e2e-artifacts/r3-server-promotion-20261016-budget-attachments/`: Host connected at 01:19:27.196, Main join error at 01:19:27.524.
- `packages/desktop/.e2e-artifacts/r3-server-promotion-20261016-budget-connectivity/`: Host connected at 01:08:07.023, same error at 01:08:07.267.
- Both stacks are `handleConnected → waitForJoinedRouteReady → waitForRendererAttachmentReady`. The failure evidence includes window recordings and desktop logs; times are local log times.

## Located race

[desktopRemoteSessions](../../../packages/desktop/src/main/desktopRemoteSessions.ts) first puts the new route into `routesBySessionId`, then waits for `registration.initialSync`, and only afterward creates the renderer attachment. Within this window, a legitimate duplicate connect finds the route but is rejected immediately because the attachment does not exist yet. An existing comment explicitly allows Source auto-recovery and an explicit connect to join the same logical session.

```mermaid
sequenceDiagram
    participant H as Host
    participant M as Main route
    participant R as Renderer
    H->>M: connected，创建并登记 route
    M->>M: 等待 Provider 初始同步
    H->>M: 同一 logical session 再次 connected
    M-->>R: 拒绝：attachment 尚不存在
    M->>R: 初始同步完成后才开始 attach
```

The regression should trigger a duplicate join while the Provider's initial sync is incomplete, verifying both calls wait on the same ready barrier; it must not rebuild a healthy route, and must not mask the error with delays or retries. Timeouts in other remote cases must not be folded into this issue on similar symptoms alone; each log must be checked line by line.

## Comments

2026-10-17 supplementary rerun: scanning the latest desktop logs of failed specs line by line, 16 specs hit the same attachment-missing error. New evidence includes `r3-mobile`, `r3-mobile-permission`, `r3-shared-waiters`, `r3-server-update`, `ssh-remote-cold-reconnect`, `web-remote-project-directory`, `web-remote-unread`. The full run/file/line index is at `packages/desktop/.e2e-artifacts/pending-promotion-20261016-02001f1247/remote-attachment-race-evidence.json`. `remote-accessibility` connected successfully, and its later project-dialog keyboard close failure is not folded into this issue.

2026-10-18 check adds three more failures: the desktop runtime logs of `docker-current-r3-docker-transport`, `authority-current-ssh-remote-share-authority`, and `remaining-current-r3-soak-dual` all hit the same `waitForRendererAttachmentReady → waitForJoinedRouteReady → handleConnected` stack, at log lines 848, 1309, and 1140 respectively. Docker already replays with an in-case Provider, and share authority already creates the account before creating the project; they still fail before the remote attachment is created, never reaching their main assertions. They cannot be attributed to missing model data, and cannot be turned green by connection retries.

## 2026-10-20 staging 52cd1bc1d3 continuation

`r3-server-pending-52cd-a-pending-sharedwait` connected A/B successfully this round with no attachment-missing error, then failed on `settings-back-button` not existing. The recording shows the create-project form; the test intended the settings wizard, but the helper call specified no entry and took the default project entry. This independent test error was fixed to use the explicit settings entry, and the rerun `r3-server-pending-52cd-b-pending-sharedwait` passed 1/1 with no skip, retry, or missing fixture. The shared-connection, cancel-isolation, and membership assertions are all kept.

Main's current duplicate join path still checks the renderer attachment directly when no matching bind flight exists, while a new route only starts attaching after initial sync completes; this natural replay did not hit the old race, so one pass cannot prove a business fix. This file stays pending until regression proof targeting the initial-sync window completes.

On the same baseline, the later `r3-server-pending-52cd-a-isolated-cancelretry` hit this issue again:
cancelling the first blocking socket, switching to correct credentials, and installation all completed; the 16:45:21.457 and .723
`remote-projects.connectHost` calls succeeded; at 16:45:21.741 Main reported
`远程 workspace route 尚无可用 renderer attachment` (remote workspace route has no available renderer attachment),
with the stack still `waitForRendererAttachmentReady → waitForJoinedRouteReady → handleConnected`.
At 16:45:21.767 the session was released. The failure recording shows the remote project row connected while the actual Composer stayed local;
the case finally timed out at the remote tab identity barrier. Native log line 1188 is the direct error evidence.
This replay confirms the race still exists on current staging; the issue cannot be closed just because other remote files pass naturally.
`conversation-session-ssh-remote-cancel-retry.test.ts` is back to pending, with no delay or retry added.

## Resource settings Hook variant reproduces again

`r3-server-pending-52cd-a-isolated-resource-hook` failed while connecting the second device, before reaching Hook save.
Desktop log line 2799 records the `waitForRendererAttachmentReady` error at `17:16:23.175`;
the same session only reported renderer attachment ready at `.233`, 58ms later, and was released at `.238`.
This directly reproduces the order of judging missing first and receiving ready afterward; a fix cannot be proven with delays or retries.
The skill/command isolation variant in the same file passed; for the MCP variant see
[重叠导航问题 (overlapping navigation issue)](24-remote-project-entry-overlapping-navigation.md); different scenes must not be conflated into an MCP/Hook business save failure.
This round does not modify the business implementation; the whole resource settings file stays pending.

The share-account authority case `r3-server-pending-52cd-a-pending-share-authority` was likewise blocked at the remote project open stage,
never executing the publish request. Log `17:23:06.026` already errored on the missing attachment, and the same session's ready only arrived at `.624`,
released at `.631`. The test finally timed out, with 4 frames of recording capture failing during the cold restart; these
records must not be attributed to a share-account selection error. The business connection failure and the recording capture limit are kept separately.
