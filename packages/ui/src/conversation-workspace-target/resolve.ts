import { resolveWorkspaceKey } from "@spark/shared";
import type {
  ConversationWorkspaceTab,
  ConversationWorkspaceTarget,
  ConversationWorkspaceTargetParams,
} from "@/conversation-workspace-target/contract.js";

/** Resolves the local "work outside a project" target; remote projects do not offer this operation. */
export async function resolveConversationWorkspaceTarget(
  params: ConversationWorkspaceTargetParams,
): Promise<ConversationWorkspaceTarget> {
  const activeWorkspaceKey = resolveWorkspaceKey({
    workspacePath: params.activeWorkspacePath ?? "",
    workspaceIdentity: params.activeWorkspaceIdentity ?? undefined,
  });
  // When the local identity is empty it cannot wildcard-match a same-path remote tab, otherwise it would wrongly trigger remote protection; match by the full workspaceKey.
  const activeTab = params
    .getTabs()
    .find(
      (tab): tab is ConversationWorkspaceTab =>
        tab.kind === "workspace" && resolveWorkspaceKey(tab) === activeWorkspaceKey,
    );
  // A remote project does not allow releasing the project binding; the entry is hidden, and this blocks a stale callback here, so the execution device cannot be switched silently.
  if (
    activeTab &&
    (activeTab.remoteTarget || activeTab.remoteSessionId || activeTab.workspaceIdentity)
  ) {
    throw new Error("Remote projects require a project workspace");
  }
  if (activeTab?.workspacePurpose === "conversation")
    return { workspacePath: activeTab.workspacePath };
  return { workspacePath: await params.resolveLocalConversationWorkspacePath() };
}
