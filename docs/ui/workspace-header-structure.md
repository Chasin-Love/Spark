# Workspace Header Structure

Update the `packages/ui` workspace header to a left/right split structure:

- Left: task name, project name, editor quick button, more menu
- Right: editor quick button, terminal toggle button, side panel toggle button

Design constraints:

- Task name as the primary title, project name as secondary info
- Terminal and browser entries become icon-only, visually aligned with the sidebar collapse/expand button
- The editor quick button shows the most recently selected editor's icon; the main button opens the current workspace directly, the arrow button drops down to switch and persists the choice; the file manager entry stays in the more menu
- The Workspace header does not show the status panel toggle; the status panel's expand / collapse is handled by the panel's own collapse button and mini summary row
- The new-task draft state (`activeTaskId === null`) does not show the full Workspace header; the draft main input area keeps exclusive top attention, with only the help entry and Terminal toggle kept at the top-right of the desktop lightweight title bar, until the first send creates a stable task, after which the header, workspace context and task menu return
- The draft Terminal entry reuses the same button, shortcut hint, selected state and toggle behavior as the session state; on macOS/normal desktop it sits next to the help entry, on Windows/Linux next to the custom-drawn merged menu. Mobile Web remote does not add this desktop title bar entry
- The side panel toggle keeps only the icon and does not show the Git `+added -removed` change summary; the Git change summary and commit / push entries are consolidated into the Chat status panel's Git Tools
- The more menu centralizes copying of the file manager, paths, task and link IDs for troubleshooting
- The "Open provider config" menu item uses plain text, reusing the currently selected external app at top-right without maintaining its own editor state
- Remote window behavior is not covered here (this round is local desktop windows only)

Current menu items:

- macOS: Open in Finder
- Windows: Open in File Explorer
- Other platforms: Open in File Manager
- Copy path
- Copy task ID
- Copy trace ID
- Copy session ID
- Copy log path
- Open provider config
