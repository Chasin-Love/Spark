# Onboarding Session Unlimited Scan

## Background

The data migration wizard under "引导" ("Onboarding") in Settings scans local Claude Code native sessions. Previously the sessions step only offered `30`, `50` and `100` as result count options; the underlying scan service already supports returning all candidates when no `limit` is passed.

## Behavior

- The result count dropdown of the Onboarding sessions step shows:
  - `30`
  - `50`
  - `100`
  - `不限制`
- When `不限制` ("No limit") is selected, the UI does not pass `limit` to `scanImportableClaudeSessions`.
- The service layer keeps scanning, filtering and sorting by `updatedAt` descending with the existing logic; results are truncated only when a positive `limit` is passed.

## Boundary

- This change only affects the session scan options of the onboarding data migration wizard.
- The number input on the standalone settings migration page keeps its current max-500 interaction.
- Import logic, workspace filtering, time range filtering and the desktop/web support boundary are unchanged.
