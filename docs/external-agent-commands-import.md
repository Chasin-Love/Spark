# External Agent Commands Import

## Goal

The Settings "Commands" page supports one-click import from external agents' local commands directories into Spark. The interaction matches the "Skills" import and only handles command files; skills, MCP servers, and plugins are not imported.

## Source scope

The import entry automatically scans these local sources:

- Claude Code: user-level `~/.claude/commands` and workspace-level `<workspace>/.claude/commands`
- Codex CLI: user-level `~/.codex/commands` and workspace-level `<workspace>/.codex/commands`
- OpenCode: user-level `~/.config/opencode/commands` and workspace-level `<workspace>/.opencode/commands`
- OpenClaw: user-level `~/.openclaw/commands` and workspace-level `<workspace>/commands`
- Augment: user-level `~/.augment/commands` and workspace-level `<workspace>/.augment/commands`
- Continue: user-level `~/.continue/commands` and workspace-level `<workspace>/.continue/commands`
- Goose: user-level `~/.config/goose/commands` and workspace-level `<workspace>/.goose/commands`
- Qwen Code: user-level `~/.qwen/commands` and workspace-level `<workspace>/.qwen/commands`
- Qoder: user-level `~/.qoder/commands` and workspace-level `<workspace>/.qoder/commands`
- Qoder CN: user-level `~/.qoder-cn/commands` and workspace-level `<workspace>/.qoder/commands`
- Windsurf: user-level `~/.codeium/windsurf/commands` and workspace-level `<workspace>/.windsurf/commands`
- Trae: user-level `~/.trae/commands` and workspace-level `<workspace>/.trae/commands`
- Kiro CLI: user-level `~/.kiro/commands` and workspace-level `<workspace>/.kiro/commands`
- Roo Code: user-level `~/.roo/commands` and workspace-level `<workspace>/.roo/commands`
- CodeBuddy: user-level `~/.codebuddy/commands` and workspace-level `<workspace>/.codebuddy/commands`

Gemini is not supported, and user-level or project-level `.agents/commands` is not scanned, because the command list already reads back the `.agents` commands directory directly.

## Import strategy

- Only `.md` command files are handled; hidden directories and hidden files are skipped.
- The import target is chosen by the user in the import button's dropdown menu:
  - `Global` writes to `~/.spark/commands/`.
  - `Project` writes to `<workspace>/.spark/commands/`.
- The import keeps the command file's hierarchy relative to the source root, so `review/code.md` still imports as `review/code.md`.
- The import modes match the skills import:
  - `Symlink`: create a symbolic link at the target path pointing to the source command file; the default option.
  - `Direct copy`: copy the command file to the target path.
- When no workspace is open, the `Project` target is unavailable.
- When a same-named target file exists, or the target Spark commands already contain the same slash command name, the item is skipped; existing Spark commands are never overwritten.
- After opening the dialog or rescanning, the view defaults to `Global`, but neither `Global` nor `Project` sources are pre-checked; the user must select them explicitly.

## UI behavior

- The "Commands" settings page shows an import icon button next to the create button.
- The dialog structure, scope Select, refresh button, two-layer source tree, select-all/deselect-all, import-target split button, import-mode dropdown, and completion result list all match the skills import.
- The second layer shows command names, derived from the slash command converted from the command file's relative path, such as `/review/code`.
- The import completion page lists the commands involved; each item shows a status icon and the command name, not the file path.

## Compatibility and boundaries

- `settings-sync` gains a `commands` category; the command source table is maintained independently, not derived from the `skills` source table; resource scanning, deduplication, and import are also independent from skills.
- A remote workspace only uses filesystem paths accessible to the current host process; identity isolation semantics still pass `workspaceIdentity`, and path execution still uses `workspacePath`.
- Direct-copy mode does not reference external directories; symlink mode keeps pointing at the external command files, suiting users who want to follow external agent command changes.

## Verification

- Cover missing directories, empty directories, same-name skipping, user-level import, workspace-level import, and both copy/symlink modes.
- The UI covers the import button, the dialog source list, and the post-import refresh.
- `pnpm typecheck` and `pnpm lint` must run.
