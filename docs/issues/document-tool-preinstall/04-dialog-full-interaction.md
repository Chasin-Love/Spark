# 04 - Preinstalled tools dialog: full interaction (Plan A)

Status: done

## Parent

[01 - Desktop document tools preinstall: LibreOffice](01-libreoffice-preinstall.md)

## What to build

Complete 03's read-only dialog into Plan A as specified by the spec's "UI, feedback, and execution-environment isolation" section, so the user can fully control preinstallation.

- "Auto preinstall" switch: the command is forwarded through Main to the preinstalled-tools process, which writes it into local settings; it persists across restarts.
  When the switch is turned on and the resources are not ready, a preparation starts immediately. Turning the switch off neither cancels the current preparation nor deletes installed resources.
- Card buttons: "Download" when not installed, "Cancel download" while preparing, "Retry" after failure. Manual actions do not change the switch.
  Repeated clicks, or an overlap between startup auto-preparation and a manual request, result in only one actual preparation.
- When cancel and completion interleave, the publish point decides: a cancel before publishing cleans up the temp directory and returns to not-installed; a cancel arriving after publishing is ignored.
  Late progress or errors from an old operation do not overwrite the new operation.
- Each state's status label, info line, and buttons display per the spec's state table; the seven failure reasons display per the spec's copy table.
  This ticket only needs to wire up failure display; recognizing specific faults is 05.
- When a remote workspace is open, show the "what is managed here is the local machine" hint.
- Chinese and English copy goes into the internationalization resources; adapt to dark and light themes, keyboard operation, and small desktop windows. No popups of any kind.

## Acceptance criteria

- [x] LOP-03, 04, 06: the switch's persistence and semantics are correct; after a manual download the switch keeps its value; turning the switch off during a download does not affect the current operation.
- [x] LOP-07: canceling during a download publishes no half-made result and the card returns to not-installed; a later retry downloads again, with the preference unchanged.
- [x] LOP-09: repeated clicks of download or retry, overlapping with startup auto-preparation, result in only one actual preparation.
- [x] LOP-10: when retrying immediately after a cancel, late progress, error, or completion messages from the old request do not overwrite the new operation.
- [x] LOP-14, 15: the entry and dialog conform to Plan A; Chinese and English, dark and light themes, small windows, and keyboard operation are all clear and usable.
- [x] LOP-24: a remote workspace shows the local-machine hint and nothing is deployed to the remote.

## Blocked by

- [03 - Preinstalled tools process and background preparation loop](03-preinstall-process-tracer.md)

## Verification

All done on a local macOS arm64 machine.

- `pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed`。
- Desktop E2E covers the above scenarios; LOP-10 reproduces late messages by delaying the old request's responses with a controlled service.
  New cases are promoted per the [E2E case lifecycle](../../../.agents/skills/e2e-case-lifecycle/SKILL.md).
- Visual verification: Chinese and English x dark and light themes, plus screenshots of each state in a small window, checked against DESIGN.md and prototype Plan A.

## Comments

### 2026-10-28 - Completed

- Implementation commit: `ce0daff30f3`. Based on integration branch `52f68a5f029`, with the integration branch merged again before committing.
- Wired up auto-preinstall persistence, manual download, cancel, retry, and the remote-workspace local-machine hint. The preference is still saved by the preinstall process through the existing settings write queue;
  Main only forwards strictly validated commands. The UI uses only the state pushed by the owner and does not overwrite new operations with late command receipts.
- Clarified spec 01 before implementing the publish-and-cancel ordering: there is no async gap between the final cancel check and publish admission, and an admitted atomic write settles first;
  a success record is not revoked by an overlapping cancel, and a write failure keeps the real failure and cleans up. The old operation is released and not-installed is pushed only after cancel finishes; a back-to-back explicit retry waits for the old cleanup and then races for the same new operation.
- Checks pass: root `pnpm typecheck`, `pnpm lint` (172 existing warnings, 0 errors), `pnpm architecture:check --changed` (0 violations);
  E2E typecheck, the two candidates' fixture check, changed-file format and diff checks; affected engineering checks 22/22.
- macOS arm64, App 3.16.3 control-flow candidate 1/1 PASS: `desktop-e2e-20261027182451655-p99663-0416606e7fcca175`.
  Observed 7 actual downloads, 4 runtime checks, and 1 late write attempt from an old connection; verified turning the switch off does not cancel, no auto-download after closing and restarting,
  manual download/retry keeps the preference, repeated requests share one operation, a back-to-back retry after cancel, canceling in the check stage, cancel after publish does not revoke, and a publish failure leaves no half-made result and is retryable.
  25 Chinese/English x Zai dark/light theme and small-window screenshots cover not-installed, downloading, checking, failed, and ready; there is also a publish-failure screenshot.
  The small window uses the app's genuinely supported 760 x 640 content size. The first request for 620 height was rejected by Electron's 640 minimum-height constraint; the test size was corrected and it passed, without changing the product's size rules.
- Red control against the old read-only UI: `desktop-e2e-20261027180317200-p88520-dd00e93643413789`, which fails when the auto-preinstall switch does not exist.
  03 tracer regression 1/1 PASS: `desktop-e2e-20261027182721308-p1174-e141a57d6698295d`; auto-preparation, reuse, workspace switching, and crash recovery still hold.
- LOP-24 special 1/1 PASS: `local-docker-20261027183854-891ad8`. The macOS desktop connects through the existing harness to an isolated Linux arm64 SSH target;
  the dialog shows the local-machine hint, cancel cleans up local staging and publishes no record, and the remote managed directory does not exist before or after the operation. The runner has deleted this round's isolation container.
  No naturally started remote Agent was observed (the evidence list is empty), so this run does not prove 02's remote-Agent environment-variable non-injection.
- New candidates awaiting manual review: `conversation-session/manual-review/pending/conversation-session-preinstalled-tools-controls.test.ts`,
  `conversation-session/manual-review/pending/conversation-session-preinstalled-tools-remote-context.test.ts`. Not promoted, not counted in formal coverage.
  The artifacts are the corresponding `.e2e-artifacts/<runId>/`, each separately saved in the local coordination directory, so cleaning the worktree will not lose them.
- Not verified: real LibreOffice, the real CDN, Windows/macOS x64/Linux desktop, and the WSL/Docker connection types;
  the size in the small-package screenshots comes only from the test manifest and does not represent the release package size. The Linux SSH target was only used to verify the macOS desktop context and is not Linux LibreOffice acceptance.
