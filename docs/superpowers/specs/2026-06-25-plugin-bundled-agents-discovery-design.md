# Plugin Agent discovery (plugin-bundled agents discovery) - design

Date: 2026-06-25
Branch: feature-harness-improve

## 2026-07-18 Runtime names and UI resource projection boundary

Later implementation made agents of enabled plugins enter the runtime list. One plugin agent file always corresponds to one canonical resource,
whose canonical name is `<plugin-name>:<agent-name>`; when the bare name is unique among built-in, user, workspace and other plugins,
the runtime may also offer a compatibility alias `<agent-name>`.

These two names are invocation entries of the same file, not two installed resources, so the list contract must distinguish them:

- `AgentsListResult.agents` is the runtime invocation projection and may contain both the canonical name and the unique bare-name alias.
- `AgentsListResult.pluginAgents` is the plugin resource projection, returning only the canonical name, one entry per agent file.
- Settings > Subagents must use `pluginAgents` to show plugin resources; it must not treat the runtime aliases in `agents` again
  as plugin resource rows.
- Plugin details keep using `pluginAgents` to attribute components by the real `path`.

This boundary keeps bare-name invocation compatibility while fixing the identity leak where "installing one plugin agent makes the settings page show two entries".
This section overrides the historical constraints in the original design below, "does not enter the runtime" and "`agents` semantics unchanged".

## 2026-09-09 Todo103: official cache and plugin override follow-up

- Add discovery of the official cache with no install record, honoring install record first, explicit disable/uninstall suppression first, and valid manifest version selection.
- Default-enabled IDs are unified in the shared marketplace contract, and Node-only directory scanning goes in the shared Node entry; "each copies a third one" below is a historical plan and is no longer a basis for adding cross-domain concrete implementation dependencies.
- A plugin agent may save user model/reasoning overrides by stable ID; the canonical name and the bare name load the same override, and the plugin file is not rewritten.
  Storage, offline migration, cold start and effective selection semantics follow `docs/subagents-built-in-model-overrides.md` G04-B.

## Background and problem

After a plugin is installed, the plugin package (the installed directory looks like `<storageRoot>/cache/<marketplace>/<plugin>/<version>/`) may contain sibling component directories such as `commands/`, `hooks/`, `skills/` and `agents/`.

Commit `41bb6b7af` (`fix(plugins): include installed marketplace resources`) already made `skillsService` and `commandsService` **scan in place** the `skills/` and `commands/` subdirectories of each installed plugin package, showing them grouped by owning plugin in the plugin management UI.

But **the `agents/` directory is not scanned by any code**. As a result:

- The `AgentsListResult.pluginAgents` field returned by `subagentsService.list()` is **hardcoded to `[]`** (`subagentsService.ts:338`).
- The "Agents" group in the plugin management UI is always empty, even if the plugin package carries agents.

Goal: make `subagentsService.list()` scan the `agents/` directory of installed plugin packages, populate the canonical
`pluginAgents` resource projection, and generate non-conflicting invocation names for the runtime.

## Scope (aligned with the user)

- **Do**: discovery + plugin management UI display + runtime invocation projection of canonical names / unique bare names.
- **Do not**: physically copy files to `~/.spark/agents`; use in-place scanning, so uninstalling removes them, with no duplicate-name/stale-copy problem.

## Key architecture facts (exploration conclusions)

- **The UI is already ready**, no change needed:
  - `PluginsSection.tsx:114` already reads `agentsResult.value.pluginAgents`.
  - `pluginManagedResourceGroups.ts:74-78` already attributes an agent to a plugin by "`agent.source === "plugin"` and `agent.path` falls under `plugin.rootPath`".
  - `InstalledPluginManagement.tsx:46,54` already has the color and i18n key of the "agent" group (`settings.plugins.detail.component.agent` = "Agents", present in both zh/en).
- **The contract is already ready**, no change needed:
  - The `AgentSummary.source` type is already `"user" | "plugin"` (`packages/shared/src/subagents-types.ts:3`).
  - The `AgentsListResult.pluginAgents` field already exists (same file `:28`).
- **The only gap**: nobody scans the plugin package's `agents/` directory and populates `pluginAgents`.
- **The project style is "each copies its own"**: `skillsService` and `commandsService` each copied an identical set of plugin discovery helpers (`PluginRootCandidate`, `readPluginConfigFromConfig`, `resolvePluginStorageRoot`, `scanOfficialPluginCacheRoots`, `readPluginManifest`/`findPluginManifestPath`, `parsePathList`, `resolveInside`, `DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS`, the `ZCODE_*_MARKETPLACE` constants), **and only `readInstalledPluginRoots` (`packages/services/src/plugins/installedPluginRoots.ts`) is a shared module**. Agents follow suit: copy the same discovery logic inside `subagentsService.ts`, swapping the component directory from `skills`/`commands` to `agents`.
- `subagentsService.ts` already has reusable agent parsing primitives: `collectAgentMarkdownPaths(rootPath)` (supports the three layouts `<name>.md`, `<name>/agent.md`, `<name>/index.md`) and `readAgentFrontmatter(content)` (parses name/description/color/model/tools/systemPrompt, compatible with CRLF and Chinese colons).

## Approach

Change only one source file + tests.

### 1. `packages/services/src/subagents/subagentsService.ts`

**(a) Copy the plugin discovery helpers** (aligned with the private implementations of `skillsService.ts` / `commandsService.ts`):

- `readCliConfigFile()`, `readPluginConfigFromConfig(config)` -- read the plugin config from the CLI config (`enabled`, `dirs`, `storageDir`, `enabledPlugins`).
- `resolvePluginStorageRoot(storageDir)`, `resolveConfigPath(path)` -- resolve the plugin storage root.
- `scanOfficialPluginCacheRoots(pluginStorageRoot)` -- scan the `<plugin>/<version>` directories under the official marketplace cache.
- `readPluginManifest(rootPath)` / `findPluginManifestPath(rootPath)` -- compatible with the three manifests `.zcode-plugin/plugin.json`, `.claude-plugin/plugin.json`, `.codex-plugin/plugin.json`, falling back by the same priority; the manifest must yield the `name` and `agents` fields.
- `parsePathList(value)`, `resolveInside(rootPath, rawPath)` -- parse the manifest's `agents` field into a path list and prevent directory escape (an absolute path or `..` going out of bounds returns `null`).
- The constants `DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS`, `SPARK_OFFICIAL_PLUGIN_MARKETPLACE`, `SPARK_INLINE_PLUGIN_MARKETPLACE`.
- Reuse the existing shared module `readInstalledPluginRoots(pluginStorageRoot)` (reads `installed_plugins.json`).

> Implementation note: these helpers already exist in two copies in skills/commands; this time, following the project's established style, a third copy goes into subagents, without extracting a shared module along the way (avoiding unrelated refactoring). The shape of `PluginManifestSummary` in this file is `{ name: string; agents?: unknown }`.

**(b) Add `resolvePluginAgentRoots({ manifest, rootPath })`** (aligned with `resolvePluginSkillRoots`):

- Resolve `manifest.agents` into a root directory list via `parsePathList` + `resolveInside`.
- If the `agents` field is not declared (`manifest.agents === undefined`) and the default directory `<rootPath>/agents` exists, fall back to that default directory (consistent with skills' `<rootPath>/skills` fallback).

**(c) Add `discoverPluginAgents()`** (aligned with `resolvePluginSkillRootDescriptors`):

1. Read the plugin config; `enabled === false` returns `[]` directly.
2. Assemble candidate plugin roots: inline (`config.dirs`) + official cache (`scanOfficialPluginCacheRoots`) + installed (`readInstalledPluginRoots`).
3. For each candidate read the manifest and dedupe by `<name>@<marketplace>`; judge enablement by `config.enabledPlugins[pluginId] ?? (defaultEnabled || DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS.has(pluginId))`, skipping those not enabled.
4. For each agent root directory of an enabled plugin, reuse `collectAgentMarkdownPaths` + `readAgentFrontmatter` to parse out an `AgentSummary`:
   - `source: "plugin"`
   - `scope: "user"`
   - `path`: the real absolute path of the agent markdown (the UI attributes it to the plugin rootPath by this, **it must be a real path under the plugin root**)
   - `id`: `plugin:<plugin name>:<agent name>` (distinct from the user agent's `user:<name>`, avoiding id collisions)
   - `name` / `description` / `systemPrompt` / `color` / `model` / `tools`: taken from the frontmatter
   - `enabled: true`
5. When reading a single agent fails, ignore that entry (aligned with the user agent's fault tolerance).

**(d) Modify `list()`**:

- Call `discoverPluginAgents()` after the existing `discoverUserAgents(...)`.
- The canonical name always enters `agents` and `pluginAgents`; the bare name enters `agents` only when there is no conflict.
- `pluginAgents` returns only canonical resources, one per file, and must not contain runtime bare-name aliases.
- User, workspace and built-in agents take the bare name first; on conflict keep the plugin canonical name and emit a diagnostic.
- Settings > Subagents merges the non-plugin `agents` with the canonical `pluginAgents`, avoiding duplicate alias display.

### 2. `packages/services/test/subagentsService.test.ts`

Refer to the fixture style of `packages/services/test/skillsService.test.ts` (use a temporary HOME, write `installed_plugins.json`, write `.zcode-plugin/plugin.json` or `.claude-plugin/plugin.json`):

- **Discover an installed plugin's agent**: build an installed plugin carrying `agents/foo.md` (with frontmatter) + `installed_plugins.json`, assert `list().pluginAgents` contains that agent, with `source === "plugin"`, `path` pointing at that file, and `name`/`description` from the frontmatter.
- **Resource/runtime projection separation**: assert `list().agents` contains both the canonical name and the unique bare name, while
  `list().pluginAgents` contains only the canonical name for the same file.
- **No duplicates in the settings page**: when the service returns the two projections above, Settings > Subagents renders only one canonical plugin resource row.
- **A disabled plugin produces nothing**: when the plugin is `false` in `enabledPlugins`, `pluginAgents` does not contain its agent.
- **Manifest explicitly declares the agents path**: the manifest writes `"agents": "custom-agents"`, assert that `custom-agents/` is scanned rather than the default `agents/`.
- **User agent first**: the user directory and the plugin package each have an agent of the same name, assert the name in the result comes from the user (`source === "user"`) and the plugin's same-name one is skipped.
- **Default directory fallback**: it can be discovered when the manifest does not declare the `agents` field but an `agents/` directory exists.

## Error handling

- Config missing / `installed_plugins.json` absent / unreadable: reuse the existing helpers' `try/catch` fallback, return empty, do not throw.
- Reading or parsing a single agent markdown fails: ignore that entry, not affecting other agents.
- Directory escape (the manifest's `agents` path goes out of bounds): `resolveInside` returns `null` and that path is dropped.

## Out of scope (YAGNI)

- Do not change the agent file format or the subagent execution protocol.
- Do not change i18n or extend the `AgentSummary` / `AgentsListResult` contracts.
- Do not physically copy to `~/.spark/agents`.
- Do not extract the plugin discovery helpers into a shared module (keep the same "each copies its own" style as skills/commands).

## Verification

Before the change is complete, run `npm run lint` and `npm test` (covering at least the subagents tests of `packages/services`).
