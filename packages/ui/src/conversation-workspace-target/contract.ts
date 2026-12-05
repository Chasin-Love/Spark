/** Describes only the read-only view needed for resolution; a tab's lifecycle is still managed by the window store. */
export interface ConversationWorkspaceTab {
  readonly kind: "workspace";
  readonly workspacePath: string;
  readonly workspaceIdentity?: string;
  readonly workspacePurpose?: "project" | "conversation";
  readonly remoteSessionId?: string;
  /** Used only to judge remote tabs; an old remote tab with only remoteTarget also cannot release the project binding. */
  readonly remoteTarget?: unknown;
}

export interface ConversationWorkspaceTarget {
  workspacePath: string;
  /** Remote uses the existing stable identity; local continues to take the workspacePath fallback. */
  workspaceIdentity?: string;
}

/** Root injects existing operations; ownership of the store, connections, or persistence is not transferred. */
export interface ConversationWorkspaceTargetParams {
  getTabs: () => readonly (ConversationWorkspaceTab | { readonly kind: "settings" })[];
  activeWorkspacePath: string | null;
  activeWorkspaceIdentity: string | null;
  getRemoteSessionSourceServerId?: (remoteSessionId: string) => string | undefined;
  openRemoteConversation?: (remoteSessionId: string, sourceServerId?: string) => Promise<void>;
  resolveLocalConversationWorkspacePath: () => Promise<string>;
}

/**
 * Returns directly when already in a local conversation; remote refuses to release the project binding.
 * Rejects on port failure, unknown Source, or missing target, without falling back to local. Retry is taken up by the open port;
 * the resolver emits no events, writes no persistence, and saves no request state.
 */
export type ResolveConversationWorkspaceTarget = (
  params: ConversationWorkspaceTargetParams,
) => Promise<ConversationWorkspaceTarget>;
