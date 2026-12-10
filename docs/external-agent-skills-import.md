# External Agent Skills Import

## Goal

The settings page's 「技能」 (Skills) supports one-click import from external Agents' local skill directories into Spark. The first phase imports only Skills, not MCP servers, plugins, commands or model providers.

## Source Scope

The import entry automatically scans these local sources:

- Claude Code: user-level `~/.claude/skills` and workspace-level `<workspace>/.claude/skills`
- Codex CLI: user-level `~/.codex/skills` and workspace-level `<workspace>/.codex/skills`
- OpenCode: user-level `~/.config/opencode/skills` and workspace-level `<workspace>/.opencode/skills`
- OpenClaw: user-level `~/.openclaw/skills` and workspace-level `<workspace>/skills`
- Augment: user-level `~/.augment/skills` and workspace-level `<workspace>/.augment/skills`
- Continue: user-level `~/.continue/skills` and workspace-level `<workspace>/.continue/skills`
- Goose: user-level `~/.config/goose/skills` and workspace-level `<workspace>/.goose/skills`
- Qwen Code: user-level `~/.qwen/skills` and workspace-level `<workspace>/.qwen/skills`
- Qoder: user-level `~/.qoder/skills` and workspace-level `<workspace>/.qoder/skills`
- Qoder CN: user-level `~/.qoder-cn/skills` and workspace-level `<workspace>/.qoder/skills`
- Windsurf: user-level `~/.codeium/windsurf/skills` and workspace-level `<workspace>/.windsurf/skills`
- Trae: user-level `~/.trae/skills` and workspace-level `<workspace>/.trae/skills`
- Trae CN: user-level `~/.trae-cn/skills` and workspace-level `<workspace>/.trae/skills`
- Kiro CLI: user-level `~/.kiro/skills` and workspace-level `<workspace>/.kiro/skills`
- Roo Code: user-level `~/.roo/skills` and workspace-level `<workspace>/.roo/skills`
- CodeBuddy: user-level `~/.codebuddy/skills` and workspace-level `<workspace>/.codebuddy/skills`

Gemini is not supported.

## Import Policy

- Only skill directories containing `SKILL.md` are processed.
- The import target is chosen by the user in the import button's dropdown menu:
  - `Global` writes to `~/.spark/skills/<skill-dir>/`.
  - `Project` writes to `<workspace>/.spark/skills/<skill-dir>/`.
- The import method is switched by the user at the bottom of the dialog:
  - `软链` (Symlink): create a symbolic link in the target directory pointing to the source skill directory; the default option; directory links on Windows use `junction`.
  - `直接复制` (Direct Copy): copy the entire skill directory into the target directory.
- With no workspace open, the `Project` target is not selectable.
- User-level sources are still scanned and imported with no workspace open; workspace-level sources only participate when a `workspacePath` exists.
- Skip when a same-name target directory already exists, or a skill with the same `name` already exists in the target Spark skills directory; existing Spark skills are never overwritten.
- Symlink mode only applies to newly imported skills; if the target directory already exists as a plain copied directory, it is not auto-replaced with a symlink and is still skipped as "target directory exists".
- Import results are aggregated per source as `importedCount` / `skippedCount` / `failedCount`.
- After the import completes, the skill list refreshes so new skills appear on the settings page immediately.

## UI Behavior

- The 「技能」 (Skills) settings page shows an import icon button next to the New button.
- Clicking opens the import dialog, which scans and lists importable skill sources by default.
- The dialog borrows the onboarding wizard's rounding, spacing and workspace-panel style, but keeps a single-column structure; the title row's right side keeps the scope Select and a refresh button, with no title description copy. The scope Select shows no extra label, only the current `Global` / `Project` value. The current view uses a two-level source tree: the first level shows the Agent and scan path, the second level shows that path's skill list, collapsed by default; clicking the arrow or the source text expands it to confirm skill details. Both scopes are always selectable; when the current scope has no sources, the list area shows an empty state.
- The user can check skills individually at the second level, which only shows importable skills; already-imported skills, ones whose target directory exists, or ones with an existing same-name skill are filtered out and not shown in the import list. If the `SKILL.md` frontmatter has a `version`, a version badge shows right after the skill name, with no path shown. The first-level checkbox selects/deselects all importable skills under that source and shows an indeterminate state when partially selected.
- The top of the list provides a select-all/deselect-all checkbox control for the current scope, acting only on importable skills within the current `Global` / `Project` scope and not affecting the other scope's selection state. After opening the dialog or rescanning, it stays on `Global` by default, but neither `Global` nor `Project` sources are checked by default - the user must select explicitly.
- The import button is a split button: the left side processes the selected skills per the current target and import method on click, and the right dropdown only switches the import target without triggering an import; existing Spark skills with the same name or same `name` keep being skipped, never overwritten. The bottom dropdown switches between `直接复制` (Direct Copy) and `软链` (Symlink), and the exclamation icon next to it explains the current import method's effect via tooltip on hover.
- The import-completion page de-emphasizes the top statistics and shows the skills involved this time; each skill shows a status icon, name and optional version, no file path, with skipped items' concrete reasons shown through an icon hint.
- An empty scan result keeps the dialog open with a "no importable skills for now" notice, avoiding the user thinking the button is broken.

## Compatibility and Boundaries

- `settings-sync` continues to host the import state machine; this feature adds the `skills` category and external Agent sources, but does not change onboarding's default `providers` visible scope.
- The import dialog does not scan user-level or project-level `.agents/skills`, because the ordinary skill list already reads back `.agents` skill directories directly; import only copies other external Agent sources into the Spark skills directory.
- When the workspace skill list walks upward from the current directory to the worktree root, every level merges `.spark/skills` and `.agents/skills`, consistent with the Agent runtime's default roots; a level's `.agents/skills` must not be skipped wholesale just because `.spark/skills` at that level already has skills. When two roots resolve to the same realpath, only one copy is kept; same-name skills at different paths are still kept as separate installed items; the deprecated `.spark/cli/skills` and `.claude/skills` do not participate in discovery.
- The user-level skill list reads both `~/.spark/skills` and `~/.agents/skills`, avoiding a situation where importing one global skill hides the remaining external Agent global skills from the settings page; if a skill under `.agents` was already copied to `.spark/skills` by same directory name or same `name`, the list prefers the `.spark` copy to avoid duplicates.
- The Agent runtime and the settings page must use consistent semantics for `SKILL.md` frontmatter: `description` supports YAML single-line scalars, `>` folded blocks and `|` literal blocks. Common hand-written skills in `~/.agents/skills` use `description: >` for multi-line trigger descriptions; the parser must not read only the top-level `description: >` literal value and drop the indented lines, otherwise the settings page shows the full description while the Agent-injected skills manifest keeps only the `>`.
- A remote workspace only uses filesystem paths accessible to the current host process; identity-isolation semantics still pass `workspaceIdentity`, and path execution still uses `workspacePath`.
- Direct Copy mode does not reference external directories, avoiding later external-Agent deletion or modification affecting Spark; Symlink mode keeps pointing at the external directory, suiting users who want to follow external Agent skill changes.

## Verification

- Cover missing directories, empty directories, same-name skip, user-level import and workspace-level import.
- Cover both `.spark/skills` and `.agents/skills` existing at the same workspace level being discovered, while `.spark/cli/skills` and `.claude/skills` stay ignored.
- Cover `description: >` / `description: |` multi-line frontmatter in `.agents/skills`, ensuring the Agent runtime's discovery result matches the settings page.
- The UI covers the import button, the dialog source list and the post-import refresh.
- Must run `pnpm typecheck` and `pnpm lint`.
