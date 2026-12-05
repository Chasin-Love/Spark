# CLI `zcode plugins` Subcommands

> Status: phase one MR1 (subcommand surface). Phase two MR2 will add `--plugin-dir` session-level plugin loading.

## Background and Goals

The outer layer wants to evaluate plugins automatically in Docker containers in headless mode (built-in + the full spark official marketplace, real models).
Evaluation orchestration, task design, scoring, and credential injection all live in the outer layer; the CLI core only needs to guarantee that "the image can install all the plugins,
each run can select plugins, and results are machine-readable". The stream-json event surface and the headless permission mode (yolo by default) are already sufficient;
this round only adds the `zcode plugins` subcommand tree; the commands support plugin install, enable/disable, update, and query, and the acceptance scripts use the public command contract.

## Command Surface

| Subcommand | Behavior | Landing point |
|---|---|---|
| `list [--json] [--available]` | Lists loaded plugins (built-in + installed); `--available` appends the marketplace catalog | `listZCodePlugins` / `getZCodePluginsOverview` |
| `install <plugin>[@marketplace] [-s <scope>]` | A bare name installs only when it uniquely matches across all marketplaces; multiple same-name hits error and require `@marketplace` | `installZCodeMarketplacePlugin` |
| `uninstall <plugin> [-s <scope>] [--keep-data] [--force]` | `--keep-data` only deletes the install cache and keeps `data/<plugin-id>`; non-TTY without `--force` refuses to run | `uninstallZCodeMarketplacePlugin` (new `keepData`) |
| `enable <plugin> [-s <scope>]` / `disable [plugin] [-a\|--all] [-s <scope>]` | `--all` disables currently enabled plugins one by one; `--all` cannot be combined with a plugin name or `--scope` | `setZCodePluginEnabled` |
| `update <plugin> [-s <scope>]` | Refreshes the owning marketplace catalog first, then reinstalls the same entry; keeps installedAt and user switches | new `updateZCodeMarketplacePlugin` |
| `validate <path>` | Read-only validation of a local plugin directory / plugin.json / marketplace directory / marketplace.json | new `validateZCodePluginPath` → adapters `validateLocalPluginPath` |
| `marketplace add <source> [--scope] [--sparse <path>]` | `--sparse` is repeatable, effective only for git/github sources (reuses the existing `sparsePaths`) | `addZCodePluginMarketplace` (new `sparsePaths`) |
| `marketplace list [--json]` / `remove <name>` / `update [name]` | List, remove, refresh known marketplaces | `getZCodePluginsOverview` / `removeZCodePluginMarketplace` / `updateZCodePluginMarketplace` |
| Alias `zcode plugin ...` | Singular-form alias, same behavior as `zcode plugins` | `run.ts` |

## JSON Output Contract

Fields follow spark's existing naming; the structure is:

- `list --json` outputs an **array** by default (no more `{cwd, diagnostics, plugins}` wrapper); each entry carries an extra
  `diagnostics` array, holding only the diagnostics whose `pluginId` belongs to it.
- `list --available --json` outputs `{ installed, available, diagnostics }`.
- The JSON of `install` / `update` / `validate` / `marketplace update` all carry `ok` and `diagnostics`;
  any `severity: "error"` diagnostic means `ok: false` and exit code 1.

## Parameter and Behavior Notes

| Item | spark behavior | Reason |
|---|---|---|
| scope values | `user` / `project` (project maps to the internal `workspace`); `local` errors directly | spark has no local settings layer |
| `uninstall --force` | A non-interactive terminal without `--force` refuses to uninstall | spark's existing safety valve, kept |
| `marketplace add --scope` / `uninstall -s` | Only validates spelling, does not change behavior | known marketplaces / install records are both Host User inventory |
| `marketplace add --sparse` | No variadic support; repeat `--sparse a --sparse b` | the global parser is strict `parseArgs` |
| `list --json` entry fields | spark's existing fields + `diagnostics` | does not break existing consumers |

## Implementation Notes

- Subcommand flags (`--available`, `-s/--scope`, `-a/--all`, `--keep-data`, `--sparse`) are registered in `run.ts`'s
  strict global parser, collected into `PluginsCommandFlags` and passed through, without affecting other commands.
- `plugins-command.ts` uses a `BOOTSTRAP_EXPORTS` table to map CLI dependency names to bootstrap export names: tests inject fakes by dependency name,
  and production lazily loads bootstrap by export name.
- `update` adds no new adapter capability: `cacheMarketplacePlugin` overwrites an existing record in place and keeps `installedAt`,
  and `enablePluginsByDefaultInFileConfig` only fills defaults for ids not explicitly declared, so an update does not flip user switches.

## Typical Outer-Layer Evaluation Usage

```bash
# Image build stage: install the full official marketplace
spark plugins marketplace update
spark plugins list --available --json | jq -r '.available[] | select(.installed==false) | .id' \
  | xargs -n1 spark plugins install

# Each task container: enable only the plugin under evaluation
spark plugins disable --all
spark plugins enable <plugin-id>
spark --prompt "<task>" --output-format stream-json
```

## Verification

- Unit tests: `apps/spark-cli/packages/cli/tests/plugins-command.test.ts` (subcommand routing, scope mapping,
  `--all` mutual exclusion, `--keep-data` passthrough, JSON shape, the `plugin` alias, and flag collection).
- Real smoke (2026-09-14, isolated `HOME`/`SPARK_DATA_BASE_DIR`/`SPARK_STORAGE_DIR`, ZAPI GLM-5.3-Highspeed):
  `marketplace list` → `marketplace update zcode-plugins-official` (8 → 27 entries) → `list --available --json`
  → `install lark-cli` → `plugin disable --all` → `enable lark-cli` → `update lark-cli`（already up to date）
  → `--prompt` asks to load lark-cli's setup skill; `tool.updated` appears in stream-json with `toolName: "Skill"`,
  `skill: "lark-cli:setup"`, and the turn completes normally → after `uninstall lark-cli --keep-data --force`, `data/lark-cli@…` remains,
  the cache record is removed → `validate` returns 0 / 0 / 1 for a bundled plugin directory, a plugin.json file, and a nonexistent path respectively.
- Smoke pitfall: the headless default model only reads `config.defaultModelSelection` in `~/.spark/v2/provider_config.json`,
  and must carry `options.reasoningLevel`, otherwise it silently falls back to the first model of the first provider.
