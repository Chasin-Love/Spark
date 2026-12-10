# Built-in plugin: zcode-guide (usage and self-diagnosis guide)

> Spec v2 · 2026-07-01 · based on staging branch source verified by testing

## Goals

Provide an official plugin `zcode-guide` that is **built into the package and enabled by default**, whose skill set lets **the agent and the user**:

1. Correctly configure Spark's five kinds of extension resources: MCP, commands, skills, hooks, plugins.
2. When the configuration goes wrong, locate the problem **category by category** (localization) and **self-repair** it.

Final goal: **from the skills of this plugin alone, the agent can diagnose and repair configuration problems by itself**, not depending on external docs, with all actions landing on executable `zcode` subcommands and explicit config file edits.

## Why make it a built-in default-enabled plugin

- Like `skill-creator` / `document-skills` it is a **pure content** plugin (only `skills/`, no MCP, no system dependency), so it can safely be `defaultEnabled: true`, ready to use out of the box.
- It reuses the existing official plugin seed chain: on first start the plugin in the bundle is materialized to `<storageRoot>/cache/zcode-plugins-official/<name>/<version>/`, and the official marketplace.json is written.
- The user can disable it on the plugin management page (a built-in plugin can only be disabled, not uninstalled).

## Registration change points (only two manual lists)

| File | Change | Effect |
|---|---|---|
| `apps/spark-cli/packages/bootstrap/src/app/official-plugin-definitions.ts` | Add an `OFFICIAL_PLUGIN_DEFINITIONS` entry, `defaultEnabled: true` | Runtime seed + automatically enters `DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS`, and both readers (CLI `resolveSparkPlugins`, app startup `resolveStartupPlugins`) enable it by default |
| `apps/spark-cli/packages/cli/scripts/sea-official-plugin-assets.mjs` | Add an `officialSeaPlugins` entry, `requiresRuntime: false` | Packed into the SEA single executable; `requiresRuntime:false` skips the `dist/mcp/server.js` check |

The other readers (the `bundled-plugins.ts` seed, `writeOfficialMarketplace`, the recoverable built-in list of `getSparkPluginsOverview`, the plugin root injection of skills/commands) are all derived automatically from `OFFICIAL_PLUGIN_DEFINITIONS`, and need no change.

> ⚠️ A built-in plugin has multiple read entries. Default enabling depends on the `officialPluginsEnabledByDefault` set being passed through by **every** discovery entry. Historically `resolveStartupPlugins` once missed passing it (commit c0120fa), so `zcode plugins list` showed it enabled but `/skill <name>` in a session reported not found. Acceptance must run both the CLI list **and** a real session.

## Plugin directory structure

```
apps/spark-cli/packages/zcode-guide-plugin/
├── .zcode-plugin/plugin.json      # manifest: name=zcode-guide, skills="skills"
├── package.json                   # @spark/zcode-guide-plugin (the SEA script reads it by packageName)
├── README.md
└── skills/
    ├── zcode-configuration-guide/SKILL.md   # overview: locations/priority of the five resources + routing to the diagnosing skills
    ├── diagnosing-mcp/SKILL.md
    ├── diagnosing-skills/SKILL.md
    ├── diagnosing-commands/SKILL.md
    ├── diagnosing-hooks/SKILL.md
    └── diagnosing-plugins/SKILL.md
```

## Skill design

> The skill body is for **users and external agents**, written in **formal, professional English**, and **contains no source-internal references** (no `file:line`, function names, commit numbers or internal registration flows). What is kept is what users really need: CLI commands, config file paths, priority and merge rules, diagnostic codes. This spec and the code comments were originally written in Chinese.

### zcode-configuration-guide (overview)
A single overview table of the **location, scope, priority and merge rules** of the five resources, plus selection advice on "where should I configure it"; at the end each kind of problem is routed to the corresponding `diagnosing-*` skill.

### diagnosing-* (five diagnosing skills)
A unified structure, each directly executable:
1. **Config location and priority**: the exact file paths and override order read at the user/project levels for each kind of resource.
2. **Check commands**: structured diagnostic entries such as `zcode <plugins|skills|commands> list --json` / `inspect --json` (the skeleton of self-repair).
3. **Common pitfall table**: symptom → root cause → code detection point → repair action.
4. **Localization flow**: ordered commands + file checks, converging to one clear repair action.
5. **Self-repair actions**: the exact edit or command for each pitfall.

## Key facts (aligned with the source, correcting old docs)

- **The user's main config is `~/.spark/cli/config.json`** (not `~/.spark/config.json`). The project config is `<repo>/.spark/config.json` or `<repo>/zcode.json`.
- **MCP `.agents/mcp.json` difference (CLI vs client)**: the `apps/spark-cli` CLI runtime does not read `.agents/mcp.json`; but **the desktop client does** (`AGENTS_MCP_DESCRIPTOR` in `packages/desktop/src/main/mcpUserDirectory/index.ts`), as a fallback of the same scope (read only when the `.spark` of that scope has no MCP server, with the top-level `mcpServers` as key), and feeds it to the running session. The skill targets the client, so it is written per client behavior. Project-level MCP is **untrusted** by default, is not connected automatically, and needs `/mcp connect`. The MCP override order is `cli > env > user > project > system` (user overrides project).
- **MCP has no headless subcommand**: `/mcp` and `/mcp connect` are TUI interactive commands, with no `--json`. The closest structured view is `zcode plugins list --json` (listing only plugin MCP names, without connection state).
- **skills/commands discovery order**: explicit → user `.spark` → user `.agents` → project `.spark` (from cwd up to the git root) → project `.agents` → enabled plugins. Skills take the **path** as identity, and at load time **the first same-name one wins**; commands are deduplicated by **normalized command name**, **first come first served**, and the loser is recorded as `custom_command_duplicate_name`.
- **Nested command names are joined with `:`**: `review/code.md` → `/review:code` (not `/review/code`). The command name regex is `^[a-z0-9][a-z0-9_:-]{0,63}$`.
- **Diagnostics are hidden by default**: `zcode commands|skills|plugins list` in human mode needs `--verbose` to print diagnostics; `--json` always includes them.
- **The hooks trust gate has been removed** (commit bfde6ff44): `canRunPluginHooks` is now always `true`, and third-party plugin hooks **also run**. The old statement "only official ones run / third-party ones are diagnostics only" is outdated; `marketplace.ts` still has a leftover misleading `plugin_unsupported_component` warning. Hooks in config files need an explicit `hooks.enabled=true`; when any plugin hook exists the runner is forcibly enabled.
- **hooks event names** (exactly 7): `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PermissionRequest`, `PostToolUse`, `PostToolUseFailure`, `Stop`. `matcher` is a **case-sensitive regex**, matching the tool name for tool events (including aliases `Task→Agent`, `Write|Edit→ApplyPatch`). The `timeout` of `command` is in **seconds**, the `timeoutMs` of `process` is in **milliseconds**; the `async` field is currently a runtime no-op.
- **The git proxy only recognizes `SPARK_HTTP_PROXY`** (not a bare `http_proxy`): check this first when a marketplace clone fails.
- The disabled state is persisted at `plugins.enabledPlugins[id]` in `~/.spark/cli/config.json`; a built-in "uninstall" writes `plugins.suppressedBuiltins`; disabling a skill/command by path uses `skill["/abs/SKILL.md"].enable=false`.

## Acceptance

- `pnpm typecheck` + `pnpm lint` pass.
- `zcode plugins list --json` shows `zcode-guide` with `enabled:true`.
- In a real session (not only the CLI) skills such as `/skill diagnosing-mcp` can be loaded.
