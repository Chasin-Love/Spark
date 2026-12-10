# Read budget for untracked-file line counting

Updated: 2026-09-14

## Cause and scope

In Windows 3.12.1 logs, the Host repeatedly hit off-heap memory peaks of about 2.67 GiB, coinciding with Git refreshes.
The existing `buildUntrackedStats` concurrently `readFile`s all untracked files, only recognizing binaries after fully loading them.
In an isolated reproduction, a 256 MiB binary file raised off-heap memory by about 256 MiB, ultimately returning zero lines.
`git status`'s 512 KiB output limit only constrains the path list, not file content sizes.

This fix covers untracked-file statistics in Git status refreshes; Git commands, tracked-file statistics, and the diff preview are not adjusted.

## Behavior contract

- The per-file statistics cap is 1 MiB; files over the cap keep their change entries, with line counts following the unstatable-file `added=0, removed=0`.
- Plain text keeps exact line counts within budget: empty files, LF, CRLF, no trailing newline, and newlines spanning chunks are all supported.
- Check file type and size first and only read regular files; read at most 64 KiB at a time, and any chunk containing NUL returns zero lines as binary.
- At most four workers per statistics run, each reusing one 64 KiB Buffer; total read buffering is at most 256 KiB and does not grow with file count or total size.
- When a file keeps growing after the check, read at most 1 MiB + 1 byte to detect overrun; overrun returns zero lines, never a partial count.
- Deletion, read failure, and non-regular files keep the zero-line fallback; opened handles are closed on the success, binary, overrun, and exception paths alike.
- No persistent cache, background timer, second copy of Git status, or new RPC is added.

## Ownership and ordering

```text
桌面/手机 Web/远程 workspace 的现有 Git refresh
  → workspace 所在服务的 GitCliRepo.getStatus
  → 未跟踪条目 → 四个 worker → 大小检查 → 分块统计 → 同一 status 快照
                                          └─ 大文件/二进制/失败 → 零行，条目保留
```

The read budget and workers belong to a single repo query; the existing in-flight merging and late-result judgment for the UI stay unchanged.
File paths still use workspacePath/repoRoot; no identity cache is added, and workspaceIdentity isolation is unchanged.
The shared services implementation covers Windows/macOS/Linux, local and remote execution; it does not touch the Agent runtime,
CommandInbox, owner, snapshot, desktop continuous, or mobile replayable chains.

## Verification contract

- Unit tests verify real small-file line counts, over-limit files not read, early stop on binary, the four-worker cap, the growth race, and handle reclamation.
- Existing Git repo/service regressions verify entries and staged/unstaged behavior stay compatible.
- The SP13 pending file gets an additional standalone resource regression: after a real watcher auto-refresh, the small file updates to `+4 -0`, over-limit text is not line-counted, and the Host working set peak is recorded; no Git pane navigation is involved.
- Re-run the pre-fix memory probe with the same 8 × 32 MiB binary files, comparing off-heap memory deltas.

## This verification (2026-09-14)

- The same 8 × 32 MiB binary files, running the actual helper directly: the off-heap delta was about 256 MiB before the fix and about 0.3 MiB after; both runs counted zero lines.
- Git helper / repo / service: 35 unit tests pass; the new read-budget tests were 4 failures and 1 pass on the old implementation, and all pass after the fix.
- The real macOS Electron resource regression passes: after auto-refresh the status bar shows `+4 -0`, with a Host working set peak delta of 1,648 KiB; a standalone rerun showed 464 KiB (1 case passed), with no model calls. The report is at `packages/desktop/.e2e-artifacts/desktop-e2e-20260914-041207-001/summary.md`.
- `pnpm typecheck`, desktop `typecheck:e2e`, `pnpm lint`, and `pnpm architecture:check --changed` pass; lint keeps the original 42 warnings, no errors.
- The original SP13 `Changes` open-Git-pane pending scenario failed this round before reaching the large-file read; the additional resource regression ran standalone, and no fix of that navigation problem or of the whole pending file is claimed.
- The conversation coverage audit still reports I74/I75 unknown abbreviations, and counts and generated docs as stale; running it in a temp clean directory at the current HEAD gives the same errors, so the audit baseline is not modified this time.
- Windows, Linux, mobile remote control, and remote workspaces were not verified on real machines; the shared repo implementation did not change protocol/identity isolation, and E2E triggers refreshes via Git metadata changes to accommodate Linux's non-recursive watching.

Standalone command for the resource regression:

```bash
SPARK_E2E_MANUAL_REVIEW=1 pnpm --filter @spark/desktop exec wdio run wdio.conf.ts \
  --spec ./test/e2e/conversation-session/projects/conversation-session-git-review-entry.test.ts \
  --mochaOpts.grep 'Git 自动刷新'
```
