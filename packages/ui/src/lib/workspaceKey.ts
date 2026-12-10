/**
 * Identity/isolation semantics uniformly use workspaceIdentity; old local callers without an identity fall back to the path.
 * It does not include remoteSessionId: that describes a connection instance and does not change workspace identity.
 */
export function getWorkspaceKey(workspacePath: string, workspaceIdentity?: string | null): string {
  return workspaceIdentity?.trim() || workspacePath;
}
