# 06 - Delete, old-version cleanup and storage ownership

Status: done

## Parent

[01 — 桌面文档工具预装：LibreOffice (Desktop document tool preinstall: LibreOffice)](01-libreoffice-preinstall.md)

## What to build

Let users reclaim disk space and keep disk usage from accumulating across upgrades, while making sure other cleanup features never delete managed resources by mistake.

- When ready, the card offers “删除” (Delete). Clicking pops a confirmation dialog, copy per spec (with auto-preinstall on, it appends “下次启动会重新下载” (will download again on next launch)).
  - Before deleting, check for processes launched from the managed install directory. If any, refuse deletion; the card shows “正在被文档任务使用，请稍后再试” (in use by a document task, try again later) and the state stays ready.
  - Revoke the install record first, then delete files; leftovers are cleaned on next launch. Deleting does not change the toggle.
- After a new target version ships, the next App launch deletes other version directories. While the target version is not ready, the old managed version is no longer offered to the Agent and the dialog does not show it.
- “清除所有数据” (Clear all data) does not delete managed resources. The resource manager storage page lists managed resources as a separate category with no cleanup offered.
- Release and preview builds each use their own install root, never overwriting each other when running at the same time.

## Acceptance criteria

- [x] LOP-25: confirmation copy is correct; with no calls, deletion succeeds, the card turns uninstalled and the toggle is unchanged; with calls, deletion is refused with the reason shown.
- [x] LOP-26: after restart with the new target version ready, old version directories are deleted and the new version is usable.
- [x] LOP-27: release and preview run at the same time and prepare separately, install into their own directories, never overwrite each other, and each state is correct.
- [x] LOP-28: after “清除所有数据” (Clear all data) runs, managed resources are kept; the storage page shows the category separately with no cleanup offered.

## Blocked by

- [04 — 预装工具对话框完整交互 (Preinstall tool dialog full interaction)](04-dialog-full-interaction.md)

## Verification

All done on a local macOS arm64 machine.

- `pnpm typecheck`、`pnpm lint`、`pnpm architecture:check --changed`。
- Desktop E2E: covers LOP-25, 26, 28. The LOP-25 “正在使用” (in use) case is simulated by a long-running test process launched from the managed directory.
  New cases are promoted per the [E2E 用例生命周期 (E2E case lifecycle)](../../../.agents/skills/e2e-case-lifecycle/SKILL.md).
- LOP-27: launch two release builds at once locally (for example a dev build and a preview build), checking the two install roots and each state;
  if it cannot be automated, record the manual verification steps and results.

## Comments

### 2026-10-28 - Done

- Implementation commit: `e6c4e62e947`; started from `23cd234c639`, with the integration prerequisite fix `24ed016af5c` merged in.
- Deletion is executed by the preinstall process. The current release's call markers and actual program/library mapping pass gate checks; ordinary file reads do not block deletion. When idleness cannot be confirmed, records and files are kept and processes in use are not terminated.
- Spec 01 was updated first: the button deletes all versions under the current release; the active record is atomically renamed to `deleting-record.json` to revoke availability. That file only records unfinished deletions and is not offered to the Agent; recovery only operates on the current release's fixed paths, never trusting record contents to widen the deletion scope.
- Runtime evidence found and fixed two timing issues: old versions are cleaned only at a real App launch, a worker crash-restart never cleans early; the deleter takes the usage name snapshot before the PID snapshot, avoiding the mark-then-live-call mistake. Interleaved probes reproduced the old order losing markers and the new order keeping them.
- The resource manager gained a separate non-cleanable category, and the service layer refuses to clean it. ClearAll invokes the existing exit barrier first, then clears the existing v2 scope; managed resources are kept, and the existing bootstrap rules for custom data roots are unchanged.
- Verification passed: root typecheck, lint (172 pre-existing warnings, 0 errors), architecture (0 violations); E2E typecheck, three fixture checks, affected project tests 3/3, changed-file format, diff and competitor-word checks.
- Local macOS arm64, App 3.16.3, small controlled resources: the delete/storage and dual-release-identity final batch ran 2/2 PASS, run `desktop-e2e-20261027214457801-p17851-9a6187a80a958bab`. Coverage: native program occupation, live/stale markers, query-cannot-decide, ordinary-read negatives, other-release retention, old-version cleanup and crash recovery. The temporary packaged preview was built with the stock Electron and electron-builder, native isPackaged true, prepared alongside development with its own record; nothing was installed into the system applications directory.
- The ClearAll candidate passed in run `desktop-e2e-20261027212224472-p99674-658c353fabd45a01`: real clearing of isolated v2, exiting writers, a cold new conversation reusing the same install identity, one download/run check each. The older dual-identity candidate from that source batch once failed on the debug port file location, so the whole source batch cannot be called passing; dual identity was fixed and passed in the final batch above.
- Test environment note: ClearAll's native confirmation and auto relaunch are controlled by one-shot test boundaries; the test Main inspector is released before the real exit so a debug connection cannot block quitting, then a cold conversation is created. No waits or delays were added to the product. A directly copied, unrenamed Electron.app is not a real packaged identity and was dropped; the final runs used real directory bundles.
- Pending manual review: `conversation-session-preinstalled-tools-delete.test.ts`, `conversation-session-preinstalled-tools-clear-data.test.ts`, `conversation-session-preinstalled-tools-release-isolation.test.ts`, all under `conversation-session/manual-review/pending/`; none promoted or claimed as formal coverage. Chinese/English and dark/light theme screenshots of the delete confirmation, busy notice and storage were checked.
- Evidence was copied to the local coordination directory `evidence-ticket06`; the matching `.e2e-artifacts/<runId>/` logs, screenshots, facts, per-case results, and the process/marker interleaving probes are kept. Cleaning the worktree does not lose this evidence.
- Not verified: real LibreOffice calls and CDN, actual process probes and UI on Windows/Linux; this run verified macOS arm64 only. Switching data-root resource migration is out of scope for this ticket and not claimed; actual runs on other platforms remain with 12.
