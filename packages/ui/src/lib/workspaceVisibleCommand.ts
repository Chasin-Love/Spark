export function runWorkspaceVisibleCommand({
  isWorkspaceVisible,
  onReturnToWorkspace,
  run,
}: {
  isWorkspaceVisible: boolean;
  onReturnToWorkspace?: () => void;
  run: () => void;
}) {
  if (!isWorkspaceVisible) {
    // The settings page only covers the workspace, and the underlying App still responds to quickpick/shortcuts.
    // If workspace commands such as sidebar, terminal and file search were executed directly, the state would change in the covered underlying layer, and to the user it would look like the command had no effect.
    // Here we first switch back to the workspace and then execute the command, so the user sees the command result immediately.
    onReturnToWorkspace?.();
  }

  run();
}
