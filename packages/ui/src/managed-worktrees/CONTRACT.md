# managed-worktree-ui

Renderer components and hooks for managed worktrees; spec: \`docs/git/worktree.md\` §3. The management dialog lives in the \`project-sidebar\` module.

- \`WorktreeToggle\` / \`WorktreeBranchPicker\`: the worktree checkbox and branch picker in the new-task composer header. State lives in the session store's draft field (\`draftWorktree\`), reset to off on each new draft; branch picking only records the start point and does not switch the main directory.
- \`useManagedWorktreeCreations\` / \`useManagedWorktreeSettlements\`: mirror the local Host's pushed creation records and settlement events fixedly from base services, not switching services with the remote workspace. Records live only in Host memory and are the creation phase's only data source; no subscription when base provides no worktree capability.
- \`ManagedWorktreeCreationView\`: the user message and progress card after send and before session creation, plus retry / continue without worktree / give up on failure. After creation succeeds, the session store's \`worktreeHandoff\` overlays the session until the session timeline shows content or the subscription errors.
- \`WorktreeCreatedMarker\`: the "worktree created" item in session history (a timeline marker written by the CLI).
- \`ForkDestinationMenu\` + \`ForkDestinationContext\`: the assistant row's two fork menu items; when the parent task is in a worktree the first item is "Fork in current worktree". \`SessionPane\` provides the memoized context value.
- \`useTaskWorktreePlacement\`: the session's cwd, worktree root, and availability, reading only Host tasks-index task metadata (\`useWorkspaceActiveTaskState.ts\`'s \`useIndexedTaskMeta\`, the same data source as the session header), never the renderer task list cache.
- Type dependencies on the service layer go only through \`contract.ts\`.
