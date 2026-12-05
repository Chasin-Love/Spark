# 14: Unify legacy sync entries and delete the legacy dialogs

Status: done

**Parent:** [Data sync: push local config to a remote device](../../remote/data-sync.md)

**What to build:** Change all 6 existing sync entries to open the new data sync dialog, located at the corresponding device and category, so one kind of sync has one UI and one behavior. When entered from the connection wizard, the Header or the sidebar project menu, the dialog knows the current project, so MCP pushes also map workspace paths per project. When entered from a settings page, MCP pushes only do home rewriting. SSH, WSL and Docker remote projects all show these entries. Delete the old skills, MCP and plugins sync dialogs and their dedicated logic.

**Blocked by:** [06: MCP server category](06-mcp-category.md), [07: inline plugin category](07-inline-plugin-category.md), [08: marketplace plugin category](08-marketplace-plugin-category.md)

| Entry                           | Device opened           | Initial category            | workspace mapping |
| ------------------------------- | ----------------------- | --------------------------- | -------------- |
| Connection wizard "one-click sync" dropdown | Just-connected device | Selected item (skills / MCP / plugins) | Yes |
| Header more menu                | Device of the current workspace | Selected item           | Yes             |
| Sidebar remote project menu     | Device of that project  | Selected item               | Yes             |
| Sync button on skills, MCP, plugins settings pages | Current target device | Corresponding category      | No              |

## Acceptance criteria

- [x] All 6 entries open the new dialog with the device and initial category passed in; entries with project context also pass the local and remote workspace paths, and MCP pushes rewrite the workspace accordingly.
- [x] Entries on the skills, MCP and plugins settings pages do not pass workspace paths. The MCP settings page entry only does home rewriting, not workspace rewriting.
- [x] The display conditions of the connection wizard, Header and sidebar project menu entries cover SSH, WSL and Docker remote tabs (settings page button conditions adjusted in 15); entries are only available when the device is online, and no connection is established just to show an entry.
- [x] Entries resolve sourceServerId from the tab's workspace identity (`getWorkspaceSourceServerId` or `parseRemoteWorkspaceIdentity`). When an old-format remote tab cannot resolve a sourceServerId, the entry is not shown.
- [x] Delete the old skills, MCP and plugins sync dialogs, plus the helper code that only served them and the old "list remote state" style APIs. Write-permission prechecks, refresh logic and marketplace orchestration were already moved into the new structure in earlier tickets; this ticket does not rewrite them.
- [x] Delete the old dialogs' unit tests or migrate them to the new dialog's seams. E2E that referenced the old entries (including WPL-011) now asserts the new dialog, with the case catalog and coverage matrix updated in sync.
- [x] In the old skills, MCP and plugins sync specs, mark the parts superseded by the data sync spec; fix the stale `enable` field description in the MCP spec.
- [x] Write tests first, then change code.

## Verification

- Seam 2: the dialog opened by each entry lands on the correct device and category; with project context, MCP comparisons use the workspace-rewritten config; entering from the MCP settings page only does home rewriting; Docker remote tabs show the entries; old-format remote tabs do not show entries.
- Seam 3: open the dialog from each of the 6 entries, assert it is the new dialog with the correct device and category; a global search confirms the old dialog components have no references left.
