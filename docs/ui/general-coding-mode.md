# General mode and coding mode (M1)

## Goals and scope

General mode reduces technical information in non-coding tasks; coding mode keeps the full development entries. This phase only changes display and entries, not models, system prompts, tool permissions, Agent execution capability or historical data. M2's artifact display and reply style and M3's file manager are out of scope.

Unifying filename clicks to open file content is out of scope: today a filename carrying a patch still opens the single-file Diff, otherwise the file; it is not the workspace "审查" (review) tab. Hiding the review create entry must not be miswritten as disabling all Diffs.

## Product behavior

The toggle options in the settings page and avatar menu are uniformly ordered "coding mode → general mode"; with no saved preference the default is coding mode, and existing user choices are kept.

| scenario           | general mode                                                                 | coding mode                      |
| ------------------ | ---------------------------------------------------------------------------- | -------------------------------- |
| command execution, run groups | keep summary, run/failure status; hide commands, output, expand and raw error hover tips | show and expand details per existing rules |
| file edits, change groups | keep file summary and file entries; hide expand, inline Diff, add/remove line counts | keep change details              |
| conversation state, turn changes | hide the Git environment area and turn change summary          | keep Git and change info         |
| thinking           | keep raw thinking content, including code blocks; reuse existing collapse/expand behavior | keep the raw display text        |
| formal reply code  | fixed wrapping, wrap toggle hidden, copy kept                                | honor and keep the user's wrap preference |
| auto context compaction | use the "优化对话" (optimize conversation) wording                  | keep the context compaction wording |
| top external open-with | file manager only                                                        | installed editors, terminal and file manager |
| review, terminal create | hide related entries in the start card, new menu, command palette and recently closed; hide the bottom terminal create button | keep the original entries        |
| already-open panels | review and terminal tabs and the bottom terminal keep showing, switching, using and closing, the active tab unchanged | same as left                     |

The external open-with mode filter only covers the top "open" button and follows the existing SSH/WSL/Docker availability limits. Mode changes never overwrite saved external app preferences. The file-link context menu in answers and the left sidebar file tree context menu both keep the full set of usable external apps, unfiltered by general/coding mode.

Other tools like Read/Search/Browser/MCP are not uniformly simplified. Manual compaction wording stays as-is. Switching modes never deletes or rewrites raw tool results, thinking text or code wrap settings.

## State ownership and migration

```text
settings page / avatar menu
    -> SparkStore.setInterfaceMode
        -> localStorage: forge-interface-mode
        -> state:interfaceMode broadcast -> other windows' setters (echo suppressed)
        -> shared UI display / create entries

useAppPanels / taskSidePaneMemory -> open tabs, selection, collapse state (mode never rewrites)
Terminal / TerminalSession      -> terminal sessions, PTY (mode never closes)
CLI/runtime -> raw events and task state (mode takes no part)
```

- Values are `general` / `coding`. Unset or unknown defaults to `coding`, old `concise` migrates to `general`, old `professional` unifies to `coding`.
- Desktop and Web share the UI; Desktop's preference syncs through the existing broadcast, Web may use the existing no-op broadcast. No new server-side preference or task config is introduced.
- workspace identity still uses `workspaceIdentity?.trim() || workspacePath`. Mode switching changes no remote connection, owner or task scope.
- The Desktop continuous and phone Web replayable paths keep their existing boundaries, adding no restore message or runtime state.
- A standalone Dev instance's settings service follows explicit `SPARK_DESKTOP_HOME_DIR`; when unset, the HOME / USERPROFILE / homedir fallback stays, avoiding appearance operations writing to another instance.

## Pre-submit coverage

Acceptance cases and coverage status are in [通用/编程模式验证 (general/coding mode verification)](../testing/general-coding-mode-verification.md). Only actually executed verification is declared; pending E2E does not mean CI or Docker suite admission.
