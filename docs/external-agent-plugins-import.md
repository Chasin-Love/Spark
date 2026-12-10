# External Agent Plugins Import

## Goal

The settings page's 插件管理 (Plugin Management) supports one-click import into Spark from external Agents' local plugins directories. The interaction matches the 技能 (Skills) and 命令 (Commands) imports, while the business directories, scan rules, target writes, and dedup logic are maintained independently.

## Source scope

The import entry automatically scans these local sources:

- Claude Code: user-level `~/.claude/plugins` and workspace-level `<workspace>/.claude/plugins`
- Codex CLI: user-level `~/.codex/plugins` and workspace-level `<workspace>/.codex/plugins`
- OpenCode: user-level `~/.config/opencode/plugins` and workspace-level `<workspace>/.opencode/plugins`
- OpenClaw: user-level `~/.openclaw/plugins` and workspace-level `<workspace>/plugins`
- Augment: user-level `~/.augment/plugins` and workspace-level `<workspace>/.augment/plugins`
- Continue: user-level `~/.continue/plugins` and workspace-level `<workspace>/.continue/plugins`
- Goose: user-level `~/.config/goose/plugins` and workspace-level `<workspace>/.goose/plugins`
- Qwen Code: user-level `~/.qwen/plugins` and workspace-level `<workspace>/.qwen/plugins`
- Qoder: user-level `~/.qoder/plugins` and workspace-level `<workspace>/.qoder/plugins`
- Qoder CN: user-level `~/.qoder-cn/plugins` and workspace-level `<workspace>/.qoder/plugins`
- Windsurf: user-level `~/.codeium/windsurf/plugins` and workspace-level `<workspace>/.windsurf/plugins`
- Trae: user-level `~/.trae/plugins` and workspace-level `<workspace>/.trae/plugins`
- Kiro CLI: user-level `~/.kiro/plugins` and workspace-level `<workspace>/.kiro/plugins`
- Roo Code: user-level `~/.roo/plugins` and workspace-level `<workspace>/.roo/plugins`
- CodeBuddy: user-level `~/.codebuddy/plugins` and workspace-level `<workspace>/.codebuddy/plugins`

Gemini is not supported, and user-level or project-level `.agents/plugins` is not scanned either.

## Recognition rules

- A plugin candidate is a directory containing a manifest.
- Manifest priority:
  1. `.forge-plugin/plugin.json`
  2. `.claude-plugin/plugin.json`
  3. `.codex-plugin/plugin.json`
- The manifest must be a JSON object, and `name` a non-empty string; when `version` cannot be read, it is not shown.
- Scan depth checks only one level of plugin directories under the source root, without recursively scanning resource directories inside plugins.

## Import policy

- The import target is chosen by the user in the import button's dropdown menu:
  - `Global` writes to `~/.spark/plugins/<plugin-dir>/` and appends that absolute path to `plugins.dirs` in `~/.spark/cli/config.json`.
  - `Project` writes to `<workspace>/.spark/plugins/<plugin-dir>/` and appends that absolute path to `plugins.dirs` in `<workspace>/.spark/config.json`.
- The import methods match Skills and Commands:
  - `软链` (Symlink): create a symbolic link at the target path pointing at the source plugin directory; the default option.
  - `直接复制` (Copy directly): copy the plugin directory to the target path.
- With no workspace open, the `Project` target is not selectable.
- When a target directory with the same name already exists, or the target configuration already contains the same plugin id (`<manifest.name>@inline`), the plugin is skipped without overwriting the existing one.
- Opening the dialog or rescanning defaults to `Global`, but neither `Global` nor `Project` sources are pre-checked; the user must select explicitly.

## UI behavior

- The 插件管理 (Plugin Management) settings page shows an import icon button next to the refresh button.
- The dialog structure, scope Select, refresh button, two-level source tree, select-all/clear-all, import-target split button, import-method dropdown, and completion result list all match the Skills and Commands imports.
- The second level shows plugin names; when the manifest has a `version`, a version badge is shown right after the plugin name.
- The import completion page lists the plugins involved this time; each item shows a status icon and the plugin name, not file paths.

## Compatibility and boundaries

- `settings-sync` gains a `plugins` category, with the plugin source table maintained independently, not derived from the `skills` or `commands` source tables; resource scanning, dedup, and import are also independent.
- A remote workspace uses only filesystem paths accessible to the current host process; identity-isolation semantics still pass `workspaceIdentity`, and path execution still uses `workspacePath`.
- Copy-directly mode does not reference external directories; symlink mode keeps pointing at the external plugin directory, suiting users who want to follow external Agent plugin changes.
- The Spark runtime reads imported inline plugins via `plugins.dirs`; the import feature does not write to the official marketplace cache.

## Verification

- Cover missing directories, empty directories, same-name skips, user-level import, workspace-level import, and copy/symlink modes.
- Cover both `.forge-plugin/plugin.json` and `.claude-plugin/plugin.json` manifests.
- UI coverage: the import button, the dialog source list, and refresh after import completion.
- Must run `pnpm typecheck` and `pnpm lint`.
