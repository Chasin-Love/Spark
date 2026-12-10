# Git Requirements Review and Acceptance Checklist

Updated: 2026-04-09

## About This Document

This document organizes the current results of this Git integration development.

The review baseline comes from:

- `docs/git/requirements.md`
- The currently landed code implementation

This document records only two states:

- `Implementation status`
  - `Completed`: the code is implemented, the feature main path is runnable
  - `Not completed`: the current implementation diverges from the requirement, or is not yet landed
- `Acceptance status`
  - Currently uniformly recorded as `Not accepted`
  - Acceptance needs to be done manually by the user
  - After the user accepts successfully, update to `Accepted`

## This Integration's Scope

Core work already completed in this integration:

- Git UI wired to the real `IGitService`
- `「未暂存」 (Unstaged)` / `「已暂存」 (Staged)` / `「全部分支更改」 (All Branch Changes)` switched to real repository data
- `「上一轮更改」 (Last Turn's Changes)` keeps the Spark task per-turn snapshot chain
- Git pane supports real single-file diff on-demand loading
- The top Git entry and the Git pane share the same Git state

Current overall judgment:

- The main path of Git UI with the real service works
- The feature has entered the "ready for manual acceptance" stage
- A few requirement items still diverge from the original `requirements.md`, needing follow-up confirmation

## Requirements List

| Requirement | Implementation status | Acceptance status | Notes |
| ------------------------------------------------------------------ | ---------- | -------- | ------------------------------------------------- |
| The top Git entry lives in `WorkspaceHeader`, supporting opening/closing the right Git pane | Completed | Accepted | Top entry and toggle logic wired |
| The top shows a `Git + +/-` capsule statistic when changes exist | Completed | Accepted | Also visible when the Git pane is not open |
| Git pane reuses the right shared pane, sharing the slot with Browser / Code Viewer | Completed | Accepted | Wired per the existing main layout |
| Git pane keeps a lightweight structure: title bar, source switch, main content area | Completed | Accepted | Still a lightweight read-only layout |
| Supports the four sources `「未暂存」 (Unstaged)` / `「已暂存」 (Staged)` / `「全部分支更改」 (All Branch Changes)` / `「上一轮更改」 (Last Turn's Changes)` | Completed | Accepted | All four sources switchable |
| After switching source, the file list, directory filter and diff content switch in sync | Completed | Accepted | The top statistics follow the same dataset |
| `「未暂存」 (Unstaged)` / `「已暂存」 (Staged)` / `「全部分支更改」 (All Branch Changes)` wired to real repository data | Completed | Accepted | Wired to the real `IGitService` |
| `「上一轮更改」 (Last Turn's Changes)` prefers reusing the current task's per-turn file snapshots and summaries | Completed | Accepted | Currently a read-only view |
| File list shows full workspace-relative paths | Completed | Accepted | Shown per list item |
| File list shows `+/-` statistics | Completed | Accepted | Line changes shown |
| Non-`「未暂存」 (Unstaged)` items can show a status badge | Completed | Accepted | Including `「已暂存」 (Staged)` / `「未跟踪」 (Untracked)` / `「冲突」 (Conflict)` / `「分支比较」 (Branch Compare)` etc. |
| File items support expand / collapse | Completed | Accepted | Inline diff expand supported |
| Supports the four diff types `「未暂存」 (Unstaged)` / `「已暂存」 (Staged)` / `「全部分支更改」 (All Branch Changes)` / `「上一轮更改」 (Last Turn's Changes)` | Completed | Accepted | Currently on-demand diff loading |
| Binary files get a cannot-preview hint | Completed | Accepted | Fallback copy exists |
| Oversized diffs get a truncation hint | Completed | Not accepted | Fallback copy exists |
| When a patch cannot be generated, an unavailable hint is shown | Completed | Not accepted | Fallback copy exists |
| After the Git pane opens the file tree, the right side expands the directory sidebar | Completed | Accepted | The right tree currently expands |
| The file tree supports directory collapse / expand | Completed | Accepted | Currently supported |
| The file tree top supports file filtering within the current directory tree | Completed | Accepted | The "All Directories" entry has been replaced by a search box, supporting instant filtering |
| After selecting a directory the main area shows only that directory's file changes | Completed | Accepted | Directory filtering currently supported |
| The current version has no repository summary header | Completed | Accepted | repo root, branch, ahead/behind etc. not shown |
| The current version has no bottom commit area | Completed | Accepted | Commit area not restored |
| The current version has no commit identity hint area | Completed | Accepted | UI shows no identity area |
| The current version has no batch-action button area | Completed | Accepted | UI shows no batch-action area |
| The current version handles at least the "current source has no changes" empty state | Completed | Not accepted | Supported |
| The current version handles at least the "diff cannot be previewed" empty state | Completed | Not accepted | Supported |
| The UI layer needs to keep Git pane logs | Completed | Accepted | Source switching, file expanding, file-tree opening, directory selecting etc. logged |
| Opening / closing the Git pane needs logging | Completed | Accepted | Recorded by `useAppPanels` |
| Keep i18n compatibility | Completed | Accepted | Chinese/English copy completed |
| Keep dual-theme compatibility direction | Completed | Accepted | The current implementation introduces no theme-breaking divergence |
| Keep local / remote / multi-OS compatibility direction | Completed | Not accepted | Wired through the unified `IGitService` chain |

## Current Conclusion

Conclusions:

1. The main integration of Git UI with the real service is complete.
2. The current feature main path basically works and is ready for manual acceptance.
3. All requirement items' `Acceptance status` are uniformly `Not accepted`, awaiting the user's manual confirmation.
4. After the user accepts item by item, update the states in this file per the acceptance results.

## Post-Acceptance Update Rules

Future updates can follow:

- User confirms pass: change the item's `Acceptance status` to `Accepted`
- User confirms fail: keep `Not accepted` and add the problem in the notes
- If the user asks for implementation adjustments: change the code first, then update the item's `Implementation status` and notes
