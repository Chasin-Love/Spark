import type { WorkspacePurpose } from "@spark/shared";

/** Remote no-project chats keep only historical data, and do not enter any UI navigation or restore candidates. */
export function isRemoteConversationWorkspace(target: {
  workspacePurpose?: WorkspacePurpose;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  remoteTarget?: unknown;
  kind?: string;
}): boolean {
  return (
    target.workspacePurpose === "conversation" &&
    Boolean(
      target.kind === "remote" ||
      target.remoteTarget ||
      target.remoteSessionId ||
      target.workspaceIdentity?.trim(),
    )
  );
}
