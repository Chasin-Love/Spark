import { getWorkspaceSourceServerId } from "@/conversation-workspace-target/sourceIdentity.js";

/** The old sync entries (connection wizard, Header, sidebar project menu, settings page) show only on these three kinds of Source remote. */
const DATA_SYNC_ENTRY_TARGET_KINDS: ReadonlySet<string> = new Set(["ssh", "wsl", "docker"]);

export function isDataSyncEntryRemoteTarget(target: { kind: string } | null | undefined): boolean {
  return Boolean(target && DATA_SYNC_ENTRY_TARGET_KINDS.has(target.kind));
}

/**
 * The old entries resolve the data sync dialog's device from the tab's workspace identity.
 * A remote tab in the old format (non-server identity) cannot resolve a sourceServerId, returns null, and the entry is not shown.
 */
export function resolveDataSyncEntrySourceServerId(tab: {
  workspacePath: string;
  workspaceIdentity?: string | null;
  remoteTarget?: { kind: string } | null;
}): string | null {
  if (!isDataSyncEntryRemoteTarget(tab.remoteTarget)) return null;
  return getWorkspaceSourceServerId({
    workspacePath: tab.workspacePath,
    workspaceIdentity: tab.workspaceIdentity?.trim() || undefined,
  });
}
