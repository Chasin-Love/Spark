# Plugin marketplace interaction adjustments: implementation scope

## 2026-10-22 list styling and enable/disable entries

Uninstalled marketplace entries show an install button; installed entries have a permanent enable/disable switch at the end of the row; hovering or keyboard focus reveals a more menu to the left of the switch, containing only uninstall, and touch devices always show the menu. Enable/disable reuses the existing config write and refresh flow; uninstall still asks for confirmation. The detail page keeps enable/disable and uninstall inside the more menu, with no separate switch added.

The manage list reuses the marketplace cards, keeping the 40px icon, two lines of title and description, and the same row height, in a single column, keeping the "Installed" and "Builtin" groups. The per-row config-source labels like "User default" and "Default" are removed; config scope selection and inheritance behavior are unchanged. The marketplace's top-right "Plugin management" (插件管理) uses a normal-weight primary button; the manage title has a back-to-marketplace on its left, and the left-side entry is "Browse plugin marketplace" (浏览插件市场), replacing the old top-right "Browse all plugins" (浏览全部插件).

This round does not touch marketplace source refresh performance, capability hot-loading in old sessions, or plugin icons.

## Baseline and prototype

- Implementation baseline: staging `6295a71ff38a242af5704061fea6b3947ce7241b`.
- Interaction reference: `feat/side-pane-plugins-and-file-manager`, commit `eb137c6fae42e727f139a7568a67df782446b345`.
- Product basis: "Plugin marketplace & Side Pane interaction adjustments", revised 2026-10-09, sections 4-7.
- This file records the confirmed scope and implementation constraints; execution evidence lives in the verification matrix.

## 2026-10-11 scope revision

2026-10-16 extension in [MCP UI Apps in draft sessions](./draft-mcp-ui-session-spec.md): plugins can be opened once a desktop local draft is prewarmed and ready; the main nav also offers "Open UI" (打开 UI) and enters the existing root draft. A ready Provider is still required.

The user explicitly required that "plugin management must still support per-project management". This requirement overrides the PRD text that removed the project dimension.

- Plugin management keeps the global / per-project switch. Global install and per-project management hold at the same time.
- Global settings provide the default enable state and config; a project can override enable state and config, and can restore inheritance from global.
- Pause / enable inside a project only modifies the current project, never global or other projects; the UI clearly shows the operation scope and config source.
- Uninstall is still deleting the global install; the confirmation explains the impact on other projects, and a project pause must not be expressed as an uninstall.
- Marketplace cards (list, detail, Side Pane) pause / enable always modify the User global default, and cards show User-layer state; project overrides are only viewed, modified, and restored to inheritance in "Plugin management". The marketplace's "Open" follows User state: when User is not enabled the button is "Enable" (启用), writing User enable first and then opening (same layer as the switch; when the project override is enabled it still writes User); when User is already enabled it opens directly, writing no config. If the current project's override is disabled so there is no UI to open, show that the plugin is disabled in the current project and offer an entry into plugin management (current-project view), without rewriting the project override. The effective state is queried only after an open failure, to choose the hint text; nothing is written after the query, so a late result cannot overwrite the user's later enable/disable operations. Reason: a "no project specified" conversation uses a fresh draft directory each time, so writing a project override would only affect the current draft while new conversations still inherit global (revised 2026-11-13).
- Plugin management is embedded inside the marketplace, reusing the existing plugin list and config capabilities; no separate MCP / Skill settings tabs open inside the marketplace. The first view defaults to global, and round-trips keep the selected project and browse conditions.

Decision order of the marketplace "Open" (config writes happen only before the panel query, are owned by plugin enable/disable state, and the button is busy throughout):

```mermaid
flowchart LR
  A["Click Enable / Open"] --> B{"User enabled?"}
  B -- No --> C["Write User enable"] --> D["Query the current project's panels"]
  B -- Yes --> D
  D -- Has a panel --> E["Open the panel"]
  D -- No panel --> F{"Check effective state: project override disabled?"}
  F -- Yes --> G["Hint: disabled in the current project + Plugin management entry (project view)"]
  F -- No --> H["Hint: no usable plugin UI"]
```

## Community plugins: intake, publishing, and display

The community segment consumes real catalog data; the empty state shows only when there are no community entries. Classification happens at plugin intake and flows through catalog publishing, CLI queries, and client display.

### Classification semantics

- The official marketplace is the distribution channel and keeps using `spark-plugins-official`; it holds both official and community plugins.
- Official / community expresses maintenance ownership. Plugins maintained by external teams, partners, and the community are community; officially maintained plugins that use third-party services still belong to official, and must never be auto-classified by service brand or author string.
- `category` keeps expressing the purpose classification, e.g. developer tools, productivity; UI capability is a separate independent dimension and occupies neither the purpose classification nor the maintenance-ownership field.
- The personal segment keeps meaning marketplaces and local sources the user added themselves. A personal source declaring itself official or community does not move it into Spark's public / community segments.

### Plugin repo changes

1. In `forge-plugins`, officially maintained plugins stay in `plugins/<name>`; newly taken-in external plugins go to `external_plugins/<name>`. Directory ownership is the single source of truth for intake classification; no second hand-maintained classification list.
2. External submissions adding a plugin must use the external directory; fixes to existing official plugins do not change their ownership. Update the contribution guide, submission template, and the existing external-PR intake validation to check the directory, the registered entry, and the purpose classification at intake.
3. The validator, packager, incremental publishing, and their tests cover both plugin roots, and keep rejecting path traversal, symlinks, and unregistered directories. The existing review and publishing chain is reused.
4. The publisher generates each entry's `publisherType: "official" | "community"` from directory ownership, then turns `source` into a CDN ZIP address. The client consumes the published field and does not rely on the source directory path, which has already been rewritten.
5. Historical entries are reviewed one by one by maintenance source, and plugins confirmed to be externally maintained move into the external directory. Plugin name, marketplace ID, version, and artifact paths are kept; a plugin version only bumps under the existing rules when content changes. Directory migration verifies that ZIP contents and sha256 are unchanged, avoiding breaking existing installs, updates, and project config.

### Client changes

- Thread the optional `publisherType` field through the existing Store Listing type, runtime schema, catalog parsing, and plugin queries, without changing `source`'s install semantics.
- Public = officially maintained plugins in the official marketplace; community = community-maintained plugins in the official marketplace; personal = sources the user added themselves.
- Classification queries, featured, the UI-plugin area, and search are all scoped to the current segment first, avoiding the same entry showing in multiple segments.
- The UI-plugin area groups by each entry's `ui` component type; builtin UI plugins (Word, PDF, PPT, spreadsheets) have no runtime info in their restorable entries after uninstall, so the component types come from the builtin definitions delivered with the official catalog and the restorable list, keeping them in the area instead of dropping into classification groups.
- Compatible with old catalogs: when the official marketplace lacks the ownership field, keep the original public display for now; builtin plugins are unambiguously official. Newly published catalogs must generate the full fields, and historical entries enter the right segment on catalog refresh after review.
- Do not migrate user install directories, plugin IDs, or global / project config, and do not treat plugin ownership as an execution-permission or trust level.

```mermaid
flowchart LR
  A[External plugin submission] --> B[Taken into external_plugins with purpose classification]
  B --> C[Existing review and static validation]
  C --> D[Published catalog: publisherType is community]
  D --> E[CLI parsing and shared protocol]
  E --> F[Marketplace community segment and its search]
```

## Marketplace adjustments and acceptance

| Adjustment        | Acceptance requirement                                                                                                                                                  |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sources and search | Default public; public, community, personal always switchable; search scoped to the current source, keeping the existing Chinese pinyin matching.                     |
| Community entry   | Show real community plugins by catalog maintenance ownership; with no entries show "No community plugins yet"; a load failure must not masquerade as the empty state.   |
| Plugin management | A unified "Plugin management" entry at the top; keep the global / project management switch, project-level enable/disable and config overrides; can return to "Browse all plugins". |
| Manage actions    | The more menu has only pause/enable and uninstall; the existing upgrade capability stays a separate action; uninstall confirmation and failure feedback are kept.        |
| Install           | Reuse the existing user-level install, builtin restore, and post-install skill refresh; no separate install state.                                                       |
| UI plugin cards   | The whole row enters detail; both the main nav and the session right-side marketplace offer "Open" (打开): when User is not enabled it shows "Enable" (启用) and enables User first, then opens; when the current project's override is disabled so it cannot open, show a hint and guide to plugin management; uninstalled plugins can be installed directly. |
| App plugin grouping | Shares in-group expand/collapse with the other classifications, all expanded by default; beyond 6 entries it can collapse to the first 6, without entering a separate list. Search and clearing search keep each source's manual selection. |
| UI plugin detail  | Reuse the ordinary detail layout, showing a zoomable effect image, UI capabilities, and info.                                                                            |
| Marketplace reuse | The main area and the Side Pane entries reuse the same component, switching browse / detail / manage inside the marketplace; entries can suppress the settings breadcrumb. |

The file manager and generic tab multi-open/reorder/recently-closed are out of scope for this marketplace implementation.

## Verified differences

1. The prototype `useUiPluginInstall.ts` uses localStorage to simulate enable, pause, and removal; `DEMO_PLUGINS` and the demo pages are not installable real plugin packages. That state must not be reported as a real successful install.
2. The current `PluginStorePage.handleInstall` already installs with `user` scope. The manage page's workspace/user also carries config-override and restore-inheritance semantics, so removing install-scope grouping must not be equated with removing project config capability.
3. The prototype marketplace also depends on the Side Pane's demo page callbacks. Copying it directly would drag in file navigation, demo assets, and the tab rework together.
4. Existing plugin update, orphan install, builtin restore, marketplace refresh errors, and uninstall confirmation must keep working.

## Confirmed UI integration boundary

The repo already has real Plugin UI panels, `plugins/listUiSurfaces`, and the sandbox run chain. This change reuses those capabilities, adds catalog UI-capability markers and marketplace open entries, and offers a choice when there are multiple surfaces. The standalone recommendation list only contains verified real plugins; when there is no valid entry it uses the empty state and does not import the prototype demo state.

The publisher generates the `ui` capability in the catalog `componentTypes` from a manifest-valid `ui.surfaces`; the CLI projects catalog capabilities onto uninstalled entries and actual resolution results onto installed entries, keeping the surface summary in the plugin detail protocol. Disabling does not remove the capability classification, but run entries still only allow surfaces enabled in the current project. Ownership, purpose, and UI capability are independent of each other.

Cards, details, and manage-page rows in both the main nav and the session right-side marketplace offer "Open / Enable". After the main nav picks a surface it enters the existing root draft; the right-side marketplace uses the owning pane's effective session. Once the desktop local Provider is ready, UI can be opened before the first turn; ordinary resources and tools create no chat turns, and first-send promotion keeps the same session and pages. Phone, Web, and remote can browse, install, and manage; opening UI still shows the not-yet-supported notice. Hot-loading old formal sessions is out of scope this time.

Query views are isolated by host, workspace identity, and config scope, reusing the existing manage store's read/write logic. After a successful change, refresh the affected views and the UI surface list, dropping late responses aimed at the old target, so the main area, Side Pane, and project switches never cross state.

The global settings projection and the marketplace's independent projection share non-blocking change notifications; a secondary view's query failing or never returning does not affect the completed state of an already-written change. A notification records the host, workspace, and write scope at the moment the operation was issued: a user-level change refreshes same-host projects, a project-level change refreshes only that project's effective config; remote sync does not require opening global settings first. In-flight queries for the same service, identity, and config scope share results; a query started before a change cannot satisfy the post-change refresh. A Source's user settings and its project projections use unified host determination; each view separately checks whether its target is still valid and keeps its own operation errors. UI surface subscriptions reuse the same host and project scopes and do not refresh unrelated workspaces; remote sync completes the necessary capability refresh before notifying derived views. Install and builtin restore invalidate drafts and refresh skills only after success; even diagnostic failures must show as errors. The main-nav marketplace opens UI through the existing root draft, and the manage page's "Browse all plugins" still switches inside the marketplace.

```mermaid
flowchart LR
  W[CLI write succeeded] --> R[Current view refreshes]
  R --> N[Publish the in-scope invalidation signal]
  N --> D[Finish the operation and release the busy state]
  N -.background refresh.-> V[Related settings and UI surface projections]
  V --> E[Each handles its result or error]
  S[Remote sync succeeded] --> C[Refresh drafts and skills, commands, MCP]
  C --> N
```

Installed UI cards and manage-page rows enter detail from the whole row, with no separate "Detail" button; viewing detail never triggers enable or open, and works on desktop, Web, and remote. The default recommendation list stays independent of the install manifest, and the empty state keeps the "View all plugins" entry. The recommendation list sorts installed first (paused still counts as installed), keeps the configured recommendation order within a group, re-sorts after install-state refresh, and never adds recommendations outside the install manifest. Entries with `publisherType: community` in the official marketplace show a localized "Community" label before the description; personal-source self-declarations do not get the label; entries missing the ownership field follow the public classification.

## State ownership

```mermaid
flowchart LR
  A[Marketplace or manage entry] --> B[Existing plugin management commands]
  B --> C[User-level install and default config]
  B --> P[Current-project enable and config overrides]
  C --> D[Project effective config: override or inherit]
  P --> D
  D --> E[Capabilities available to the current project's sessions]
  E --> F[Existing Plugin UI session views]
```

Closing a view does not unload the plugin. Install state is not independently managed by components or localStorage. This marketplace layout does not change the message-delivery boundary of desktop continuous or phone replayable.

## Implementation verification

- Update the source-isolation, community empty-state, manage round-trip, and menu behavior tests first, then change the implementation.
- The plugin repo covers external-directory intake, directory-entry consistency, required purpose classification, illegal-path rejection, published ownership-field retention, and artifact and install-identity stability after the historical directory migration.
- The client covers official / community / personal segment exclusivity, different maintenance ownerships under one purpose classification, personal marketplaces' self-declaration not crossing bounds, old-catalog compatibility, and reclassification after a catalog refresh.
- Maintain the existing plugin lifecycle E2E: install, manage, pause/enable, update, uninstall, and failure scenarios.
- Verify project A's pause and config do not affect project B or global defaults; after restoring inheritance the global config applies; project switches do not cross state; global uninstall clearly states the impact scope.
- Verify desktop and phone widths, Zai Light/Dark, Chinese and English; keep keyboard focus and accessible names.
- Run architecture checks, typecheck, lint, related unit tests, and interaction E2E. Anything not run is recorded honestly.

## Implementation order and current status

Deliver the client's compatible reading of the optional ownership field first, then the plugin repo's intake classification, inventory migration, and published fields, leaving tests and commits on each side. The plugin repo gets its own isolated worktree, keeping the original checkout's existing changes. The client domain glossary and the plugin repo's contribution / distribution docs are updated in sync.

Intake classification, publish metadata, the client's three segments and UI-capability recognition, in-marketplace manage, and the Side Pane entries are implemented. Both the client and the plugin repo use separate worktrees, and baselines pass the freshness check. Real desktop install, the UI sandbox, project isolation, restore inheritance, and uninstall pass Electron E2E; the browser matrix covers narrow and wide viewports, Chinese and English, and light and dark themes. The existing external-directory migration kept install IDs and 27 ZIP artifacts unchanged. The catalog has not been published yet, and the default UI recommendation list is empty; real phone remote control and Windows/Linux Electron are not yet verified. The full execution record is in the [verification matrix](../testing/plugin-management-lifecycle-e2e-coverage-matrix.md).

## Impact-area check

This round is presentation, option-source, validation, commit-effect, and catalog-publish persistence changes. Conversation restore, queues, and message delivery are unchanged. The working tree has no code-graph index; checks follow actual imports, callers, and protocol fields; no claim of a Codegraph deep scan is made.

| Entry                        | Shared implementation and display state                            | Authority and commit path                                  | Isolation that must hold                                               |
| ---------------------------- | ----------------------------------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------- |
| Workspace main marketplace, Side Pane marketplace | PluginStorePage / ListView / Card; each view's queries, search, and sources are independent | IPluginManagementService -> CLI install directory and config files | Workspace identity, host; enable/disable only reads/writes User config, refreshing projections after a successful write |
| In-marketplace manage, settings manage | PluginsSection; first view global, project selection and config restore reuse existing capabilities | setPluginEnabled / configurePlugin / resetPluginConfig     | Project overrides do not modify global; uninstall is unambiguously a user-level global action |
| UI cards, detail, recommendation entries | Effective manifest capabilities; the recommendation list is independent; opening reuses the plugin sandbox | listUiSurfaces -> the original session's UI runtime        | Opens only on desktop local; late responses to old sessions / uninstalled views do not open new targets |
| External intake, published catalog | External directory and required purpose classification; publishing generates ownership and capabilities | Plugin repo validate / sync_external_prs / build_dist      | Source ownership is separate from purpose and UI capability; migration does not change install IDs or ZIP contents |

Adjacent capabilities that must be checked: post-install skill refresh, ordinary plugin trial, builtin restore, orphan-plugin update gates, deep-link jumps, and tab titles / search. Session frozen capability, desktop continuous, phone replayable, and the original sandbox permissions are kept as invariants. A personal source cannot enter the public or community segments by self-declaring ownership.

Static graph drift: the existing classification sort node still has the old pattern name and installed-entry descriptions; this change registers the marketplace-UI capability relationship, and the old pattern naming is out of scope this round. Existing UI state is projected from CLI config and the catalog; components store no install state of their own.

Case handoff: source and interaction unit tests, Side Pane browser regression, PLM-LC-001/002, and the new PLM-UI-001; the latter covers real install, MCP resources and sandbox, project isolation, restore inheritance, and uninstall. Full execution results are governed by the verification matrix, and pending cases are not promoted automatically.

Two CLI upstream legacy large files already exceeded 800 lines; this change only adds catalog fields and capability projection, so the exact paths are registered as line-count alerts per CLI rules, with other checks staying strict.

## Side Pane server-side recommendation config

The default UI recommendations are delivered by `GET /api/v1/client/configs`'s
`data.configs.uiPluginRecommendations`, replacing the client-side static list. Nacos
`client_config.yaml`'s `configs` gains this entry:

```yaml
- key: uiPluginRecommendations
  value:
    - pluginId: example@spark-plugins-official
      surfaceId: panel
```

The list only controls exposure; it does not auto-install or auto-enable plugins, and provides
no resource addresses. The Side Pane start page and plus menu join the marketplace catalog by
full `pluginId`; a recommendation's identity is `pluginId` plus `surfaceId`, shown in config
order and deduped. Uninstalled and disabled entries still show; unknown plugins or other sources
do not. Button behavior in the next section.
While config and the full marketplace catalog load, skeleton placeholders show, with no early
"nothing here". Once both finish, a missing, empty, or invalid list shows the empty state; a
failed request ends loading, and no hardcoded recommendations are used.
Prewarm-ready local drafts offer the entry; Web, phone, and remote keep the original
open-capability notice.

```mermaid
flowchart LR
  N[Nacos config] --> A[client/configs]
  A --> C[Host ClientConfigService cache and request merging]
  C --> H[Recommendation hook display projection]
  W[Full marketplace catalog] --> I[Join display info by full plugin ID]
  H --> I
  I --> S[Side Pane start page and plus menu]
```

The cache's sole owner is the existing `ClientConfigService`, following its server-delivered
refresh interval (one hour by default), with no added polling or independent cache.
Read when the entry mounts; results of old requests are dropped after a service switch or
unmount. Config changes show after the next valid read; a restart may clear the process cache.
Reading recommendations does not change the ownership of sessions, queues, or the UI runtime.

Acceptance: config parsing isolates bad fields; duplicate and unknown entries get no exposure;
late requests do not show across services; after a browser makes the real config request, the
start page and menu agree, and mouse and keyboard opening keep the original session parameters;
missing, empty lists, and request failures hide recommendations. Cover narrow and wide
viewports, both themes, and Chinese and English.

### Install and enable in the recommendation area

Recommendation exposure changed to matching a server-side list against the full marketplace
catalog, no longer intersecting with the available-panel list.
Uninstalled and not-enabled official plugins also show; name and description come from the
marketplace catalog, with installed panel titles preferred.
The list shows in config order, deduped by full plugin ID plus panel ID; entries absent from
the catalog are not shown.

- Uninstalled: show "Install" (安装), reusing user-level install; restorable builtin plugins reuse the restore operation.
- Installed but not enabled in the current project: show "Enable" (启用), writing the current workspace override.
- Installed and enabled: show "Open" (打开); on click, re-query the real panels, never constructing a resource address from config.
- A successful install or enable only refreshes state and never auto-opens; the user clicks again to open. Failures keep the original state with a hint and allow retry.
- The recommendation area and the marketplace share per-plugin operation state: while installing or restoring A, B can still submit an install and an enabled C can still be clicked open; only duplicate operations on the same plugin are blocked, and multiple surfaces of one plugin share progress.
- The busy state reads the existing plugin management store; the recommendation hook builds no separate global operation lock. Queued installs use the marketplace's "installing" display; installs of different plugins still run serially in submission order, with no install cancellation this round.
- While an install runs, any plugin detail can be opened (including the one being installed); the component area reads `plugins/describe` without waiting for the install to finish.
- While an install runs, a newly opened right-side tab loads the recommendation area by `plugins/list` and `plugins/overview` without waiting for the install to finish and without sticking on the skeleton.
- A card's "Update" and detail's "Restore user defaults" also judge busy per plugin, disabling only the plugin whose operation is in flight; a plugin saving config also counts as busy.
- After switching workspace, service, or session, an old operation must not trigger actions or error hints on the new target, nor clear the new target's busy state.
- Shown once local draft prewarm is ready. Phone/Web/remote can install or enable; opening still follows the original platform capability limits.

```mermaid
stateDiagram-v2
  Uninstalled --> Installing: click install
  Installing --> Uninstalled: failure
  Installing --> Installed: success and refresh
  Installed --> Enabling: click enable when not enabled
  Enabling --> Installed: failure
  Enabling --> Openable: success and refresh
  Installed --> Openable: already enabled
  Openable --> Panel: click open again and query the real panels
```

Additional acceptance: uninstalled/disabled entries still get exposure; install uses user and
enable uses workspace parameters; success does not auto-open; failures are retryable; fast
repeated clicks write only once; after a target switch, old results do not open or hint.
