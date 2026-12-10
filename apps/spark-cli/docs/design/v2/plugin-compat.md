# Claude Plugin Compatibility

## Goal

Spark should load a bounded subset of Claude Code format plugins while keeping
Spark's runtime boundaries. The plugin ecosystem remains file-compatible with
Claude Code where possible, but Spark P0 only projects plugin-provided skills,
custom commands, MCP servers, hooks and agents into existing Spark capability
domains. Hooks from every enabled plugin, including third-party Marketplace
plugins, are injected into the runtime. Per-plugin trust is not implemented yet;
the decision lives in `canRunPluginHooks` of the adapters plugin loader.

This feature started as first-party packaged capabilities such as the iOS
Simulator and Android Emulator plugins. Claude Code Marketplace compatibility
extends the installation and discovery model, but it is still not a new arbitrary
extension runtime. High-risk Claude plugin features are recognized and diagnosed
before Spark grows a matching runtime.

See also `docs/claude-code-marketplace-plugin-compat.md` for the Marketplace
implementation plan and phased V1a/V1b/V1c scope.

Official plugins are built as workspace packages, including
`packages/browser-use-plugin`, `packages/ios-simulator-plugin`,
`packages/android-emulator-plugin`, and content-only packages such as
`packages/document-skills-plugin`, `packages/skill-creator-plugin`,
`packages/zcode-guide-plugin`, and `packages/restore-legacy-sessions-plugin`,
but runtime plugin loading does not execute from those workspace paths and does
not import plugin code into the Spark app bundle. Spark seeds first-party plugin
files into the official plugin cache under
`~/.spark/cli/plugins/cache/zcode-plugins-official/...` and executes plugin MCP
servers from that cache. Users only enable or disable each capability.

The Android Emulator plugin P0 supports macOS and Windows only. Linux hosts are
intentionally unsupported for now; `android_preflight` must report the host OS as
unsupported instead of attempting a partial setup or emulator launch.

The Android Emulator plugin treats USB devices and emulators as Android targets.
Install, launch, screenshot, log, and UI automation tools accept a `serial` for
either target kind. `android_start_emulator` is emulator-only: it starts a new
GUI Android Emulator for the selected AVD and returns the new serial. It must not
silently reuse an existing target; follow-up operations reuse an existing USB
device or emulator by passing its `serial` directly to build, install, launch,
screenshot, log, or UI automation tools. Target tools without `serial` may pick a
ready Android target, then start a GUI Android Emulator only when no target is
ready. P0 does not expose a user-configurable UI backend; UI automation uses
Android SDK `adb` and UI Automator commands.

## Marketplace classification

The catalog's optional `publisherType` (`official` or `community`) describes who
maintains a plugin within the Spark marketplace. It does not grant trust or
change installation identity, paths, or user/workspace configuration. Personal
marketplaces remain personal regardless of their self-declared publisher type.

Catalog `componentTypes` may advertise `ui` before installation. Installed UI
capability comes from validated manifest `ui.surfaces`, including when disabled;
`plugins/listUiSurfaces` continues to return only enabled entries. Store listing
`category` remains the independent usage category. See the market interaction
spec in the root `docs/plugins/` directory for presentation and scope semantics.

### Extension summary

Contract: root `docs/plugins/plugin-publishing.md` §4.2–4.3. The CLI passes the
data through and never judges compatibility; only the App knows its plugin API
version.

- Catalog `componentTypes` may advertise `extension`. The CLI passes it through
  to `availablePlugins[].componentTypes` exactly like `ui`. Like `ui`, it is
  only a catalog claim; installed capability comes from the installed manifest.
- A catalog entry may carry `extensionSummary: { engines: { zcode }, grants }`.
  The CLI reads it from the raw entry on every overview (old manifest caches
  need no migration). It keeps the entry only when `engines.zcode` is a
  non-empty string, keeps only string `grants` (default `[]`), and drops every
  other key. It does not validate the range syntax.
- Manifest synthesis for entries without `plugin.json`
  (`createManifestFromMarketplaceEntry`) removes `extensionSummary`, the same
  as the other Store Listing keys. A partial `extension` key must never become
  manifest content.
- Version skew: `sparkPluginStoreListingSchema` and the overview result are
  `.strict()`, and the calling services may be older or newer than the CLI.
  - `runtime/capabilities` declares `pluginExtensionSummary: true`.
  - `plugins/overview` accepts `includeExtensionSummary?: boolean`. Services
    send it only after they see the capability, because old CLIs reject the
    unknown key.
  - Only when the request has `includeExtensionSummary: true` does the CLI put
    the summary into `availablePlugins[].listing.extensionSummary` and
    `installedPlugins[].listing.extensionSummary`. For an installed plugin it
    is the summary of the latest catalog entry. Install, uninstall, update and
    `plugins/resolveSuggestedReference` results never carry it.

Tests: adapters (`parseEntryExtensionSummary`, manifest synthesis strips the
key), bootstrap (`componentTypes` passthrough, overview with and without the
flag, capability bit).

## Storage Layout

Spark stores plugin state under the CLI storage root:

```text
~/.spark/cli/plugins/
  installed_plugins.json
  marketplaces/
    zcode-plugins-official/
      marketplace.json
  cache/
    zcode-plugins-official/
      android-emulator/
        0.1.0/
          .zcode-plugin/plugin.json
          .claude-plugin/plugin.json
          .mcp.json
          skills/
          commands/
      ios-simulator/
        0.1.0/
          .zcode-plugin/plugin.json
          .claude-plugin/plugin.json
          .mcp.json
          skills/
          commands/
      browser-use/
        0.3.0/
          .zcode-plugin/plugin.json
          skills/
          docs/
      document-skills/
        0.1.4/
          .zcode-plugin/plugin.json
          agents/
          skills/
      skill-creator/
        0.1.0/
          .zcode-plugin/plugin.json
          skills/
      restore-legacy-sessions/
        0.1.0/
          .zcode-plugin/plugin.json
          skills/
          commands/
  data/
    android-emulator@zcode-plugins-official/
    ios-simulator@zcode-plugins-official/
    restore-legacy-sessions@zcode-plugins-official/
```

`cache` contains plugin code and static assets. It is version-scoped and can be
replaced when a plugin is updated. `data` is a persistent per-plugin directory
for MCP servers and tools. Plugin data survives cache replacement and is removed
only when the final installation is removed.

`plugins/list` reports this directory as the optional `dataPath` of each plugin
(the same `PluginMetadata.dataPath` that MCP servers and hooks receive as
`${SPARK_PLUGIN_DATA}`). The App passes it to the plugin's extension as
`ctx.extension.dataPath` (docs/plugins/extension-host.md §18.1 H6) and never
derives the path itself. The CLI does not create the directory when listing;
the extension host creates it before activation.

## Uninstall And Teardown

Uninstalling a plugin is a thorough teardown so that a later reinstall starts
clean. Removing a plugin by id (`<name>@<marketplace>`) tears down every piece of
durable state Spark created for it:

1. The plugin record in `installed_plugins.json`.
2. The version-scoped cache directory at the record's `installPath`
   (`cache/<marketplace>/<name>/<version>/`).
3. The persistent per-plugin data directory `data/<sanitized-plugin-id>/`,
   including any `generated-commands/` Spark materialized for the plugin. This is
   the "final installation is removed" case from the storage layout: data is kept
   across cache replacement on update, but uninstall deletes it.
4. The plugin's user config entries `plugins.enabledPlugins[id]` and
   `plugins.options[id]` in the user `config.json`, and the plugin's entries in
   `plugin-secrets.json` (see Sensitive Option Storage). After uninstall there is
   no stale enable flag, saved option or secret left behind.

Teardown is centralized so all entry points behave identically. The filesystem
deletions (record, cache, data) belong to the plugins adapter; the config-entry
deletion belongs to the config adapter. `bootstrap` orchestrates the two adapters
for one uninstall. No layer above the adapters touches the filesystem directly.

Component registration (skills, commands, hooks, MCP servers) is recomputed from
`installed_plugins.json` on every discovery pass, so removing the record plus its
directories de-registers the plugin's capabilities on the next session start.
There is no separate unregister step.

Uninstall is idempotent: removing a plugin id that is not installed is a no-op
that reports nothing was removed, rather than an error.

The built-in marketplace name is `zcode-plugins-official`.

Explicit installation requires the requested plugin entry in the local catalog.
If the manifest or requested entry is missing, the installer loads the registered
marketplace source once before resolving dependencies. A bundled-only official
manifest therefore loads the CDN partition on demand. Existing entries use the
cached catalog. Fetch failure preserves the previous catalog and installed records,
and propagates the source error. The install operation owns cancellation and the
existing plugin storage lock covers this preparation and the subsequent install.

External Claude Marketplace sources use `.claude-plugin/marketplace.json` as
their canonical manifest location. Spark may normalize the fetched marketplace
manifest into `~/.spark/cli/plugins/marketplaces/{marketplace}/marketplace.json`
for local bookkeeping, but add/update must read `.claude-plugin/marketplace.json`
first and only use a root `marketplace.json` fallback for local legacy data.

Startup must seed bundled official plugins before plugin discovery:

Since 2026-10-30, Protocol Agent processes do not enable the plugin startup
budget: seed and discovery run to completion, seed lock waits keep their shared
15-second budget, and the process never emits `startup/pluginsDegraded`. A cold
seed of the bundled official plugins measured about 3.0-3.1 seconds on Windows,
so a 3-second budget that includes seed degraded every first start after a
plugin version bump. The budget remains an opt-in owner option; the rest of this
section is its contract when an owner enables it. Re-enabling it in the
Protocol Agent requires moving seed out of the budget or another confirmed scope.

When enabled, the owner gives seed and discovery one shared soft budget per
in-flight batch, including admission waits. If any batch times out, the
process returns an empty plugin outcome with `plugin_startup_timeout` and stops
starting plugin scans until restart. It does not change enabled/suppressed
configuration or installed records, or scan an old cache for this fallback.
Restoring a bundled plugin after cancellation fails before changing suppression.
Existing Runtime snapshots retain their capabilities; new Runtime creation can
continue without plugin skills, commands, MCP servers or hooks.

The owner aborts further work, observes late results, and emits
`startup/pluginsDegraded` for a workspace-scoped UI warning. A directory
publication already in progress must finish or roll back before its lock is
released. The budget cannot cancel an in-flight kernel operation or guarantee
the entire App starts within the budget. Standalone management commands
without this process owner retain their existing contract.

### Android tool lookup security (0.1.1)

The Android plugin keeps the project as its MCP working directory, but that
directory is never a source of SDK tools, Java, or the Windows command interpreter.
SDK installation paths take precedence over PATH. Lookup does not execute
`where` or `which`: it enumerates absolute PATH directories, skips empty and
relative entries, and rejects both lexical paths and real paths inside the
project (including symbolic links and Windows junctions). Candidates must be
regular executable files; SDK/JDK roots must be external directories. Child
PATH entries use the same directory checks. Missing tools report an unavailable
dependency rather than falling back to a bare command name.

Java runs only through the validated JDK's absolute `bin/java` path.
Java-based SDK scripts and system Gradle also require a valid JDK before lookup,
so their own Java fallback cannot reintroduce workspace execution. Windows
batch files use the validated system directory's absolute `System32/cmd.exe`.
An explicitly requested build may still run the project's Gradle wrapper;
project scripts and host dependency discovery remain separate operations.

```text
SDK candidates → absolute PATH entries → external real path → execute
                                             ↓ invalid
                                       skip / report missing
0.1.1 bundle → versioned cache → new MCP process
                    ↓ seed failure
          Android unavailable; no older-version fallback
```

Package, manifest, Bootstrap, SEA, and MCP server versions move together to
0.1.1. Android follows the existing fail-closed cache fallback branch: a failed
update must not reactivate 0.1.0. Existing MCP processes need restarting to use
the fix. iOS behavior is outside this change.

Regression evidence covers workspace fake tools, SDK priority, relative/empty
PATH entries, external links into the workspace, SDK/JDK rejection, missing
Java, Windows interpreter selection, explicit Gradle wrapper execution, and
failed cache promotion with an older Android version present. Tests use harmless
marker files to detect execution. Native Windows validation is recorded separately
from portable path tests.

### Android Shell admission follow-up (0.1.3)

The 0.1.1 resolver still protects Android MCP tool lookup. Version 0.1.2 added a
Bash-wide direct-adb ban and mandatory MCP guidance; this also blocked legitimate
SDK executables. Version 0.1.3 removes the mandatory-MCP guidance and updates all
bundle/cache version markers so existing installations receive it. Bash now
rejects only workspace-controlled literal adb paths and pins allowed calls to
safely resolved external absolute paths. MCP device listing remains an option;
missing plugins do not disable installed SDK adb.

The enforcement and its static-parser/environment limits are defined in the
[Bash spec](tool/04-bash.md#direct-adb-execution-admission). Project builds and
scripts remain permitted under existing permissions. This change does not
inspect script bodies or confine their descendants, and does not change iOS.

The normal seeding layout is:

```text
packages/android-emulator-plugin/
  -> ~/.spark/cli/plugins/cache/zcode-plugins-official/android-emulator/0.1.1/
packages/ios-simulator-plugin/
  -> ~/.spark/cli/plugins/cache/zcode-plugins-official/ios-simulator/0.1.0/
packages/browser-use-plugin/
  -> ~/.spark/cli/plugins/cache/zcode-plugins-official/browser-use/0.3.0/
packages/document-skills-plugin/
  -> ~/.spark/cli/plugins/cache/zcode-plugins-official/document-skills/0.1.4/
packages/restore-legacy-sessions-plugin/
  -> ~/.spark/cli/plugins/cache/zcode-plugins-official/restore-legacy-sessions/0.1.0/
packages/skill-creator-plugin/
  -> ~/.spark/cli/plugins/cache/zcode-plugins-official/skill-creator/0.1.0/
packages/zcode-guide-plugin/
  -> ~/.spark/cli/plugins/cache/zcode-plugins-official/zcode-guide/0.3.0/
```

`packages/bundled-skills/` is deliberately absent from this list: it is the CLI's
built-in skill pack, not a plugin (see `skill.md`, "bundled skill pack"). It is
never seeded into the official plugin cache, never listed in the marketplace
partition, and cannot be disabled or uninstalled.

Discovery shares Skill file scans within one query, keyed by root and symbolic
link policy. Counts and component names retain their separate deduplication
rules. Missing materials preserve ENOENT/ENOTDIR without another read, and are
still revalidated before returning. Markdown reads run in batches of at most
four; the material-cache owner also caps active reads across queries at four.
Results keep their original order, and invalidation/disposal prevents queued
stale reads from starting. This does not defer session reference-catalog data.

The path checks of Discovery are held uniformly by the material reader of this query. Concurrent checks of the same path
share the result, and the Skill scan reuses the file type already obtained by the reader; the symlink rejection rule is unchanged.
The plugin root directory manifest and the already read subdirectory manifests can exclude missing standard entries, with the missing conclusion depending on the corresponding parent directory,
no longer initiating an independent check for every missing subpath. This optimization is used only when the name matching rule is determined; names equivalent by case
keep the actual path check, and a directory enumeration failure also goes back to the original check, so a permission error is not taken as missing.
Before returning, the actual file and parent directory are still re-checked; a newly added directory entry, a file change or a directory replacement invalidates this result,
reusing the existing bounded rerun. The missing conclusion is not kept independently across queries, and no persistent cache or watcher is added.

Filesystem releases compare the installed seed marker's `pluginVersion` with
the official plugin definition and check the cached manifest and required entry
paths. A matching usable version is reused without enumerating or hashing the
source tree, including after a process restart. Resource changes must bump the
plugin package, manifest, official definition and applicable packaging versions.
Same-version edits are not detected automatically, including in development;
remove the corresponding cache or bump the version to rebuild it. Invalidating
the process preparation state only rechecks this contract. Old marker hashes are
ignored for filesystem sources; new filesystem markers omit the hash.
Source files are enumerated only when rebuilding, then each file is read once
for copying. Validate the staged manifest and required paths before publication.

A definition may declare `buildIdentityPath` when its build output embeds a
per-build value that does not change the plugin version. node-repl-host uses
`dist/build-identity.json`, written by its build script, because
`dist/mcp/server.js` embeds the CUA Helper build id. Source preparation reads
only that small file and stores its contents in the marker as `buildIdentity`.
A different value, or a legacy marker without the field, rebuilds the cache like
a version change. A missing source file compares as no identity and does not
block seeding.

SEA releases embed the same files as SEA assets and extract them to the same
official cache path on first startup or when the embedded plugin hash changes.
The MCP command must point at the seeded cache directory, not the source
workspace and not a module compiled into the Spark SEA main bundle.

Seeding replaces one plugin version directory only while it holds the seed lock
for that version. It writes the new tree to a unique `<version>.tmp-*` sibling.
It moves the old target to a unique `<version>.backup-*` sibling, then renames
the temporary tree to the target, so a failed promotion can restore the old
target. A directory rename can return `EXDEV` inside one parent directory when
the old target is in a lower layer of an overlay filesystem (for example, a
container image that already contains the plugin cache). In that case, seeding
deletes the seed marker of the old target first, deletes the old target, and
then promotes the temporary tree. Because the marker goes first, an interrupted
deletion cannot leave a partial tree that looks current; the next startup seeds
it again.

A seed failure that Spark cannot complete degrades only the affected plugin:
transient errors after the retry budget, a seed lock timeout, `ENOENT` after a
concurrent writer already promoted a current tree, and `EXDEV`. Spark logs
`Official plugin cache operation degraded`, keeps a usable older cache when one
exists, and does not fail session startup or session resume. `EXDEV` is not
retried, because it does not go away on retry.

For bundled official plugins only, Spark rewrites the seeded
`.zcode-plugin/plugin.json` MCP server command at seed time. The rewritten
command launches the current Spark executable through the hidden
`__zcode-plugin-host` entrypoint and asks it to import the cached MCP server file
and call its exported `main()` function. In a SEA build this means the official
plugin MCP servers run on the SEA-embedded Node.js runtime, but each server
module is still loaded from
`~/.spark/cli/plugins/cache/zcode-plugins-official/...`.

The CLI main entry dispatches `__zcode-plugin-host` before importing the Agent
command runner or provider initialization. It retains environment sanitization,
SEA runtime tool preparation, product broker authorization, argument forwarding,
and the existing success/failure shutdown policy. Hosted server arguments are
not interpreted as Agent/provider options. Desktop Electron Node, ordinary Node
CLI and SEA use this same branch; no separate plugin execution engine is added.

This runtime host is not automatically projected to third-party plugins. Inline
and external plugins keep their manifest-provided `command` and `args`; if a
third-party plugin explicitly opts into the hidden host, it is treated like any
other local command in the existing plugin trust model.

## Plugin Identity

A plugin id is:

```text
<plugin-name>@<marketplace>
```

Session/local development plugin directories use the marketplace `inline`, for
example `ios-simulator@inline`. Official bundled plugins use
`zcode-plugins-official`.

The bundled official capabilities use these ids:

```text
android-emulator@zcode-plugins-official
browser-use@zcode-plugins-official
document-skills@zcode-plugins-official
ios-simulator@zcode-plugins-official
restore-legacy-sessions@zcode-plugins-official
skill-creator@zcode-plugins-official
zcode-guide@zcode-plugins-official
```

P0 enablement is config-driven:

```json
{
  "plugins": {
    "enabled": true,
    "dirs": ["/absolute/path/to/plugin"],
    "enabledPlugins": {
      "android-emulator@zcode-plugins-official": true,
      "ios-simulator@zcode-plugins-official": true,
      "restore-legacy-sessions@zcode-plugins-official": true
    },
    "options": {
      "android-emulator@zcode-plugins-official": {
        "default_avd": "medium_phone",
        "api_level": "35"
      },
      "ios-simulator@zcode-plugins-official": {
        "default_device": "iPhone 16"
      }
    }
  }
}
```

`dirs` are explicit local plugin roots and default to enabled for the current
configuration unless `enabledPlugins[id]` is `false`. Official cache plugins
default to disabled unless `enabledPlugins[id]` is `true`.

The built-in visualize is off by default, and on the first plugin config load the old enabled value is turned off once.
The migration-complete mark and the switch are saved in the same config file; after the user turns it on again it is no longer reset.
A read-only config or a lock failure only outputs a warning, this load continues merging with that layer treated as off, and must not block plugin queries or session assembly.
User level and project level are migrated separately, see [Visualize loading boundary](../../../../../docs/specs/visualize-cli-loading.md).

## Manifest Discovery

For a plugin root, Spark reads the first manifest that exists:

1. `.zcode-plugin/plugin.json`
2. `.claude-plugin/plugin.json`

`.zcode-plugin/plugin.json` intentionally uses the same field names as Claude
Code. P0 supports these fields:

- `name`
- `version`
- `description`
- `author`
- `license`
- `skills`
- `commands`
- `mcpServers`
- `userConfig`

The selected manifest may contain MCP configuration directly in `mcpServers`.
This is the preferred override point when `.zcode-plugin/plugin.json` needs
Spark-specific runtime wiring while `.claude-plugin/plugin.json` and `.mcp.json`
remain Claude-compatible.

Compatibility levels:

- `run`: projected into an existing Spark runtime capability.
- `install-time only`: used while installing or resolving plugin state, not as a
  runtime component.
- `diagnostic only`: recognized and reported, but not executed.
- `unsupported`: recognized when possible and reported as unsupported.

Unsupported or diagnostic-only fields are ignored with diagnostics:

- `outputStyles`
- `lspServers`
- `channels`
- `settings`
- marketplace-only metadata not needed at runtime

`agents` declarations without a discovered source file, such as object metadata
or a single-file path, do not produce runtime profiles; directory support is
defined under [Agents](#agents).

`dependencies` is install-time only for Marketplace-installed plugins. It must
not be reported through the legacy `plugin_unsupported_component` warning once
the dependency resolver is enabled.

`marketplace` and `source` are separate model dimensions. `marketplace` is part
of plugin identity (`<plugin-name>@<marketplace>`). `source` describes the local
loading source (`official`, `inline`, `cache`, or a future more specific cache
source). Do not add a `marketplace` value to `PluginSource`.

Marketplace source compatibility:

- `url`, `github`, `git`, `file`, `directory`, and `settings` are recognized.
- `github` and `git` support `ref` and `path`; the default path is
  `.claude-plugin/marketplace.json`.
- `npm`, `hostPattern`, and `pathPattern` are recognized but diagnostic-only in
  P0.

Plugin entry source compatibility:

- Relative paths (`"./plugin"`) and local directory sources are installable.
- `github`, `git`, `url`, and `git-subdir` sources are installable by cloning.
  They support `ref`, `sha`, `commit` as a `sha` fallback, and entry
  `path`/subdirectory installation because the official Claude marketplace uses
  all of those shapes.
- `npm` and `pip` are recognized and diagnosed until their installer paths are
  implemented.

Marketplace source validation is intentionally lighter than plugin validation.
It parses the marketplace manifest, validates entry shape and dependencies, and
deep-scans plugin roots that are already present in the marketplace source
directory. It must not clone every remote entry while validating a marketplace
source: the official Claude marketplace contains hundreds of entries that point
at external git repositories. Remote entry roots are fetched and deep-scanned
only during install or single-plugin validate, with marketplace source validate
returning a deferred diagnostic for those entries.

## Components

### Skills

`manifest.skills` may be a relative path or an array of relative paths. Paths
resolve inside the plugin root and become `SkillRoot` entries with
`source: "plugin"`. The existing `Skill` tool is still responsible for loading
the full `SKILL.md` body on demand.

When `skills` is explicitly declared, only the declared paths are used and the default `skills/` is not added; an empty array means no
skills are loaded. Only when the field is not declared is the existing default `skills/` used. The rules for other components such as commands are unchanged.

If each plugin skill entry has a loadable `SKILL.md` itself, only that skill is loaded and subdirectories are no longer enumerated;
otherwise one level of subdirectories is checked as a skill collection. Both strings and arrays support these two directory layouts. When other skills under a single-skill
entry need to be loaded, their paths must be declared separately. Path out-of-bounds, symlink rejection and missing-declaration diagnostics
stay in effect; counts, component details and runtime loading use the same rules, and the user-level and project-level skill scans are unchanged.

```text
Declared -> only the declared paths; not declared -> default skills/
Entry itself has SKILL.md -> load only itself
Entry itself has no SKILL.md -> scan one level of subdirectories
```

### Commands

`manifest.commands` may be a relative path or an array of relative paths. Paths
resolve inside the plugin root and become `CustomCommandRoot` entries with
`source: "plugin"`.

Claude command filenames may include `_`, `-`, `:` and nested directory
segments. Spark keeps those names stable, for example
`commands/clean_gone.md` becomes `/clean_gone`.

P0 also supports a `skills` frontmatter field in markdown commands. When a
custom command declares `skills: ios-dev` or `skills: android-dev`, prompt
expansion tells the model to load that skill before performing the command.

### Agents

Spark enumerates the default `agents/*.md` and the in-plugin-root directories declared by the manifest `agents` string or array.
The component name is taken first from the frontmatter `name`, and from the file name when missing; the discovery result also stores the actual source file `path`.
The loader reads only this path, does not rebuild the file name from the name, and does not guess files for descriptive components that lack a path.
A file read failure keeps the `agent_read_failed` diagnostic and does not look for a substitute file.

Profiles in enabled plugins are loaded into the subagent runtime as `<plugin-name>:<agent-name>`; when there is no name conflict
a bare-name alias is also provided. Components are still deduplicated by name: manifest object declarations come before files, the default directory before extra directories,
a directory declared repeatedly is scanned only once; the first-discovered entry keeps its source. An object declaration provides only a description, and with no source file path
it is not loaded. Directories continue to use in-plugin-root path validation; the component name is not used as path input. The source path is used only inside the CLI,
and external component details still project only the name and description.

The frontmatter `permissionMode` of a plugin profile can only tighten the child session's permissions, with the same rule for official and third-party plugins:
the child session takes the stricter of the parent session mode and the declared mode (from strict to loose: plan, build, edit, guarded, yolo).
So `bypassPermissions` and `dontAsk` do not take effect; `auto` is not yet implemented, does not take part in the comparison, and is handled as inherit.
The loader keeps the declared value and marks the profile with `permissionModeRestrictOnly`, and core compares it when deriving a child session.
For the rules and the threat boundary see [Project config trust boundary](../../../../../docs/security/deep-link-project-trust-boundary.md).

### MCP

Spark loads MCP server config from both:

1. plugin `.mcp.json`
2. `manifest.mcpServers`

`manifest.mcpServers` may be either an inline object or a relative path to an
MCP config file. It is valid inside `.zcode-plugin/plugin.json`, for example:

```json
{
  "name": "ios-simulator",
  "mcpServers": {
    "ios-simulator": {
      "command": "node",
      "args": ["${SPARK_PLUGIN_ROOT}/dist/mcp/server.js"],
      "cwd": "${SPARK_PROJECT_DIR}"
    }
  }
}
```

Manifest `mcpServers` wins on server-name collisions. That means a plugin can
keep a Claude-compatible `.mcp.json` for Claude Code and put a Spark-specific
MCP command in `.zcode-plugin/plugin.json`.

A `.mcp.json` file may use Claude's wrapper shape:

```json
{
  "mcpServers": {
    "ios-simulator": {
      "command": "node",
      "args": ["${CLAUDE_PLUGIN_ROOT}/dist/mcp/server.js"]
    }
  }
}
```

A plugin MCP server runs once per session by default. Official plugins
(`zcode-plugins-official`) may declare `"isolation": "workspace"` to share one
process among all sessions of a workspace; such a server must keep its own state
apart per session using the host's `_meta.session_id` (the document viewer
plugins do, see `docs/plugins/2026-10-15-office-viewer-builtin-panels-spec.md`
§8 in the repository root). Spark ignores `isolation` on other plugins.

If a server has `command` but no `type`, Spark infers `type: "stdio"`.
Server names are normalized for model-visible tool names by replacing
non-identifier characters with underscores. A server named `ios-simulator`
therefore exposes tools such as `mcp__ios_simulator__ios_preflight`; a server
named `android-emulator` exposes tools such as
`mcp__android_emulator__android_preflight`.

## Variable Expansion

### External user configuration compatibility

The plugin loader normalizes external `userConfig` entries before they reach runtime
or protocol metadata. Unknown extension fields (for example `options`) are stripped
from the in-memory projection; source and installed manifest files are not rewritten.
Supported fields retain the shared protocol's type validation, including `sensitive`.
An invalid known field rejects only that plugin and emits `plugin_manifest_invalid`
with its plugin ID. Other plugins remain discoverable. App/Agent response schemas
remain strict.

Plugin component config may reference:

```text
${CLAUDE_PLUGIN_ROOT}
${CLAUDE_PLUGIN_DATA}
${CLAUDE_PROJECT_DIR}
${SPARK_PLUGIN_ROOT}
${SPARK_PLUGIN_DATA}
${SPARK_PROJECT_DIR}
${user_config.KEY}
${GITHUB_TOKEN}
${TOKEN_PLAN_API_TOKEN}
${SPARK_SOME_ENV}
```

Claude and Spark variable names are synonyms. MCP secret sinks (`stdio.env`,
HTTP/SSE `headers`, and OAuth `clientSecret`) expand conventional process
environment variable names such as `GITHUB_TOKEN` and `TOKEN_PLAN_API_TOKEN`.
Missing referenced values disable only the affected MCP server and produce a
`plugin_variable_missing` diagnostic instead of forwarding the unresolved
placeholder.

Arbitrary process environment variables are intentionally not expanded in
model-visible or process-list-visible fields such as `command`, `args`, `cwd`,
`url`, OAuth `clientId`, or OAuth `scope`. Existing `ZCODE_*` runtime wiring
variables remain available in those fields for backward compatibility.

`userConfig` defaults are used when no explicit trusted plugin option exists. Repository
`plugins.options` values are ignored; explicit workspace settings come from the host user's
private options file. Sensitive
`userConfig` values follow the same sink boundary: options marked `sensitive`
may only be expanded in MCP secret sinks.

## Sensitive Option Storage

> Status: implemented (extension host P2d, user decision). For the overall design see
> [Extension host](../../../../../docs/plugins/extension-host.md) §14, §16.7.
> Code: `adapters/src/config/plugin-secrets.adapter.ts` (file I/O and schema),
> `bootstrap/src/plugin-secrets.ts` (overlay, save and cleanup rules).

### Current state and problems

Sensitive values (`userConfig[key].sensitive === true`) and ordinary values are written together in plaintext in
`plugins.options[id]`: the user layer is `~/.spark/cli/config.json`, and the workspace layer is
`<workspace>/.spark/config.json` (of `bootstrap/src/plugins.ts`
`resolvePluginConfigPath`）。

- The workspace config can go into Git, and the token would be committed.
- The user config is often copied, pasted and synced, and the token goes out with it.
- When `plugins/list` projects, sensitive values are already filtered (`bootstrap/src/zcode-protocol/plugins.ts`),
  but the file itself is still plaintext.

### Design

Sensitive values and all workspace options are stored in the same private file. Ordinary values of the user scope are still written to the user `config.json`.
`plugins.options` in the project `config.json` does not take part in the runtime merge: a plugin can expand these values into executable paths,
arguments, environment variables or request addresses, and the identity of an installed plugin must not turn repo input into user authorization.

- Path: `<cli storage root>/plugin-secrets.json`, that is the default
  `~/.spark/cli/plugin-secrets.json`. The CLI of a remote workspace is on the remote host and uses its own file.
  The file is always a sibling of the plugin storage directory `plugins/`: when the caller overrides the plugin storage directory (tests, embedding),
  the file is placed in the parent directory of the overridden directory.
- Write: `atomicWritePrivateTextFile` (0600), read-modify-write inside `withFileLock`.
  Windows has no POSIX permission bits, the file stays in the user directory, and permissions follow the ACL of the user directory.
- Shape (validated by the zod schema):

```json
{
  "version": 1,
  "user": { "<pluginId>": { "<key>": "<value>" } },
  "workspaces": {
    "<workspace root>": { "<pluginId>": { "<key>": "<value>" } }
  }
}
```

- `<workspace root>` is the absolute path of the directory where the workspace config lives, that is the baseDir of the project config file
  (`<dir>/.spark/config.json` and `<dir>/zcode.json` are both `<dir>`). The comparison rule is the same as
  `normalizePluginConfigPathForComparison`; when writing, the key stores the normalized path.
- The read layers correspond one to one with `config.json`: the user layer is read with the user config (not read when the user config is skipped);
  each discovered project config file is a workspace layer, and its baseDir is used to find the entry in the private file.
  A configure of the workspace scope always writes `<workspace>/.spark/config.json` (leaving at least one empty
  `options[id]`), so saved workspace private options always have a discoverable layer; an empty entry serves only as a discovery anchor,
  and provides no value to the runtime.

Rules:

| Operation | Sensitive keys | Ordinary keys |
| ------------------------------ | --------------------------------------------------------------------- | ----------------------------------------------- |
| configure (write value) | Written to the private file of the matching scope; only migrates the old plaintext sensitive values of the user config | user writes the user `config.json`; workspace writes the private file |
| configure (`clearOptionKeys`) | Deleted from both the private file and `config.json` | Same as left |
| read (runtime and projection) | user private values take priority over the old user config values; workspace reads only private values. The scope priority is unchanged | user reads the user config; workspace reads only private values |
| reset | user deletes the plugin config; workspace only restores enable/disable inheritance and keeps the options | Unchanged |
| uninstall | Deletes this plugin's entries under `user` and all `workspaces` | Unchanged |

- **No migration at startup**. Old plaintext values in the user config can still be read; the next time the user saves this plugin's settings, the sensitive keys are migrated into the
  private file. Old values of the project config are all ignored, and are not migrated in when saving other keys; the user must re-enter and save them.
  When the workspace saves, all old plaintext options of this plugin are cleaned, so old repo values are not mistaken as still valid.
- Whether a key is sensitive is decided by the `userConfig` of the current manifest. After the manifest changes a key to sensitive, the old plaintext value in the user config can still be read,
  and is migrated on the next save.
- "Next save" for old value migration means only any non-`dryRun` configure of this plugin in the user scope: all old plaintext keys in the user
  `config.json` that are sensitive per the current manifest are moved away, including keys this request did not carry. Reason:
  the UI does not send sensitive values back, so a request that saves only ordinary keys carries no stored secret to begin with; if only the keys in the request were migrated, the old plaintext would
  stay in the file forever. Keys in `clearOptionKeys` are not migrated, and are deleted from both places directly.
- Write order: write the private file first, then change `config.json`. When the second step fails both places have a value, reads follow the private file,
  and the next save deletes the old one; there is no intermediate state where neither place has it.
- Projection: `optionSources` of `plugins/list` also lists the keys in the private file (scope marks as before), so the settings page's
  scope marks and the "Clear" button are not affected by migration; `configuredOptions` still filters sensitive values.
- Startup resolution and MCP dynamic reload share the private option merge rules. The dynamic loader watches the creation, update and deletion of the same private file,
  and overlays user/project values only by the loaded config layers; it must not leave the settings page's effective values in the display layer. When corrupted the private override is cleared,
  old execution arguments are not reused, and it does not fall back to repo options.
- Private file corrupted (JSON or schema mismatch): after `backupCorruptFile` backs it up it is treated as an empty file, and the diagnostic
  `plugin_secrets_unreadable` is emitted (`severity: error`, with the file path, without any value). The affected
  MCP server reports `plugin_variable_missing` by the existing rules. Other read errors (for example permissions) on the read path
  are likewise treated as empty and emit the same diagnostic, but are not backed up; on the write path they are thrown up and the unreadable file is not overwritten.
  The corrupted file is replaced with valid content on the next write (the backup is kept).
- Only the plugin id and key names appear in logs, diagnostics and error messages, never values.

### App reads extension settings

The `settings` capability of the extension host needs this plugin's sensitive values (user decision: only this plugin's own).
`plugins/list` keeps filtering sensitive values, and a read-only method is added:

- `plugins/readUserOptions`, with params `{ pluginId }`, returning `{ values: Record<string, string | number | boolean> }`.
- The values are the effective values of the user layer: the manifest defaults, overlaid with the user-layer options (including sensitive values). The workspace layer is not included:
  extensions recognize only user-level enablement (extension host spec §13).
- A plugin that is not installed returns `-32602` (invalid params), with `data.code` being `plugin_not_found`; an old CLI returns
  method-not-found, the App treats it as "not supported", and the extension gets only non-sensitive values.
- "Installed" means the plugin appears in the plugin discovery result of the user view (inline, official and cache all count).
  An installed but disabled plugin returns values as usual. The only parameter is `pluginId` (strict), with no workspace:
  extensions are global, and the user layer is unrelated to the workspace.
- For the App only, not in tools visible to the model, and not in debug logs.
- The App side holds it only inside the Window Host process: it is not attached to `ISparkAgentService` (that service's whole channel is exposed through RPC to the
  desktop Renderer and phone remote control), and is taken out by `getPluginUserOptionsReader(services)` of `packages/services/src/node.ts`,
  and handed to the extension gateway as a dependency; the gateway hands it only the values of the caller's own plugin. No RPC channel can reach this reader.
- Handled on receipt, not queued behind the serial request queue (the same group as `plugins/list`).

### Tests (write tests before implementing)

1. configure a sensitive key: the value goes into the private file, the file permission is 0600 (non-Windows), and `config.json` does not have the key.
2. Old plaintext: sensitive values already in `config.json` can be read by the runtime; after the next configure they are moved into the private file and deleted from
   `config.json`.
3. Runtime expansion: `${user_config.KEY}` reads the private file's value in the MCP secret sink; non-sink fields
   are still rejected.
4. workspace scope: sensitive values are stored in the private file by workspace root, and `<workspace>/.spark/config.json`
   does not have them; nested workspaces still take the innermost first.
5. `plugins/list` still filters sensitive values; `plugins/readUserOptions` returns the user-layer effective values including sensitive values.
6. uninstall and reset clear the matching entries in the private file.
7. Private file corrupted: back up, treat as empty, and emit a diagnostic without values.

## Composer Mention Items

> Status: implemented (extension host P2c). For the overall design see
> [Extension host](../../../../../docs/plugins/extension-host.md) §16.6.
> Code: `bootstrap/src/zcode-protocol/plugin-mention-items.ts`; the wire format is in
> `packages/shared/src/zcode-protocol/plugin-host-queries/contract.ts`。

The `tool` target of the manifest `slots["composer.mention"]` is executed by the CLI. The Window Host reads the manifest and validates entries,
and the CLI is only responsible for calling the tool in the session and validating the result. The CLI does not parse `slots`.

- Method: `plugins/mentionItems`, with params `{ sessionId, pluginId, tool, query }` (strict),
  returning `{ items }`. `tool` is the raw tool name on the plugin's MCP server (not the
  `mcp__...` name visible to the model). `query` can be an empty string, at most 1000 characters.
- Executed only on a session in memory: it does not start or resume a session, and does not create a new MCP connection. When the session is not in memory ->
  `-32004` (`zcodeProtocolErrorCodes.sessionUnavailable`). A draft uses the App's warm-up session.
- The plugin identity is taken from the plugin catalog frozen when the session was created (`getPluginReferenceCatalog()`). When the plugin is not in the
  catalog, not enabled, or conflicts with a same-name plugin (`conflictingPluginIds` non-empty) ->
  `plugin_mention_plugin_unavailable`。
- Finding the tool: by this plugin's MCP server names in the catalog (sorted), query the session tools/list in turn and take the first server that has the
  `tool`. None has it -> `plugin_mention_tool_not_found`. If the tool visibility does not include `app`
  (tools given only to the model) -> `plugin_mention_tool_not_app_visible`.
- Call: it goes through the same path as `mcp/uiCallTool` of the MCP App page, the session facade's
  `callMcpToolForUi(server, tool, { query })`: tool schema validation -> PreToolUse hook -> permission rules /
  approval (`ToolExecutor.authorizeAppTool`) -> connection generation recheck -> the session's existing MCP port's
  `callTool` (`runtimeScope: "main"`, with the session's trace). No separate host call path that bypasses approval is opened.
  The parameters are fixed as `{ query }`; when the server is not yet connected it is handled as a call failure. The timeout follows that server's MCP settings,
  and the CLI adds none. No transcript row is produced.
- Approval: MCP tools are always `needsApproval`. The first time the session calls this tool, an approval may pop up in that session, and
  the request waits until the user responds (no separate timeout); after the user picks "Always allow", later calls in the same session no longer ask.
  A deny rule, user rejection or hook rejection (the authorization chain throws `permission_denied`, or `permission_escalation`) ->
  `plugin_mention_tool_denied`. The PreToolUse hook runs on every query.
- Result: `isError: true` or the call throwing another error -> `plugin_mention_tool_failed`.
  `structuredContent.items` is validated by a strict schema, and a mismatch -> `plugin_mention_result_invalid`:

| Field | Rule |
| ------------- | ------------------------- |
| `items` | Array, at most 50 items |
| `id` | Required, 1-200 characters |
| `label` | Required, 1-120 characters |
| `description` | Optional, at most 500 characters |
| `icon` | Optional, 1-100 characters |
| `insertText` | Required, 1-4000 characters |
| Other fields | Rejected (the item object is strict) |

- Error shape: `ProtocolRequestError`, with `data.code` being the stable codes above. Reference-type errors
  (`plugin_unavailable`, `tool_not_found`, `tool_not_app_visible`) use `-32602`; execution-type errors
  (`tool_denied`, `tool_failed`, `result_invalid`) use `-32000`. The error message contains only the plugin id, server name,
  tool name and schema path, and not the query, the rejection reason or the content returned by the tool.
- No cancellation is designed. The App sends an incrementing `seq` with each query and adopts only the latest result; an expired request still runs to completion
  (a request waiting for approval also keeps waiting as usual, and returns by the result after the response).
- Handled on receipt, not queued behind the serial request queue (the same group as `plugins/list`).
- Logging: one `debug` per call (plugin id, tool name, server name, duration, item count or error code), and the query
  and result are not logged. Reason: keystroke-level frequency, so by the root rule it goes to `debug`.
- An old CLI returns method-not-found, and the App does not show this group.

Tests (write tests before implementing):

1. Session not in memory -> `-32004`, and no tool is called.
2. Plugin not in the catalog, not enabled, or name conflict -> `plugin_mention_plugin_unavailable`.
3. Tool does not exist -> `plugin_mention_tool_not_found`; tool only for the model ->
   `plugin_mention_tool_not_app_visible`; in neither case is the tool called.
4. Normal: called with `{ query }` on the plugin's own server, returning the validated `items`.
5. `isError`, call throws -> `plugin_mention_tool_failed`.
6. More than 50 items, an over-long `insertText`, unknown fields, missing `structuredContent` ->
   `plugin_mention_result_invalid`, and the error does not contain the content returned by the tool.
7. Authorization chain rejects -> `plugin_mention_tool_denied`, and the error does not contain the rejection reason.
8. While waiting for approval the request does not return; after approval it returns by the result.
9. facade `callMcpToolForUi`: run the authorization chain first and then call the tool with the approved input; when the authorization chain rejects the tool is not called.

## Trust And Side Effects

Plugin loading itself only reads local files. Starting an MCP server remains a
side effect and goes through the existing MCP trust and permission system.

P0 policy:

- Explicit local plugin dirs are trusted for the current configuration.
- Official cache plugins are loaded only when enabled in config.
- Only bundled official cache plugins are automatically rewritten to the
  internal Spark/SEA plugin host.
- Project-discovered plugin dirs (`plugins.dirs` in project config) are pending
  until the user trusts each one in Settings; see
  `docs/plugins/workspace-plugin-dir-trust.md` in the repository root.
- Hook files from every enabled cache plugin, including non-official
  third-party Marketplace plugins, are injected into the runtime. Per-plugin
  trust is not implemented; see `canRunPluginHooks`.

## CLI Surface

P0 CLI commands:

```text
spark plugins list
spark plugins enable <plugin-id-or-name>
spark plugins disable <plugin-id-or-name>
spark plugins uninstall <plugin-id-or-name> [--force]
```

If a bare name matches exactly one discovered plugin, enable/disable/uninstall
resolves it to that plugin id. Ambiguous names require the full
`<name>@<marketplace>` id.

`uninstall` performs a thorough teardown (see "Uninstall And Teardown"). It is
destructive, so it confirms before acting:

- On an interactive TTY without `--force`, it prints the plugin id and prompts
  `Uninstall <plugin-id>? [y/N]`. Only an affirmative answer proceeds.
- When stdin is not a TTY (pipes, CI) and `--force` is absent, it refuses with a
  non-zero exit and a message telling the caller to pass `--force`. It never
  uninstalls silently in a non-interactive context.
- `--force` skips the prompt in every context, which is the scriptable path.

Uninstall removes only the explicitly named plugin. It does not cascade into
dependency plugins that were installed as part of that plugin's dependency
closure; an orphaned dependency stays installed until it is uninstalled by id.

## TUI Surface

The TUI exposes plugin enablement through the local slash command `/plugins`.
Submitting `/plugins` or `/plugins list` opens a composer selection panel with
one row per discovered plugin. Rows show the current enabled state, plugin id,
source, version, and projected skill/command/MCP counts.

Pressing Enter on a row toggles that plugin by dispatching either
`/plugins enable <plugin-id>` or `/plugins disable <plugin-id>`. The handler
writes only `plugins.enabledPlugins` in the user config and returns a refreshed
selection panel. The current session does not hot-reload plugin-provided skills,
commands, or MCP servers; the changed capability set is picked up by the next
session startup.

`/plugins uninstall <plugin-id-or-name>` performs the same thorough teardown as
the CLI. Because the slash handler is stateless and cannot run an interactive
prompt, it gates the destructive action on an explicit `--force` token:
`/plugins uninstall <plugin> --force`. Without `--force` it returns a
confirmation message describing what will be removed and does not mutate
anything. The marketplace-installed list in the settings UI exposes the same
operation through an Uninstall control with a confirmation dialog.

## Implementation Notes

- `contracts` defines plugin metadata, diagnostics, config, and resolver output.
- `adapters` owns filesystem discovery, manifest parsing, path validation,
  variable expansion, and plugin data directory creation.
- `bootstrap` resolves plugins once per app/session startup and merges component
  roots into existing skill, command, and MCP configuration. It also exposes a
  plugin management facade for local CLI/TUI commands to list plugins and update
  user-configured enablement.
- Official plugin seeding is data-driven from the bundled plugin definition
  list. Adding another official plugin requires a workspace package with a
  `.zcode-plugin/plugin.json`, SEA asset inclusion through the same official
  plugin manifest, Electron/remote asset staging entries, and service-side
  default-enabled mirrors when the plugin is content-only and default-enabled.
  Runtime-backed plugins must also include a Node-built `dist/mcp/server.js`.
  Content-only plugins may omit the MCP runtime. `browser-use` is runtime-backed and must keep
  `dist/mcp/server.js`, `scripts/browser-client.mjs`, both shipped skills, and effective docs in all official
  plugin asset allowlists. Filesystem/SEA seed, Desktop prepare, and production/development remote deployment
  treat these as required assets rather than optional copied files, so an incomplete Browser Use package is
  rejected or redeployed before a session can load it.
- `core` does not import plugin loader code and continues to see normal skills,
  custom commands, and MCP tools.

## Tests

Minimum P0 coverage:

- Prefers `.zcode-plugin/plugin.json` over `.claude-plugin/plugin.json`.
- Loads local plugin `skills`, `commands`, and `.mcp.json`.
- Infers stdio MCP type when `command` is present.
- Expands Claude and Spark plugin variables.
- Expands arbitrary process environment variables only in MCP secret sinks.
- Keeps arbitrary process environment placeholders unresolved in command,
  argument, working-directory, URL, and non-secret OAuth fields.
- Uses `userConfig` defaults and explicit config options.
- Disables only the affected MCP server when variable expansion fails.
- Ignores hooks with diagnostics.
- Seeds iOS Simulator and Android Emulator as disabled official plugins, then
  projects their skills, commands, MCP servers, user config defaults, and hidden
  plugin host command only after each id is enabled.
- Seeds default-enabled official plugins into CLI SEA, Electron desktop bundle, and remote agent resource layouts.
  Browser Use is runtime-backed and must include and validate `dist/mcp/server.js`,
  `scripts/browser-client.mjs`, `docs/`, and both `skills/`; Document Skills, Skill Creator, and Spark Guide
  remain content-only.
- CLI list/enable/disable preserves unrelated config.
- CLI uninstall removes the installed record, cache directory, per-plugin data
  directory, and the plugin's `enabledPlugins`/`options` config entries while
  preserving unrelated config; it refuses without `--force` on a non-TTY and is a
  no-op for an unknown plugin id.
- TUI `/plugins` opens a selection panel and toggles plugin enablement.
- TUI `/plugins uninstall` requires `--force` and otherwise returns a
  confirmation message without mutating state.

## Plugin Creator local development marketplace

The bundled plugin-creator follows the local development lifecycle in [the creator spec](../../../../../docs/plugin-creator.md#local-dev-marketplace-loop). It prepares source files and a dev marketplace catalog in the selected workspace, then guides the user to add the market, install/update the plugin and try it through the existing UI. A global CLI or Node installation is not a prerequisite. Registration and installation remain owned by the existing plugin services and Host User inventory; project scope is not a separate installation namespace. No new plugin tool, protocol or installation registry is introduced.
