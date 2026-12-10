# Plugin capabilities settings page

## Goals

The settings page keeps a single entry named `plugin`, with `plugin` as the formal section id, and `PluginsSection.tsx` centrally manages configured Plugins, MCPs, and Skills; MCP, Skills, Commands, and Hooks are separate sections reusing the same capability shell (see "Standalone settings page consolidation"). The old `customize` id is fully removed and takes no part in typing, parsing, or migration; the historical `plugins`, `mcp`, and `skills` navigation values exist only for compatibility migration. The plugin marketplace is a Workspace main page at the same level as Automations, rendered by `PluginStorePage.tsx`, and is not part of the settings page.

## Information architecture

The settings sidebar's Agent capabilities section is fixed in the order `Memory → 子智能体 → 插件 → MCP → 技能 → 命令 → Hooks` (Memory, Subagents, Plugins, MCP, Skills, Commands, Hooks); the Plugins entry uses the `Blocks` icon and the MCP entry uses the `Cable` icon. Direct servers in the MCP list still use `Server`, distinguishing the navigation capability from a concrete server instance.

```text
Plugin（设置页导航）
└─ 插件（页面标题）
   ├─ Scope：User / Workspace 1 / Workspace 2 / ...
   ├─ Plugins：当前 Scope 已安装插件
   ├─ MCPs：当前 Scope MCP 与待处理状态
   └─ Skills：当前 Scope Skill，按自身与插件来源分组
```

The top Scope and capability Tab are two independent states: switching Scope keeps the current Tab, and switching Tab keeps the current Scope. First entry defaults to User and Plugins. Scope is a strict data boundary shared by the three Tabs; inherited items from other Scopes are not shown.

The top control row places Scope and capability Tabs on the left and the current Tab's search box on the right. When the search box has content, an `X` icon button on its right clears the current Tab's search instead of the browser's native text clear control; the button reuses `Button`'s `icon-sm` size with `rounded-full`, and the icon is `size-3.5`. Plugins searches plugin name and source, MCPs searches server name and configuration content, Skills searches name and description; all three Tabs' searches are case-insensitive. Each Tab keeps its search term independently; switching Scope keeps filtering the new Scope with the current Tab's term. When the Plugin page uses the top search box it does not also show the original internal search boxes of MCPs/Skills; the standalone MCP and Skills settings pages keep their original search interaction.

## Scope semantics

- `User` shows user-installed Plugins, Built-in Plugins, user-direct MCP/Skills, and the MCP/Skills contributed by those Plugins. In the Plugins Tab, Built-in sits below the Installed group with its own count; Built-in does not count toward Installed.
- Workspace shows the Plugins installed in that Workspace, that Workspace's direct MCP/Skills, and the MCP/Skills contributed by those Workspace Plugins.
- The Scope menu only shows currently connectable Workspaces: local directories are hidden when unavailable; a remote identity/target without a matching `remoteSessionId` is treated as unconnected and hidden. Available local Workspaces use `Folder`, connected remote Workspaces use `Cloud`; the trigger button and menu items must use the same icon semantics. When the current selection becomes invalid, the settings page falls back to User scope.
- The ownership of Plugin-contributed resources follows the owning Plugin's install scope; `Skill.scope=plugin` or a Plugin MCP source itself cannot bypass Scope.
- Built-in is determined by the absence of a marketplace install record plus runtime `source=official`, and belongs to User Scope; when an install record exists it takes precedence, and using the official cache must not cause a misclassification as Built-in.
- The host runtime plugin `node-repl-host@spark-plugins-official` is not shown to users: it is the shared node_repl host for Browser Use and Computer Use, with no skill, no listing, and no user-facing enable/disable. The Agent uniformly excludes it from the `plugins/list` and `plugins/overview` (availablePlugins / installedPlugins / restorableBuiltins) projections, via `@spark/shared`'s `isUserFacingPlugin`; Plugins, MCPs, and the plugin store no longer filter it on their own. The host `node_repl` MCP it provides is likewise not shown on the MCPs page: the Agent no longer projects `hostMcpServerNames` in `plugins/list`, and the settings page no longer reads that field, so no `node_repl` row appears under the Browser Use / Computer Use groups and MCP counts exclude it. The protocol schema keeps the optional field only for compatibility with older Agents' strict parsing, and the App ignores its content. The Agent's internal plugin loading, seed, node_repl registration, and process attribution in the resource manager (`resolveOfficialPluginNameByHostMcpServerName`) are unaffected.
- Plugins group titles use base primary text; counts use sm secondary text, so counts do not compete with group names for visual hierarchy.
- The Plugins list icon container uses `bg-background`, distinguished in level from the list's `bg-surface`.
- Clicking a plugin list item opens the inline detail page, reusing the plugin store's `PluginStoreDetailView` (intro, Hero, sample prompts, capability list, and info section) instead of the old simplified management dialog; enable/disable, update, uninstall, and advanced configuration for the installed state keep reusing the same set of actions. Entering detail hides Scope/Tabs/Search and uses the settings page breadcrumb to return to the list.
- The plugin store entry on the Installed title row shows as `New`, using Button's default variant, default size, and `rounded-lg`.
- The top Plugins, MCP, and Skills Tabs display as `Name count`; count uses sm secondary text and updates with the current Scope, search term, and list filter results. The three content panels preload via `forceMount`, while `data-[state=inactive]:hidden` keeps only the active one visible, so all counts load without clicking a Tab and contents never display side by side.
- In the top Tabs, the count uses `text-foreground-subtle` on the active item and the weaker `text-foreground-subtlest` on inactive items; name and count share the same selected state while keeping text hierarchy.
- The MCPs list reuses the Plugins list hierarchy: a borderless `bg-surface` container, `bg-hover` row hover, `bg-background` rounded icon containers, and standalone `bg-border/50` separator elements; MCP status, source badges, authorization, and toggle interactions stay unchanged.
- MCP adopts the same information architecture as Skills and Commands: "direct Installed + one group per Plugin". Direct configuration only enters Installed; Plugin MCPs are grouped by stable `pluginId`, with titles using the normalized Plugin display name and the filtered count. Plugins with the same name but different ids are not merged.
- The global Needs Attention group and flat Plugins grouping are removed. Authorization, connection-failure, and disabled states do not change resource ownership; rows needing attention only sort before normal rows within their own group.
- No User/Workspace, marketplace, or `Plugin` badge is repeated after a Plugin MCP name; the group title already expresses the source. MCP-specific status, authorize button, tool count, and diagnostics remain.
- Plugin-contributed MCP rows lead with the owning plugin's store icon, resolving the listing via pluginId and reusing `PluginStoreAvatar`; when the icon is missing or fails to load, the component's standard fallback is used. Direct MCPs use the Cable icon.
- Plugin Plugins and MCPs group titles uniformly use `h-7 items-center`, keeping the Installed, Built-in, Needs Attention, and Plugins titles at the same height.
- Plugin MCPs does not show the "Manage MCP server configurations used by Spark Agent." page description; Import and New sit to the right of the Installed group title, both following the Plugins New button with default size and `rounded-lg`. The standalone MCP settings page keeps the description and its original top Import/Create action area; remote-sync actions do not move with them.
- When the current Scope truly has no direct installs, Plugins Installed shows the Browse plugins guidance and MCPs Installed shows the New MCP server and Import guidance; when Built-in or plugin-contributed resources exist, the Installed empty guidance is still kept. When a search term is present, each Tab shows only groups with matches: when direct Installed is 0, its title, count, and New/Import actions are hidden together; Built-in, Needs Attention, and per-plugin source groups follow the same rule. When no group has results, only the unified transparent dashed "no matching results" feedback is shown, so an empty search result is not mistaken for not installed.
- The "not yet installed" guidance container shared by Plugins, MCPs, and Skills, and Plugin's no-match/unavailable empty states, all use a transparent background and a `border-border` dashed border so they are not confused with normal `bg-surface` lists; action buttons inside the containers uniformly use `size="lg"`. The Plugin loading state reuses the same container hierarchy and spacing.
- Plugin Skills keeps the "current Scope direct skills + one group per plugin" source structure. The direct-skills group is uniformly named `Installed`, with Scope expressed only by the top selector; skill names are no longer followed by repeated User, Workspace, or Plugin labels. Group titles, list containers, explicit separators, icon backgrounds, and row hover align with MCPs; only Import and New sit on the title's right, with no manual refresh; the list refreshes automatically after data changes such as import, create, sync, or enable/disable complete. Skills has no enabled-state filter menu; the list always includes both enabled and disabled skills in the current Scope. When the current Scope has no direct skills, create-or-import guidance is shown, while plugin skills keep displaying in their plugin groups; empty results from search do not show the install guidance.
- Direct skills in Plugin Skills use the WandSparkles default icon; plugin skills show the plugin icon via the corresponding plugin's marketplace listing, falling back to the default icon when no matching plugin is found.
- Plugin Skills plugin group titles reuse `formatCanonicalPluginName` for name conversion, consistent with the plugin display names in Plugins and MCPs; the `mcp`, `aws`, and `forge` tokens always display as `MCP`, `AWS`, and `Forge`, while internal group keys still use the original normalized names.
- MCP authorization actions uniformly use a `<ExternalLink size-4> Authenticate` link-variant button, explicitly with `text-sky-500 dark:text-sky-400` and corresponding hover colors; `text-brand`, which turns black/white under the Zai theme, must not be used. Direct MCPs and plugin MCPs stay consistent.
- The direct MCP default icon is always Cable; plugin MCPs use the corresponding plugin icon. Both kinds' status dots are uniformly overlaid at the icon container's bottom-right corner and no longer take space on the name row; the parent container is fixed at `size-4 bg-background` with centered content, and the static dot uses `size-2.5`, so the outer size does not jump when switching to the connecting spinner state. Status colors and reason Tooltips stay unchanged.
- Entering the MCP create or edit subpage hides Plugin's Scope, Tabs, and Search toolbar and removes the list-state top spacing; the toolbar is restored after save, delete, or cancel returns to the list.
- The MCP create/edit form reuses the full top Scope menu (User and all Workspaces of the current window), not the simplified Select with only User/Workspace. Opening the create form snapshots the parent's current Scope; the edit form shows the resource's actual ownership, locked, so one edit cannot implicitly migrate configuration. Switching Scope inside the create form only changes this save's target and does not modify the parent Scope; after the form closes, the parent still shows the selection from before the form opened.
- The MCP form's Form/JSON mode switch reuses the settings-segment Tabs from the automation detail's Settings/History: a `bg-surface` rounded shell with a `bg-background` rounded active item; both places are maintained by the same shared component, with no copied visual classes.
- Before saving a new MCP, the concrete workspace target must be resolved from the form Scope first, and the MCP configuration for the corresponding `workspacePath + workspaceIdentity` must finish loading; User uses the current available host's user directory, Workspace writes to the selected Workspace's `.spark/config.json`. During target switching, the previous workspace's path or remote directory service must not be used.
- Workspaces never mix in User resources; User never mixes in any Workspace resources; different Workspaces do not share resource projections either.
- The Workspace list comes from the current window's open workspace tabs, keeping tab order and deduplicating by workspace identity.
- Workspaces display the tab label; the identity key must use `workspaceIdentity?.trim() || workspacePath`.
- User in the Scope menu uses the `Monitor` icon, expressing machine-local user-level configuration; when a username exists, the `User` label is shown only after the username in the dropdown menu. With User selected, the top trigger shows only Monitor and the username, without repeating the label. Without a username, only the localized User text is shown. Workspace keeps the Folder icon and never shows the User label.
- Service calls keep passing the actual `workspacePath`; remote workspaces also pass `workspaceIdentity`, `remoteSessionId`, and `remoteTarget`.
- After the currently selected workspace closes, fall back to User; when the host User depends on is unavailable, show the unavailable empty state instead of starting another runtime.

## Plugins Tab

- Titled `Installed N`, showing only plugins installed in the current Scope.
- Rows show icon, plugin name, and source.
- `New` enters the plugin marketplace; the manage buttons in the marketplace's Installed area also return to this Tab.
- Clicking a normal row opens the reused full plugin detail; list rows directly offer enable/disable, update, and uninstall, without creating a second set of install states.

## MCPs Tab

- Items needing authentication, missing configuration, or with connection errors stay in their direct or Plugin group and are shown first within the group.
- Plugin-contributed MCPs express their source through the concrete Plugin group; authenticatable items offer an `Authenticate` primary action.
- A fixed `New MCP Server / Add a Custom MCP Server` entry creates an MCP in the current Scope.
- Direct MCPs sit in Installed; Plugin MCPs are grouped by concrete Plugin display name; the three pages reuse the same group titles, list containers, spacing, and explicit separator components.

## Skills Tab

- Filter strictly by Scope first, then group by source. Skills owned by the current Scope itself sit under the `User` or workspace group; plugin-contributed Skills are grouped by concrete plugin display name.
- Group titles show counts; each row shows icon, name, description, and more actions.
- `New` only writes to the currently writable Scope, never to plugin-contributed groups.

## State and sequencing

```text
scope/tab change
      │
      ▼
resolve workspace target ──失败──> unavailable empty state
      │
      ▼
request with path + identity
      │
      ├─ target key unchanged ──> commit result
      └─ target key changed   ──> discard stale result

parent scope ── open new ──> form scope snapshot
server owner ── open edit ─> locked form scope
form scope change ────────> resolve form-only target
save ────────────────────> await target config -> persist
cancel/save ─────────────> restore unchanged parent scope
```

The desktop keeps the `desktop-continuous` pipeline; phone remote control keeps the `web-remote-replayable` pipeline. Plugin only consumes existing shared-host services; it does not create new local/remote hosts and does not change snapshot, queue, owner, or reconnect-recovery semantics.

## Responsive and accessibility

- The desktop top row shows Scope and Tabs on the same line; narrow screens may wrap, and Tabs can scroll horizontally.
- The Scope menu is constrained to the visible width on narrow screens; long workspace names truncate but keep the full accessible name.
- All triggers support keyboard operation and visible focus; icon buttons must provide a localized accessible label.
- Use semantic colors, `text-ui-*` font sizes, and existing base components such as Button, Tabs, and DropdownMenu, compatible with light, dark, and Zai themes.

## Acceptance

1. The settings page shows only one "Plugins" (「插件」) capability management entry; no separate Plugin or old plugin marketplace entry appears.
2. Plugin settings content defaults to User + Plugins; the Workspace Sidebar's "Plugins" (「插件」) opens the standalone plugin marketplace main page.
3. The Scope menu lists User and all open workspaces, isolated by workspace identity.
4. The three Tabs' selections survive Scope switches, and lists show only the target Scope's data; plugin-contributed MCP/Skills must be associated with the current Scope's Plugin install records.
5. The top search box uses the per-Tab placeholder and filter rules; the three Tabs' search terms are independent of each other and keep filtering the current Scope after Scope switches.
6. Operable on both desktop and mobile Web; no new runtime is added and the remote replayable boundary is not broken.
7. After the parent selects User or any Workspace, opening New shows the form in the same Scope; the create form can select from the full Scope list, switching does not change the parent selection, and saving writes to the form's selected target. The edit form shows the MCP's actual ownership and cannot migrate it.

## Standalone settings page consolidation

- The settings sidebar registers seven formal sections under Agent capabilities: `memory`, `subagents`, `plugin`, `mcp`, `skill`, `commands`, `hooks`, as registered in `settingsPageConfig.ts`; `plugin`, `mcp`, and `skill` share the same capability management shell. The Plugin page keeps its three Tabs: Plugins, MCPs, Skills; the standalone MCP and Skill sections lead directly to the same MCP/Skill lists without duplicating list, Scope, search, or CRUD implementations.
- Entries reusing the same shell share the Scope state model: User/Workspace filtering, plugin-contributed resource ownership, and remote workspace identity passing must stay consistent. The standalone MCP/Skill pages hide the switchable capability Tabs but keep a vertical divider to the right of Scope plus the read-only `MCPs N` / `Skills N` count text, with search and the corresponding list still shown on the right; counts update with the current Scope and search results.
- The old `customize` is no longer kept; encountering that value is cleaned up as an invalid settings section with fallback; historical `plugins` migrates to `plugin`, historical `skills` migrates to `skill`, and `mcp` becomes a formal entry directly.
- `McpSettingsSection` and `SkillsSection` keep only the Plugin-embedded mode; the standalone pages' dedicated title descriptions, internal search, old grouped lists, Scope labels, and header action layouts are removed.
- MCP/Skills loading, editing, importing, creating, enabling/disabling, deleting, authenticating, diagnostics, and remote-sync capabilities stay unchanged; they still execute through the actual `workspacePath` and isolate via `workspaceIdentity?.trim() || workspacePath`.
- This consolidation only changes settings navigation and the display component contract; it does not modify MCP/Skills services, protocols, or persistence formats, nor the desktop continuous and phone replayable pipelines.
- The manage buttons in the plugin marketplace's Installed area go directly to the settings page's "Plugins" (「插件」) Plugins Tab; the marketplace no longer maintains a separate "manage installed" second-level page, avoiding two coexisting sets of installed lists, filters, and detail entries.

# Commands capability integration

- Plugin management exposes three capability tabs: Plugins, MCPs, and Skills. Commands is not a Plugin-page tab.
- Commands remains an independent Settings entry and continues to reuse the shared scoped capability shell. Plugin-provided commands remain visible there in plugin groups.
- The parent User/Workspace scope controls both visible commands and the default destination for newly created commands. User scope includes direct user commands and commands from user-scoped plugins; Workspace scope includes direct project commands and commands from workspace-scoped plugins.
- New/Edit Command reuses the same `PluginScopeMenu` as the parent capability header. New inherits the parent scope and may select another available scope; Edit shows the command's persisted scope and disables scope migration. The form menu aligns to the end.
- Commands use the same header, search, loading, empty-search, empty-install, grouped-list, background, separator, icon, and action sizing conventions as Skills.
- Direct commands appear under Installed. Plugin commands are grouped by their canonical plugin display name and use the corresponding plugin icon when available.

## 2026-09-16 Plugin localization and add entry points

The Plugins management list and enable/disable feedback resolve store listings by full pluginId, with names and descriptions using the same localization resolution as the store; missing translations fall back to the original text. Same-name plugins from different marketplaces do not share metadata. Plugins search matches the current-language name/description plus the original name, ID, and marketplace, case-insensitively; it shares the marketplace's full-pinyin and first-letter matching for Chinese names (e.g. feishu, fs), also supported in the English UI; see [搜索约定](plugin-creator.md#插件搜索).

In the User view, the original New button becomes an "Add" ("添加") menu offering "Create plugin" ("创建插件") and "Add plugin marketplace" ("添加插件市场"); Create only prefills the official plugin-creator Skill reference, and Add marketplace goes through the store's unified dialog. The Workspace configuration view keeps no marketplace entry. Contract and acceptance: see [插件创建入口](plugin-creator.md).
