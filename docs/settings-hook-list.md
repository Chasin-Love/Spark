# Settings Hook list

Hooks stays its own settings entry, never folded into the plugins page. The page reuses the
Scope, search, group headers, list container and empty-state information architecture of Plugins, MCPs, Skills and Commands.

## Scope and sources

- The top is `<Scope> | Hooks {count}`, with a search box on the right.
- Scope uses the shared `PluginScopeMenu`: User shows user config and user plugin Hooks; Workspace shows
  the current workspace config, compatibility sources and Hooks provided by plugins installed in that workspace.
- `workspaceIdentity?.trim() || workspacePath` isolates workspace state; `workspacePath` is used only for read/write paths.
- The read/write target is decided only by the selected Scope entry (`resolveHookScopeTarget`): with a local project selected, identity is empty and the local service runs,
  never borrowing the active chat workspace's remote identity; User with no project selected keeps the current workspace route.
- Workspace Hooks may be managed, but per the security contract of `docs/hooks-runtime-contract.md` they never enter the Agent runtime.
- The create form inherits the parent Scope; the edit form shows the persisted Scope and cannot migrate it. Scope sits at the form card's top right,
  using the horizontal `Scope + PluginScopeMenu` structure, right-aligned, consistent with the MCP and Command forms.

## Grouping

`New` sits at the right of the `Installed` group header; the header row reuses the Commands `flex flex-wrap items-center justify-between gap-3` layout with no fixed height. After a search, only groups with visible rows show, never keeping
empty headers like `Installed 0`; with no search and an empty Installed, that group is kept as the create entry.

1. `Installed`: Hooks managed directly by Spark under the current Scope.
2. Each plugin gets its own group: the header uses the plugin's normalized name, rows are read-only, and enable/disable stays managed by the plugin settings.
3. `Legacy`: `.agents` / `.claude` compatibility sources, offering an Import action.

`Installed` and `Legacy` are UI group names and must be internationalized through `settings.hooks.group.*`; plugin group headers come from plugin names and are not translated. Hook Event is a config protocol identifier and also keeps its original value.

When a plugin's Scope metadata is unknown, the Hook stays under both User and Workspace, showing "作用域未知" (scope unknown), avoiding
a forged source or a silent loss.

## Hook item

- The main title is the Hook Event (for example `PreToolUse`), no longer the matcher.
- The second line shows a command or script summary, truncated to one line, using `font-mono text-ui-sm text-foreground-subtle`.
- Direct config and Legacy use the `Anchor` default icon consistent with the settings menu; plugin Hooks use their plugin's icon,
  falling back to `Anchor` the same way when the plugin icon is unavailable.
- Direct config shows a toggle on the right, clicking the whole row enters edit; Legacy shows Import; plugin Hooks are read-only with no toggle.
- Scope and plugin names are not repeated inside a row; matcher, runner and other details stay in the edit or read-only detail semantics.
- The list uses `rounded-xl bg-surface`, and inter-row dividers are independent `h-px bg-border/50` elements.
- No content, loading and no search results uniformly use a dashed container with a transparent background.

After modifying a Hook, unused deferred draft sessions still close; sessions already running or historical keep using the snapshot captured
at startup.
