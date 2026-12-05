export type TaskNavigationWorkspaceResult =
  | { accepted: true; openedLocalTab: boolean }
  | { accepted: false; reason: "remote_attachment_missing" };

export function ensureTaskNavigationWorkspace(params: {
  workspacePath: string;
  workspaceIdentity?: string;
  activateTabByPath: (workspacePath: string, options?: { workspaceIdentity?: string }) => boolean;
  addLocalWorkspaceTab: (workspacePath: string) => void;
}): TaskNavigationWorkspaceResult {
  const workspaceIdentity = params.workspaceIdentity?.trim();
  if (
    params.activateTabByPath(
      params.workspacePath,
      workspaceIdentity ? { workspaceIdentity } : undefined,
    )
  ) {
    return { accepted: true, openedLocalTab: false };
  }

  if (workspaceIdentity) {
    // A remote workspace's identity expresses only isolation identity; no SSH/WSL/Docker
    // attachment can be rebuilt from it. With no matching tab in the current window it must fail closed, avoiding pseudo-remote tabs that cannot connect.
    return { accepted: false, reason: "remote_attachment_missing" };
  }

  // Automations is a cross-project list, and the local workspace a run history belongs to may already be closed.
  // With only activate attempted, a failure would still close Automations, leaving the user in the current project's old conversation.
  params.addLocalWorkspaceTab(params.workspacePath);
  return { accepted: true, openedLocalTab: true };
}
