# WSL Stale Failure Handed Off as “Connection failed”; Migrated Profile and New Profile Split

Status: ready-for-human

Belongs to: [01 Triage record](01-ticket-triage.md). Ticket: ZCT-2112984371086536704. Line numbers are based on `v3.16.2`.

## Symptoms

A Windows WSL user reported “connection failed”; the attached connection log had only two INFO lines: `Source Server installation requires explicit user confirmation`. In fact the device was installed and online at 00:11 (local UTC+3), and the following 6 connections all succeeded. At 22:08 the user clicked the old project again; the wizard showed “Connection failed”, with no install button and no connection attempt; what the feedback carried was the 4-line log from the attempt 22 hours earlier.

## Confirmed: presentation-layer bug

```text
00:05 old project reconnect (connect first, then hand off) → install-required (code correct)
  └─ The old tab stores only localized copy: lastConnectionError = "The remote device is not installed…" (no code)
     （useRemoteWorkspaceHistory.ts:1439 → reconnectRemoteWorkspaceHistoryEntry.ts:339-340 → lib/remoteWorkspaceHistory.ts:439-444）
     It only clears when the same key connects successfully again → the old key can never connect → never clears
22:08 clicking the old project again (decide first, then hand off)
  └─ getWorkspaceSourceServerId: the old history has no sourceServerId → device undefined (sourceIdentity.ts:11-39)
  └─ presentation({projectError: old copy}) → failed/retry (remoteConnectionPresentation.ts:174-186)
  └─ requestRemoteProjectConnection: failed → no reconnect, straight to openWizard; code = undefined (:36-56)
  └─ acceptInitialFailure: reasonCode empty → remote.error.unknown = "Connection failed"; no install panel set
     （remoteConnectionPresentationErrors.ts:80；remote-connection-flow/index.ts:1301-1309）
```

- Logs: at 22:08 there are only getSnapshot/readDirectory/readTree, no `connecting window-scoped remote source` (last seen at 22:01); the old tab's failure record stayed unchanged across all 13 settings writes that day.
- Probe (real v3.16.2 code): the 22:08 scenario yields failed/retry, no reconnect, code undefined, “Connection failed”, and no install panel, matching the ticket. The counterfactual “device online” also yields “Connection failed”: the stale projectError overrides the online state.
- Violates the spec: [project navigation](../../remote/project-first-remote-navigation-spec.md) “the handoff only uses the operation line's state and errors”. The sidebar row reads the Host projection and shows “Installation required”, inconsistent with the wizard after clicking.

## High Probability: Design Gap (Profile Split)

```text
Old workspace {wsl, Ubuntu} --migration v1--> Profile A (no user) ← old project/old history bound here, stuck at needs-install
Renderer reconnect: Main resolves the default user → {Ubuntu, <user>}
  → ensureProfile exact-match on the full target fails → creates Profile B (sourceServerDirectory.ts:226-305)
  → install and online are both recorded on Profile B / the new Source; the old project can never bind to the new device
```

The spec forbids “matching an omitted user as any user”, but does not say how a migrated user-less Profile should be unified with a new Profile once the default user is first resolved.

## Secondary UX bug

The post-handoff wizard shows both the install panel (“Install and continue”) and the error panel; the error panel primary button copy is “Install and connect”, and its onClick lands on the confirmation-less `onRetry()` (`RemoteConnectionConnectingStep.tsx:556-569` → `remote-connection-flow/index.ts:1151-1175`). The ineffective attempt at 00:05:21 matches this (high probability).

## Needs Decision / Directly Fixable

- D1 (needs a product decision): for a migrated WSL Profile without a user, when the default user is first resolved and the same home is detected: backfill the user, merge into the new Profile, or prompt to re-add. Need to confirm whether backfilling violates “an omitted user must not match any user”.
- B1 (directly fixable): an in-place reconnect handoff must not generate a failure from a code-less localized old error. When the device cannot be resolved, fall back to the Host projection's state/error code (the sidebar row already uses it); or have the failure record also store the reason code; or clear the old failure record of the same device once it is installed or online.
- B2: hide the error panel primary button when the install panel is present, or make its install action call `handleConfirmInstall`.
- B3 (low priority): startup reconnect should count needs-install as waiting, not failed/warn.

## 3.16.3 Status

Not fixed. The relevant files are unchanged on the fix line; `f208b09e8b` (WSL login output polluting identity), `534f0e8353`, and `c45427ac8d` do not cover it.

## To Collect

After restart, the old project's sidebar state and click result; screenshots of the sidebar row, the wizard, and the settings-page device card; inside WSL `ls -l ~/.spark/server/bin/zcode; cat ~/.spark/server/current.json`.

## Verification Requirements

- UI unit test: handoff when the old tab has no sourceServerId plus an old install error.
- Desktop E2E: migrated WSL history → first install → click the old project again (can first simulate the same shape with a user-less Profile fixture).

## Implementation Record (2026-10-22, B1, B2)

B1 and B2 are fixed; D1 (Profile split) and B3 are still undecided, so this ticket stays ready-for-human.

- B1 fix adjustment: the original plan of “not writing a failure record at wait points” would change an existing contract (`useRemoteWorkspaceHistory.test.ts` requires auto-restore to stay silent and write a failure record when install/upgrade is needed), so it became a read-side fix.
  - Tab handoff in `useRemoteWorkspaceHistory.ts`: when the operation line (device) cannot be resolved, the tab's code-less old failure copy is no longer treated as an operation-line failure; reconnect first and let Host give the current code-bearing result (wait points go through catch to the wizard). When the line is identified, project-level failures still go to the wizard for viewing per the original logic.
  - Old failure records already written by 3.16.2 need no migration and no longer block reconnect.
- B2: the `RemoteConnectionConnectingStep.tsx` error panel primary button executes `installConfirmation.onConfirm()` when an install confirmation exists, no longer landing on the confirmation-less `onRetry()`.
- Verification:
  - Unit tests: `useRemoteWorkspaceHistoryDirectoryProjection.test.ts` 「设备尚未识别的旧项目 tab 重连时…」("when an old project tab whose device is not yet identified reconnects...") (before the fix: no reconnect, directly judged failure); `remoteConnectionInstallProgress.test.ts` 「等待安装确认时，错误面板的‘安装并连接’执行安装确认」("while waiting for install confirmation, the error panel's 'install and connect' runs the install confirmation") (before the fix: called onRetry).
  - E2E LIH-02 (SSH shape reproducing the WSL ticket: a restored old tab, where after canceling install `lastActiveWorkspace` keeps the code-less failure record “远程设备尚未安装 Spark Server，需要先确认安装。” ("The remote device does not have Spark Server installed yet; confirm the installation first.")): after the fix, the second connection still shows the install confirmation, and clicking the error panel “安装并连接” ("Install and connect") completes the install; with only B1 reverted, the second connection only shows “连接失败 / 暂时无法连接” ("Connection failed / temporarily unable to connect"). The pre-fix control for B2 was done only in unit tests.
- New observation (unhandled, to investigate): after a migrated old project is first installed and online, opening the original project in the wizard reports `project.not-found` (the new E2E container has no session for that old workspace, a fixture difference; same shape as the WSL ticket's 03:06 “session released, not bound to the original directory”); needs confirmation in an environment with real 3.15 remote data.

## Implementation Record (2026-10-22, B1 Revision)

- Regression: the previous B1 ignored all failure records when the line was unidentified, violating [project navigation](../../remote/project-first-remote-navigation-spec.md) §2.2 “an ordinary reconnect failure... clicking again enters the wizard connection step and expands the failure log, without auto-redialing”. After an ordinary failure of a migrated old tab (auth failure, host unreachable, timeout), every click silently redialed and the wizard never opened. Real hook probe: before the revision, dials went 1→2→3 with 0 wizard openings; before the previous version (baseline), 1 dial and the second click opened the wizard.
- Root cause: when the failure record was written (`reconnectRemoteWorkspaceHistoryEntry.ts`), the error code was in hand, but only the localized copy was stored, so the read side could not tell wait points from ordinary failures.
- Revision: the failure record adds `lastConnectionErrorCode`, written and cleared together with `lastConnectionError` (`protocol.ts`, settings schema, `buildRemoteWorkspaceSessionMutation`). Tab handoff when the line is unidentified: records with an ordinary failure code go to the wizard as usual without dialing; wait-point codes or code-less old records reconnect first. The rule is written into spec §2.2.
- Compatibility: the field is optional. When older versions read it, the schema drops the unknown field, merely falling back to the “code-less old record” handling.
- Verification: unit tests `useRemoteWorkspaceHistoryDirectoryProjection.test.ts` 「按失败记录的错误码区分普通失败与等待点」("distinguish ordinary failures from wait points by the failure record's error code") (ordinary failure: second click opens the wizard, only 1 dial; waiting for install: second click reconnects and yields `preferredProfileId`), `remoteWorkspaceHistory.test.ts` (code and copy written and cleared together), `validation.test.ts` (schema keeps the field), all failing before the revision. New E2E LIH-03 (restored old tab, remote PAM rejecting auth): after the revision, LIH-01~03 pass 3/3 (`local-docker-lih03-20261022150207-cbcfea`); the first click authenticates remotely once without popping the wizard, the second click opens the wizard showing “SSH 认证失败” ("SSH authentication failed") with the connection log, and the auth count stays 1; reverting only the read rule fails LIH-03 and the wizard does not appear (`local-docker-lih03-pre-20261022150618-373026`). The record left by LIH-02 after canceling install now carries a wait-point code, and the second connection still reconnects, passing in the same run.
