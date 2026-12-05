import type {
  ConversationWorkspaceTargetParams,
  ResolveConversationWorkspaceTarget,
} from "@/conversation-workspace-target/contract.js";

/** Root injects read-only queries and existing open operations from the current window, reading the latest facts on every call. */
export function exampleConversationWorkspaceTarget(
  resolve: ResolveConversationWorkspaceTarget,
  ports: ConversationWorkspaceTargetParams,
) {
  return resolve(ports);
}
