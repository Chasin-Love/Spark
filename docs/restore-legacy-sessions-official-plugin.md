# Restore Legacy Sessions Official Plugin

## Background

The old Spark's session snapshots live in `~/.spark/v2/sessions`. The migration capability has been verified as a local skill: it can list old agents, workspaces and conversations, and restore selected historical conversations into the new Spark's task index and CLI session DB.

To avoid exposing the high-risk local migration capability in default sessions, that skill is wrapped as an official plugin, off by default. Only after the user explicitly enables it do new sessions see the migration skill and commands.

## Plugin Identity

- Plugin name: `restore-legacy-sessions`
- Plugin id: `restore-legacy-sessions@zcode-plugins-official`
- Version: `0.1.0`
- Type: official bundled plugin
- Default state: disabled

This plugin is not added to `DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS`, so like `ios-simulator` / `android-emulator`, its capabilities are injected only after the user explicitly enables it.

## Contents

The plugin package lives at:

```text
apps/spark-cli/packages/restore-legacy-sessions-plugin/
```

It contains:

```text
.zcode-plugin/plugin.json
README.md
package.json
skills/restore-legacy-sessions/SKILL.md
skills/restore-legacy-sessions/scripts/scan-legacy-sessions.mjs
skills/restore-legacy-sessions/scripts/restore-conversation.mjs
commands/restore-legacy-sessions.md
```

This is a skill-only / command-only plugin: it declares no `mcpServers` and starts no long-running MCP server. The migration scripts are executed by the agent on demand through local Node.js.

## Behavior boundaries

- The default source directory is `~/.spark/v2/sessions`.
- `--legacy-dir <path>` overrides the default source only when the user explicitly asks to read another directory.
- The destination stays:
  - `~/.spark/v2/tasks-index.sqlite`
  - `~/.spark/cli/db/db.sqlite`
- A timestamped backup must be created before restoring.
- A restored legacy session's provider is fixed to `glm`.
- Neither `migration_source` nor `meta_json.migrationSource` is written.
- The old runtime is not started.
- User follow-up messages in existing new tasks are not rewritten.

## How to enable

CLI：

```sh
spark plugins enable restore-legacy-sessions
```

Inside a session:

```text
/plugins enable restore-legacy-sessions
```

The change takes effect for new sessions. Once enabled, you can use:

```text
/restore-legacy-sessions
```

Or directly request `$restore-legacy-sessions`.

## Packaging

The official plugin seed logic must discover this plugin in source runs, the Electron packaged layout and the SEA runtime alike.

- `apps/spark-cli/packages/bootstrap/src/app/official-plugin-definitions.ts` registers the official plugin root candidates.
- `apps/spark-cli/packages/cli/scripts/sea-official-plugin-assets.mjs` registers the SEA asset, `requiresRuntime: false`.
- Because there is no MCP runtime, the seed stage does not need to rewrite `.zcode-plugin/plugin.json`.

## Verification

- `zcode plugins list` shows `restore-legacy-sessions@zcode-plugins-official`, disabled by default.
- The disabled state injects no skill roots or command roots.
- After enabling, `skillCount = 1` and `commandRootCount = 1`.
- The SEA asset manifest contains `skills/restore-legacy-sessions/SKILL.md`, the two scripts and `commands/restore-legacy-sessions.md`.
- `pnpm typecheck`
- `pnpm lint`
