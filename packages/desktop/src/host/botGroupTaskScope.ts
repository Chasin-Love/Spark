import type { WindowHostAttachmentScope } from "@spark/shared";

/** Group control reuses the already-verified attachment; an RPC caller must not declare a different remote session. */
export function bindBotGroupTaskScope<T extends object>(
  params: T,
  scope: WindowHostAttachmentScope,
): T {
  // Source settings have no workspace/task permission, so the remote branch must not read route fields that do not exist.
  if (scope.kind === "source-settings") {
    throw new Error("Source settings attachment does not provide bot task routing");
  }
  return scope.kind === "local"
    ? params
    : {
        ...params,
        workspacePath: scope.workspacePath,
        workspaceIdentity: scope.workspaceIdentity,
        remoteSessionId: scope.remoteSessionId,
      };
}
