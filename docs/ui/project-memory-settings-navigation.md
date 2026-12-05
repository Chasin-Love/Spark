# Settings Project Memory Layered Navigation

## Problem Summary

The Settings Project Memory viewer needs to view the corresponding Memory files per Workspace Scope, and to open the real files directly with the user-chosen editor.

Memory reuses the capability settings' Scope interaction, but provides only Workspace Scope, not User Scope:

```text
Workspace Memory toggle
  └─ Workspace Scope + current memory count + refresh
       └─ All Memory files of the current Workspace
            └─ Editor button opens the real file
```

## Product Contract

### Workspace Scope and File List

- The "Workspace Memory" toggle card is fixed above the Scope toolbar; it is the Memory feature entry setting.
- The toggle card uses a single concise description: "Save and reuse long-term context in the workspace, effective in new sessions. Enabling it may increase model calls and Token cost.", without repeating a separate cost-hint paragraph.
- After the catalog loads, the first Workspace is selected by default; the Scope menu lists only Workspaces with a Memory catalog, with no User option. Project names prefer the real names from the app's open-Workspace and recent-Workspace records, preserving original case and characters.
- The Scope menu follows the most-recently-used order of `settings.json.recentProjects`; Memory Workspaces matchable by project directory name are ordered first by that order, unmatched historical Memory keeps the catalog's original order appended at the end. A Workspace currently open but not yet written into `recentProjects` only supplements its name and end position, without overriding the settings order.
- The Scope toolbar reuses MCP's buttons, menu width, Workspace icon and selected state, showing Scope, a separator and the current Workspace's Memory count on the left in turn, and filename search on the right; the refresh entry sits right of the `「文件」 (Files)` group title.
- Switching Scope directly replaces the file list below, without a project list or breadcrumb second-level navigation. Scope expresses the effective scope of Memory for the project, not its physical storage location; the underlying files can still live in User Home.
- Search filters only the current Scope's filenames, case-insensitively; the query is preserved when switching Workspace. With no matches, hide the "Files" group title and list, showing the unified search empty state.
- The list visuals stay consistent with the settings page's MCP, Skills, Hooks resource lists: the `「文件」 (Files)` group title uses the unified `h-7` height; the list container has no outer border and uses `bg-surface`, with independent `bg-border/50` separators between rows.
- File icons use a `size-9`, `rounded-xl`, `bg-background` icon container; row hover uses `bg-hover`.
- The count includes all `.md` files the catalog returns in that project directory, including `MEMORY.md`.
- Projects keep the service's most-recent-update descending order, without re-sorting in the UI.

### Memory File List

- The list flatly shows all files the catalog returns; `MEMORY.md` is an ordinary selectable item, no longer a virtual parent node.
- Each file reuses `FileDisplayIcon`, showing a file-type icon by extension; the file row shows information only, without reading or expanding the Markdown body.
- The middle of the file row shows the filename and update time on two lines: the filename uses the UI font, `font-medium` primary text, the update time uses secondary small text; an independent editor segmented menu is kept on the right.
- The Memory file group title uses the unified `h-7` height; the file list uses a borderless `bg-surface` container with independent separators.
- The right side of each file row reuses the top toolbar's `WorkspaceEditorButtonGroup`: the main button shows the current editor icon and opens the file directly, the down arrow selects another editor.
- File rows show no expand arrow and set no expanded state; buttons and the row body keep independent interaction.
- The file-row body is not an expandable button; only the native editor button group on the right is operable. The main button opens the real file with the current editor, the arrow menu switches the editor

### Scrolling Contract

- Consistent with the Settings Plugin list/detail, the Settings main content area uniformly owns vertical scrolling, without locking outer scrolling for the Memory viewer.
- The Memory toolbar and file list participate in the same page scroll chain.
- No second vertical scrollbar is created inside the viewer, and no fixed card header is used.

### Refresh

- The Scope toolbar keeps an explicit refresh entry.
- After refresh, if the current Workspace still exists, keep the selection; when the current Workspace disappears, automatically select the new first item.

### Empty and Loading States

- catalog loading, no-saved-memory and local-view-only hints uniformly use a transparent-background `rounded-xl border border-dashed border-border` hint container; when the feature is off, only the toggle card above is shown, with no extra hint container rendered.
- The empty state does not fake a Workspace Scope, provides no create entry, and does not change the existing Memory data source.

## State and Events

```text
memories(workspaceId)
  ├─ selectScope(nextWorkspaceId) ─────────> memories(nextWorkspaceId)
  ├─ open(file, editor) ───────────────────> external editor
  └─ refresh
       ├─ workspace exists ────────────────> memories(workspaceId)
       └─ workspace missing ───────────────> memories(firstWorkspaceId)
```

The UI's Scope selection exists only while `MemorySettingsSection` is mounted, and is not written into settings, localStorage, Host, Runtime or the catalog service.

## Platform and Architecture Boundaries

- Desktop Settings still reads the current local profile fixedly through the local Base Host.
- Memory directory resolution and the pre-open `stat` likewise fixedly use the local Base Host; when the currently active SSH, WSL or Docker
  workspace is in use, local Memory paths must not be handed to a remote Host.
- The catalog returns each file's real absolute path; the file button hands that path to the existing `IPlatformService.openInEditor`, and the Renderer does not join paths itself.
- Web Remote / Mobile still shows only the toggle and the "Go to the local desktop app to view" hint, without calling the catalog.
- Do not aggregate SSH, WSL, Docker, custom-agent or external-storage Memory.
- Do not modify `memoryEnabled`'s app-global persistence and session materialization semantics.
- Do not add protocol, watcher, polling, inline read, delete, search or export capabilities.

## Responsive and Accessibility

- Desktop and phone widths use the same Scope and file-list semantics, without changing the information architecture by breakpoint.
- Scope uses native menu keyboard semantics; Memory file rows are static information containers, and the editor button group uses native button keyboard semantics.
- Folder/FileText icons only aid recognition; the Workspace name and filename remain the main body of the accessible name.
- Long Workspace names and long filenames may both be truncated, without showing a Tooltip.
- All copy uses i18n; all colors, font sizes, spacing and radii use `DESIGN.md`'s semantic tokens.

## Acceptance Cases

| ID    | Setup                           | Action           | Assertions                                                                                     |
| ----- | ------------------------------- | ---------------- | ---------------------------------------------------------------------------------------------- |
| PMN01 | Desktop, Memory on, two projects  | catalog ready    | Toggle on top; Scope defaults to first item with no User; toolbar shows count; current Workspace files shown directly below |
| PMN02 | Scope menu contains multiple Workspaces    | Switch Workspace   | File list replaced by target Workspace content, no project list or breadcrumb appears |
| PMN03 | Current Workspace file list         | View and use a file row | File-type icon, name, update time and the right editor segmented menu correct; main button opens the real path, down arrow selects another editor |
| PMN04 | A non-first Workspace selected          | Explicit refresh         | Selection kept while the Workspace still exists; new first item selected when it disappears |
| PMN05 | catalog loading, empty or error | Load, retry       | loading/empty use the unified transparent dashed container; errors keep clear feedback and an explicit refresh entry |
| PMN06 | Web Remote / Mobile             | Open Memory      | Only the toggle and local-view hint shown, zero catalog calls |
| PMN07 | File list exceeds viewport                | Scroll             | Only the Settings main content area scrolls vertically |

## Pruning

- Do not enumerate Runtime, provider, desktop continuous and mobile replayable message combinations: this change does not touch Runtime or protocol, using only zero-call invariants to prove isolation.
- No new service filesystem equivalence classes: directory containment, symlink, concurrent delete, atomic update and the 5 MiB limit stay covered by `memoryService.test.ts`.
- Do not keep old selector, virtual tree, collapse and roving-focus cases: those interactions leave the product contract, replaced by the native button-list keyboard semantics.
