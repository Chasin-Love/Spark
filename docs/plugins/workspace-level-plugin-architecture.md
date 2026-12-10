# Workspace-level Plugin Architecture

> Status: Accepted architecture; V1 implementation and local pending E2E evidence recorded; mobile remains focused integration only and formal admission is pending
> Date: 2026-08-19
> Decision: Adopt the User/Workspace two-level configuration shape; no Local scope, and adopt Spark's already-confirmed open Plugin security policy
> Target: Desktop local, SSH/WSL/Docker workspace Agent Host, mobile `/remote` shared-host attachment

## 1. Final decision

Workspace-level Plugin supports per-project enablement and user-explicitly-saved project options. Repository files decide only enablement; runtime options are decided by user config and Host-private project config. Only two scopes are supported:

```text
User       ~/.spark/cli/config.json + the user entries of plugin-secrets.json
Workspace  <workspace>/.spark/config.json (enablement) + the workspaces entries of plugin-secrets.json (options)
```

The following are not implemented:

- `<workspace>/.spark/config.local.json`;
- Host-external `plugins/assignments/workspaces/<hash>.json`;
- Workspace-specific package/cache/data;
- Auto-installing Plugins when a project is opened;
- Hot-swapping Hooks, plugin Agents, and plugin reference directories in a resident App (MCP and Skill already follow config);
- A separate approval for Plugin MCP;
- A Workspace trust gate for already-installed (User/Marketplace) Plugins. Project `plugins.dirs` directory plugins have their own per-plugin manual trust; see [Manual trust for project directory plugins](./workspace-plugin-dir-trust.md).

Workspace enablement config may be tracked by Git. Repository `plugins.options` is always ignored, to avoid an installed plugin controlling interpreters, commands, or network addresses through it. All workspace options are written to the existing private store only after the user explicitly saves; old repository values are not migrated automatically. UI, logs, diagnostics, provider captures, and mobile replayable artifacts must still be redacted.

The Plugin Marketplace is not a config scope: the marketplace only handles the target Host's User
package lifecycle. It shows no User/Workspace selector and does not edit Plugin enabled/options
directly. Install, update, uninstall, and the Marketplace cache all belong to the Host User
inventory; new installs default to enabled in User config. User and Workspace enabled/options
are both edited in the "Installed" config view under Settings > Plugins.

## 2. Scope and precedence

### 2.1 Enabled state

```text
workspace.plugins.enabledPlugins[pluginId]
        ?? user.plugins.enabledPlugins[pluginId]
        ?? plugin manifest defaultEnabled
```

A missing key means inherit; an explicit `false` is a valid override and must not be replaced by a "missing equals false" implementation.

### 2.2 Options

Options are deep-merged by Plugin ID and option key:

```ts
effectiveOptions[pluginId] = {
  ...user.plugins.options[pluginId],
  ...privateWorkspaceOptions[pluginId],
};
```

Repository config example (options are saved to the private file via the settings page or CLI):

```json
{
  "plugins": {
    "enabledPlugins": {
      "formatter@team-market": true
    }
  }
}
```

The private Workspace config only overrides fields the user saved; all other fields keep
inheriting from User config. For storage and clearing rules see
[plugin compatibility spec](../../apps/spark-cli/docs/design/v2/plugin-compat.md#sensitive-option-storage).

## 3. Persistence ownership

### 3.1 Workspace config

Authoritative file:

```text
<workspace>/.spark/config.json
```

Supported Plugin config:

- `plugins.enabledPlugins`: which Plugins the project enables/disables;
- `plugins.options`: ignored in repository files; plain options, credentials, and secrets are all saved per workspace root in the user's private file;
- `plugins.dirs`: in project config this field only produces pending-trust candidates (relative paths resolve against the project directory holding the config file); it does not enter the executable config. The plugin loads in new sessions only after the user trusts it one by one in the settings page's "Project" view; rules in [Manual trust for project directory plugins](./workspace-plugin-dir-trust.md).

A project directory is not by itself user authorization. Directory plugins declared by a repository are pending trust by default and cannot register Hooks, MCP, or other capabilities bypassing user confirmation. Startup does not rewrite existing project files; trust records are written only to the machine's user-domain store, and project options are saved to the private file only by explicit user action.

Workspace config does not store package bytes, install completion state, Marketplace cache, Plugin data, or Host user-level install records.
An empty input for a sensitive option means keep the current value; when the user explicitly
clears one, only the named option key of the current scope is deleted, without resetting the
Plugin's enablement or other options.

### 3.2 User/Host state

```text
~/.spark/cli/config.json
  plugins.enabledPlugins
  plugins.options
  plugins.suppressedBuiltins
  user-level plugins.dirs

~/.spark/cli/plugin-secrets.json
  user (sensitive options)
  workspaces[workspace root] (all project options)

~/.spark/cli/plugins/
  known_marketplaces.json
  installed_plugins.json
  marketplaces/
  cache/{marketplace}/{plugin}/{version}/
  data/{pluginId}/
```

Plugin packages, install, update, uninstall, cache, and data remain User/Host state on the target Agent Host. When Workspace config references a missing package, the declaration is kept and shown as `missing`; nothing is downloaded or installed automatically.

## 4. Runtime loading

The settings page never loads Plugins directly. The Agent reads and resolves when creating the App/Session for a Workspace:

```text
Open Workspace / create a new Session
          |
          v
Determine workspacePath, workspaceIdentity, remoteTarget
          |
          v
Read User config
          |
          v
Read <workspace>/.spark/config.json
          |
          v
Strip repository options, read Host-private workspace options
          |
          v
Merge effective enabled/options by Plugin ID/key
          |
          v
Discover installed/builtin/User-directory Plugin packages on the target Host
          |
          +-------------------+
          |                   |
      package present     package missing
          |                   |
          v                   v
Validate manifest/schema  overview=missing
          |
          v
Register Hook/Skill/Command/Agent/MCP directly
          |
          v
Create the current Session runtime
```

A Plugin's Hook, Skill, Command, Agent, and MCP all use the same effective Plugin registry. The runtime does not need to know whether config came from User or Workspace; scope only affects config reads, writes, and source display.

### 4.1 Session activation boundary

```text
Save config
   |
   +-- Config file updates immediately
   +-- Settings overview refreshes immediately
   +-- Current resident App: MCP and Skill follow the new config on the next ordinary model request
   |                      Command re-resolves on every invocation
   |                      Hook, plugin Agent, and plugin reference directories keep the catalog from creation time
   +-- New Sessions use the latest effective config
   +-- Cold resume uses the latest effective config
```

V1 does not force-restart a running task when Settings is saved. For MCP's follow rules see [MCP dynamic catalog](../mcp-async-tool-catalog-cache.md#配置); for Skill see [Skill live catalog](../skills-live-catalog.md); the remaining components are not hot-swapped.

### 4.2 Plugin MCP

Plugin MCP enters the runtime directly once registered in the Plugin registry:

- No Workspace trust required;
- No Plugin MCP approval required;
- Manifest, config, path, and protocol schema validation still apply;
- `${user_config.KEY}` may be expanded in sensitive sinks such as env/header/clientSecret;
- Sensitive values must not expand into non-sensitive fields like command, args, or URL;
- Runtime errors return only redacted diagnostics.

This exception is scoped to the Plugin domain only; it does not change the existing security contract for top-level project MCP, Hook, Agent, or other non-Plugin config.

## 5. Settings control plane

The settings page reuses the scope interaction of Skill/Command/Hook:

```text
Settings > Plugins

Scope: [User | Workspace]
Workspace: [local workspace / remote workspace]
```

Once Workspace is selected, all reads and writes bind to the selected Workspace target.

The Plugin Marketplace is a standalone primary view; its browse page offers no scope selector, while the in-page "Plugin management" keeps the User / Workspace config scopes.

```text
Settings / Sidebar
        | open marketplace
        v
Plugin Marketplace
  | install/update/uninstall package in Host User inventory
  | new install defaults User enabled=true
  | manage -> [User | Workspace] -> browse all
        | primary navigation back
        v
Chat
```

Primary navigation returns to chat; in-marketplace manage and detail views return to marketplace browse. Marketplace sources come only from User/Host config; Workspace does not support declaring, adding, or refreshing a Marketplace. Package installs write to Host User; project enablement and config are still decided by the scope explicitly selected on the manage page. Full interactions in [marketplace scope](plugin-market-interactions-scope.md).

Plugin detail distinguishes three kinds of state:

```text
Package: Installed v1.2.0 / Missing
Enabled: On / Off / Inherited
Source: User / Workspace
```

### 5.1 Enable/disable

```text
User scope:
  patch ~/.spark/cli/config.json#plugins.enabledPlugins[id]

Workspace scope:
  patch <workspace>/.spark/config.json#plugins.enabledPlugins[id]
```

The Workspace page offers "Restore User config", whose behavior is deleting the key from Workspace, not writing a third sentinel.

### 5.1.1 Scope list semantics

The settings page's User / Workspace lists are config views, not mutually exclusive resource ownership:

```text
Host available Plugin set
  = Host installed inventory
  + builtin Plugins
  + scope-specific Plugin roots/declarations

User view
  = User + manifest default projection

Workspace view
  = User + Workspace merged effective projection
```

The same Host-installed Plugin can appear on both the User and Workspace pages. The User page
edits User enabled/options; the Workspace page shows that Workspace's effective state and
source:

- Workspace has an explicit key: source is Workspace;
- Workspace has no key but User has an explicit key: source is User inheritance;
- Neither layer has a key: source is manifest default.

A Workspace toggle writes an explicit `true`/`false` for the current Workspace; "restore
inheritance" only deletes the Workspace override. Workspace options show effective values and
sources, but writes only modify Workspace. The User page must read the User/default projection
without project overrides; it must not treat a Workspace override as a User value.

MCP, Skill, Command, and Hook contributed by a Plugin are shown by the actual effective
enablement of the selected target: capabilities in effect through User inheritance must appear
in the Workspace view, and a disabled Plugin's capabilities must not appear merely because its
package exists.

`installed_plugins.json` is always Host User inventory. Its legacy `scope` has no
`workspacePath` / `workspaceIdentity` and plays no part in Workspace isolation or config-source
judgment.

### 5.2 Options

The options form writes to the currently selected scope. All Workspace options and User sensitive values are written to the Host user's private file; User plain values still go to user config. `sensitive: true` uses masked input; saving adds no extra trust or approval.

### 5.3 Package actions

Install, update, uninstall, and config writes stay independent:

```text
Workspace enable succeeds + package missing
  -> the project keeps the enabled declaration, status missing

Marketplace install succeeds
  -> package written to Host User inventory
  -> User enabledPlugins defaults to true
  -> Workspace config is not modified by the Marketplace
```

No cross-file pseudo-atomic transactions, and no rolling back an already-succeeded legitimate user operation on one side because the other side failed.

## 6. Remote and mobile boundaries

```text
Renderer
   |
   v
one window-scoped Local Host
   |
   +--> local workspace service
   |
   +--> RemoteConnectionRegistry
          |
          +--> SSH / WSL / Docker / Server Agent Host
```

File reads and writes use execution semantics:

```text
<target workspacePath>/.spark/config.json
```

Cache, Session, async requests, and state isolation use:

```ts
workspaceKey = workspaceIdentity?.trim() || workspacePath;
```

A remote workspace must carry `workspaceIdentity` and `remoteSessionId`. Plugin state must never be reused across two targets just because their `workspacePath` is the same.

Mobile `/remote` only attaches to an existing shared Host; it does not create a separate Plugin runtime, config copy, or install state. Desktop stays `desktop-continuous`, mobile stays `web-remote-replayable`, and Plugin config cannot change either delivery semantic.

## 7. Service and protocol contract

The UI never writes files directly; it keeps:

```text
UI -> PluginManagementStore -> IPluginManagementService
   -> Spark Protocol -> Agent config loader/runtime
```

Interfaces carry scope and Workspace context explicitly:

```ts
type PluginScope = "user" | "workspace";

configurePlugin({
  pluginId,
  options,
  scope,
  workspacePath,
  workspaceIdentity,
});
```

`setPluginEnabled`, Marketplace mutations, and overview/list must follow the same target resolution. Overview needs to return final values and sources:

```ts
{
  effectiveEnabled: true,
  enabledSource: "workspace",
  effectiveOptions: { GITHUB_HOST: "github.example.com" },
  optionSources: { GITHUB_HOST: "workspace" },
  package: { installed: true, version: "1.2.0" },
}
```

Settings' overview/list requests gain an optional `configScope`:

```ts
type PluginConfigScopeView = "user" | "workspace";
```

- `user`: ignore project Plugin config, return the User + manifest default projection;
- `workspace`: return the User + Workspace merged effective projection;
- Omitted: keep the existing effective behavior, compatible with old callers.

When a Plugin declared in config has no discoverable package on the target Host, `plugins/list`
still returns that config row, marked with an optional `packageStatus: "missing"`; omitted means
the package is available. A missing row does not enter the installed inventory and does not
project MCP/Skill/Command capabilities, but still allows writing an enabled override, restoring
inheritance, and jumping to the Marketplace for an explicit install.

UI async results and caches must both key on
`(workspaceIdentity?.trim() || workspacePath, configScope)`.

## 8. E2E contract

Every feature must have its own setup, action, assertion, and evidence; coverage cannot be claimed in passing over one long path. The formal cases live in:

- [Plugin Management Lifecycle Case Catalog](../plugin-management-lifecycle-case-catalog.md)
- [Plugin Management Lifecycle E2E Coverage Matrix](../testing/plugin-management-lifecycle-e2e-coverage-matrix.md)

Workspace-level E2E feature groups:

| Feature                         | E2E case  | Must prove                                                                                                                            |
| ------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| User/Workspace scope UI         | `WPL-001` | The two-level config views share Host candidates; User is not polluted by project overrides; Workspace inheritance/override and A/B isolation |
| enabled state precedence        | `WPL-002` | Workspace explicit true/false overrides User; missing key inherits                                                                     |
| options deep merge              | `WPL-003` | Repository options are ignored; after explicit save to private storage, merge by Plugin/key; uncovered User options survive; clear-fallback and project isolation |
| sensitive/secret                | `WPL-004` | Workspace can save and run; UI/log/provider/mobile artifacts never leak the raw value                                                  |
| All Plugin components reach runtime directly | `WPL-005` | Hook/Skill/Command/Agent/MCP enter a new Session with no trust/approval                                              |
| Missing package behavior        | `WPL-006` | Only shown as missing, never auto-installed; runnable only after explicit install                                                      |
| Config and package lifecycle separated | `WPL-007` | enable/disable and install/uninstall never wrongly roll each other back                                                       |
| resident/cold resume            | `WPL-008` | The resident App's plugin reference directories are frozen (MCP, Skill follow config); new Session/cold resume read the new config      |
| Global Marketplace install      | `WPL-009` | Only User Marketplaces can be added/refreshed; a declaration itself triggers no download; marketplace install and marketplace-card enablement write User inventory/config, not Workspace enabled/options |
| Remote target isolation         | `WPL-010` | Same path with different identities does not cross config or runtime                                                                   |
| Remote missing/explicit install | `WPL-011` | Connecting does not copy local packages; explicit Sync (the "Sync plugins" header button opening the data-sync dialog) only materializes the remote Host |
| Mobile shared-host              | `WPL-012` | `/remote` uses the existing Host and does not copy the Plugin runtime/store                                                            |
| builtin Workspace disable       | `WPL-013` | Only enabledPlugins change; builtin assets and user data are not deleted                                                               |
| project Plugin root/MCP         | `WPL-014` | Project `plugins.dirs` plugins show as pending trust on the settings page and do not register MCP tools with the model; after trust they are usable in new sessions |
| Marketplace/installed roundtrip | `WPL-015` | Enter the global marketplace from User installed; the browse page has no scope/config; install writes User; primary navigation returns to chat, then manage switches to Workspace for config |

E2E evidence layering:

```text
UI scope/source state
  + persisted User/Workspace config snapshot
  + Agent protocol/effective overview
  + new Session runtime evidence
  + package/cache/remote target evidence
  + no-secret and no-trust/approval evidence
```

The current evidence status is not "all done": `WPL-001` through `WPL-011`, `WPL-013`,
`WPL-014`, and `WPL-015` already have independent pending specs with targeted/replay passes on
a local macOS machine. Remote verification was completed on 2026-08-31 against an isolated SSH
target: `WPL-010` run `desktop-e2e-20260831-060023-004` proved that config, catalog, and runtime
do not cross between the same path with different workspace identities; `WPL-011` run
`desktop-e2e-20260831-054511-469` proved that connecting does not copy local packages, and that
materialization into the remote Host and into a new Session runtime happens only after explicit
Sync. `WPL-012` has only a shared-host focused integration test and source evidence of the
explicit external bridge field projection; it is not a phone end-to-end E2E. All pending cases
still lack manual review, promotion, Docker admission, and three-platform CI. `WPL-005`
currently proves direct-to-runtime only with a representative Skill+MCP fixture; the
per-component closed loop for Command, Agent, and Hook is still to be filled in.

## 9. Implementation slices

### Slice A: config foundation

- User/Workspace config contract;
- Workspace config discovery;
- `enabledPlugins` and `options` deep merge;
- Sensitive option persistence unblocked and output redaction;
- The boundary between User Marketplace sources, Host inventory, and Workspace config views.

### Slice B: runtime resolution

- Startup, `mcp/list`, and Settings overview use the same effective resolver;
- installed/builtin/Workspace Plugin candidate discovery;
- Hook/Skill/Command/Agent/MCP registered from the same source;
- Resident freeze boundary (except MCP, Skill), new Session, cold resume regression.

### Slice C: Settings control plane

- User/Workspace config selector;
- Marketplace scope-free package lifecycle;
- Marketplace returnScopeKey returning to the source installed list;
- enable/disable/reset inheritance;
- Sensitive option masking and saving;
- Missing package/install CTA;
- Independent package/config error states;
- Remote target stale-result guard.

### Slice D: remote/mobile and rollout

- RemoteConnectionRegistry target routing;
- Remote Host package/config evidence;
- Mobile shared-host focused integration evidence;
- macOS/Linux/Windows targeted E2E.

## 10. Acceptance gates

1. The Plugin page has a User/Workspace selector, behaving like the Skill/Command scope.
2. Workspace enablement writes `<workspace>/.spark/config.json`; all project options write to the Host user's private file; no Local file is created.
3. Workspace `enabledPlugins` takes effect for new Sessions; missing packages are not auto-installed.
4. Workspace options override User per option key; plain, credential, and secret all work.
5. Sensitive values may be persisted, but UI, logs, diagnostics, provider capture, and mobile replay never leak them.
6. Plugin Hook/Skill/Command/Agent/MCP enter a new runtime with no Workspace trust and no separate MCP approval.
7. The package lifecycle never modifies project declarations; a config failure does not wrongly roll back a succeeded package operation.
8. Remote reads files by target workspacePath and isolates state by workspaceIdentity.
9. Mobile reuses the shared Host and creates no separate Plugin runtime/store.
10. A resident App's Hooks, plugin Agents, and plugin reference directories do not hot-change; MCP and Skill follow config; new Session/cold resume use the latest config.
11. The currently targeted-pass WPL cases have independent E2E setup/action/assertion/evidence; pending, review, fixture, Docker, and multi-platform gates remain follow-up promotion conditions.
12. Full feature complete may only be claimed when `WPL-001` through `WPL-015` all have their implementation, independent E2E, manual review, and platform gates done; this V1 commit makes no such claim.
13. The current commit itself must pass `pnpm typecheck`, `pnpm lint`, E2E typecheck, and the targeted E2E of the implemented WPL cases.
14. The Marketplace browse page shows no scope or options controls; install always writes Host User inventory/User enablement; the manage page keeps the project scope; primary navigation returns to chat.

## 11. Out of scope

- Workspace-external assignment store;
- Local scope and `config.local.json`;
- Workspace-specific package/cache/data;
- Auto-installing packages when a repo is opened;
- Hot-swapping Hooks, plugin Agents, and plugin reference directories in a resident App;
- Multiple versions of the same Plugin ID coexisting on one Host;
- Editing User/Workspace enabled/options inside the Marketplace;
- relay/main holding Plugin business state;
- Guessing remote identity from workspacePath;
- Changing non-Plugin project hooks/MCP/subagent trust/approval contracts.

## 12. Security posture

```text
clone/open repository
        |
        v
Workspace Plugin config loads without Workspace trust
        |
        +--> Hook/Skill/Command/Agent/MCP enter a new App
        +--> repository options/credentials/secrets are stripped
        +--> Plugin MCP starts without separate approval

Settings / CLI explicit workspace configure
        +--> Host private options keyed by workspace root
        +--> trusted effective options enter Plugin runtime
```

Installed plugins still enter the runtime by the existing enablement policy, but plugin identity does not grant repository options trust. A tracked `.spark/config.json` cannot change plugin runtime parameters; explicitly configured project values live in the user's directory. Even if a plugin probes or launches an interpreter at module top level, it can only consume trusted config values.

| Boundary                        | Decision                                                                                                       |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Workspace Plugin enable         | Enter new App resolution by the existing enablement rules                                                       |
| Workspace Plugin dirs, options  | Directory plugins are pending trust and load in new sessions after per-plugin user trust; repository options ignored; project options saved explicitly to the private file |
| Plugin Hook/Skill/Command/Agent | Activated with the enabled Plugin                                                                               |
| Plugin MCP                      | Enters the runtime directly, no separate approval                                                               |
| Top-level project hooks/MCP/Agent | Keep the existing security contract                                                                           |
| Sensitive value persistence     | Both User and Workspace save to the user's private file; workspace plain values too                             |
| Sensitive value output          | UI/log/diagnostic/provider/mobile artifacts must redact                                                         |

## 13. Evidence and source boundary

The current implementation and verification boundary:

- Project config is loaded by the existing `.spark/config.json` discovery chain;
- Plugin startup, `mcp/list`, and Settings overview must converge on the same effective resolver;
- Plugin package/installed records are currently target-Host user-level;
- `workspaceKey = workspaceIdentity?.trim() || workspacePath` is the state-isolation contract;
- The block on User/Workspace persistence of `sensitive` options has been removed; output is still handled by the redaction contract;
- Marketplace sources live only at the User/Host layer; Workspace config does not declare, add, or refresh a Marketplace; only an explicit User Marketplace refresh/install materializes the target Host's cache/package state;
- Local, dual-SSH remote, and lifecycle pending E2E have local evidence; mobile currently only proves that shared-host attachment does not copy Plugin state; a real phone `/remote` E2E is not yet done.

An implementation must not touch only the Settings UI; it must change the config loader, Plugin discovery, Session startup, protocol/service contract, and E2E fixture/coverage together.
