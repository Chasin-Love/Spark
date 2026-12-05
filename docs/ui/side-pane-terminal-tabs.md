# Side Pane Terminal Tabs

## Background

The workspace now has a bottom Terminal panel and right-side side pane tabs. The user wants to create a Terminal tab directly from the side pane's `+` menu, so a terminal can sit alongside Browser, Review, Code Viewer and other content in the right tab container.

## Behavior definition

- The side pane gains a `terminal` tab type.
- Every click on Terminal in the `+` menu creates a new side pane Terminal tab; no singleton reuse.
- The outer side pane Terminal tab is named after the current workspace:
  - the first: `workspace-name`
  - the second: `workspace-name 2`
  - the third: `workspace-name 3`
- The workspace name comes from the last directory segment of the current workspace path; if it cannot be resolved, fall back to `Terminal`.
- Each side pane Terminal tab maps to an independent terminal instance, with no nested terminal tabs inside and no second-level new-terminal button.
- A side pane Terminal tab reuses the underlying `TerminalSession` capability, so xterm themes, link opening and copy-paste behavior still work.
- The bottom Terminal panel keeps its original behavior and shares no terminal session state with side pane Terminal tabs.
- Closing a side pane Terminal tab unmounts the `TerminalSession` inside that tab and releases the corresponding terminal process; switching to another side pane tab or collapsing the side pane keeps it mounted, without interrupting running commands.

## Compatibility boundaries

- Workspace-level naming keeps using the current workspace path; remote/local service isolation is still carried by the current window services and the `workspaceIdentity` context.
- A remote workspace keeps creating terminals through the current window's services and `workspacePath`, with no new independent Agent runtime, local host or SSH/WSL/Docker session.
- This feature only changes the UI hosting position; it does not modify the Spark session/task realtime message flow and does not touch the `desktop-continuous` / `web-remote-replayable` transport boundary.
- Phone Web remote control reuses the existing side pane overlay render path; the Terminal tab does not change replayable restore semantics.

## Implementation entries

- `packages/ui/src/lib/workspaceSidePane.ts`: add the `TerminalSidePaneTab` state type and creation function.
- `packages/ui/src/hooks/useAppPanels.ts`: add the handler that opens a Terminal side pane tab, generating a unique title from the workspace name.
- `packages/ui/src/app-shell/AnimatedSidePanePanel.tsx`: wire the single-instance Terminal into the `+` menu and the tab content area.
- `packages/ui/src/SidePaneTerminalPane.tsx`: hosts a single `TerminalSession` without embedded tabs.
- `packages/ui/src/app-shell/SidePaneTabTrigger.tsx` / `SidePaneTabOverview.tsx`: add the title, icon and search tag.
