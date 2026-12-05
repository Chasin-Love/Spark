# Git Commit Message Language Generation Spec

Updated: 2026-07-07

## Background

AI-generated Git commit messages must follow the current UI language. When the user picks a fixed language, use it directly; when the user picks "system default", the caller must pass the already-resolved real language.

## Rules

- Only Chinese and English are supported as generation languages.
- `zh-CN` generates a Chinese subject / body.
- `en-US` generates an English subject / body.
- When the current language is unavailable or is not Chinese, fall back to English uniformly.
- The Conventional Commit type / scope syntax stays English, e.g. `fix(git): 修复提交消息语言`.

## Data flow

- The UI reads the currently resolved `locale` through `useZCodeIntl()`.
- The Git commit message generation request passes `locale` to the service layer.
- The same request also carries the current session's recent text context; the language rule still follows `locale`, with the session context used only to understand the change intent.
- If the current session already has a file-change summary, the UI also passes `currentSessionFilePaths`; the service layer generates the commit message only from the staged/unstaged changes and diffs matching those files, so other workspace changes never pollute the subject.
- The staged/unstaged file list in the commit dialog is also filtered by the same current-session file summary; when "包含未暂存的更改" is checked, only the unstaged changes belonging to the current session files are staged and committed.
- The commit dialog's bottom action area uses a Command list to carry "提交 / 提交并推送 / 推送"; the currently selected action can be triggered by the primary shortcut plus Enter, using Command on macOS and Ctrl on Windows/Linux.
- The service layer normalizes the language and writes it into the model prompt.
- When an old caller passes no `locale`, the service layer tries the runtime Intl locale; if that is still unavailable, it uses English.

## Acceptance

- Under a Chinese UI, the generated prompt contains `Current language: Chinese`.
- Under an English UI or an unknown language, the generated prompt contains `Current language: English`.
- When the current session has a file-change summary, the generated prompt's `Changed files` / `Diff excerpts` come only from the current session files.
- When the current session has a file-change summary and "包含未暂存的更改" is checked, the commit request's paths contain only the current session files.
- After switching the selected bottom action in the commit dialog, the primary shortcut plus Enter triggers the corresponding action.
- The model output must still pass the Conventional Commit first-line validation.
