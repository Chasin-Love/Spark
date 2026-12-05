# task-row-hover

The display module for session row hover cards. The sidebar's four session row kinds (by project, pinned, timeline, by group) share one card, avoiding per-kind field and trigger logic.

Intent:

- On hover, show the task's real working directory, recent activity, and current HEAD, instead of making the user guess from the worktree icon or inline metadata.
- The card is read-only: it modifies no task, workspace, or Git state, and writes no store.

Invariants:

- Local and remote sessions both mount the card; remote tasks show the device badge but not the address, connection type, connection state details, or settings entry. Project identity details remain carried only by the project entry and session header.
- Local tasks fixedly use \`useBaseWorkspaceServices()\` for local home and Git; they must not inherit a remote session because a same-path remote tab is active. Only remote tasks use \`useWorkspaceServicesResolution\`.
- Path and Git queries use the task's \`cwd ?? workspacePath\`; a worktree task's \`workspacePath\` is the project primary directory and must not be used for display or Git queries.
- The label and worktree name come from the task's \`worktreeRoot\`, the same source as the header capsule and inline icon.
- The Git snapshot is queried once after the card opens; it is dropped on close, no polling.
- When the remote is unconnected (\`rpcReady=false\`), no \`system.info\` or Git request is sent; the raw remote path shows and the branch hides; the card itself still shows.
- With \`hoverEnabled=false\` (phone remote / Web remote), project, pinned, and timeline rows do not mount it; grouped rows are explicitly disabled via \`disabled\`; it does not mount during group dragging.

Intersection with other modules:

- Row components (\`TaskListItem\`, \`ProjectTaskSidebar\`'s grouped row) only pass task facts and row elements in; trigger, positioning, and close all live in this module.
- \`WorkspaceHeaderSections\`' header card is another display surface, and field measures should stay consistent; do not copy field derivation into row components.
- Behavior spec: \`docs/ui/task-row-hover-details.md\`; worktree naming rules: \`docs/git/worktree.md\` §3.7.
