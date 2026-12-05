import { createOpenInEditorRemoteTarget } from "@spark/shared";
import { useMemo } from "react";
import { useOptionalTabStore } from "@/store/TabStoreProvider.js";
import {
  isWorkspaceTab,
  type WindowTabState,
  type WorkspaceTabState,
} from "@/store/tabStore.js";

export interface WorkspaceOpenInEditorScope {
  workspacePath?: string;
  workspaceIdentity?: string;
  workspaceRemoteSessionId?: string;
}

export function resolveWorkspaceOpenInEditorTarget(
  tabs: readonly WindowTabState[],
  scope: WorkspaceOpenInEditorScope,
) {
  if (!scope.workspacePath) {
    return { isRemoteWorkspace: false, remoteTarget: undefined };
  }

  const requestedIdentity = scope.workspaceIdentity?.trim() || undefined;
  const requestedRemoteSessionId =
    scope.workspaceRemoteSessionId?.trim() || undefined;
  const workspaceKey = requestedIdentity || scope.workspacePath;
  const matches = tabs.filter(
    (tab): tab is WorkspaceTabState => {
      if (!isWorkspaceTab(tab) || tab.workspacePath !== scope.workspacePath) {
        return false;
      }

      const tabWorkspaceKey = tab.workspaceIdentity?.trim() || tab.workspacePath;
      const tabRemoteSessionId = tab.remoteSessionId?.trim() || undefined;
      return (
        (!requestedIdentity || tabWorkspaceKey === workspaceKey) &&
        (!requestedRemoteSessionId || tabRemoteSessionId === requestedRemoteSessionId)
      );
    },
  );
  // Reason for the fix: remote file actions used to carry only a Linux path, and the renderer could not tell which SSH/WSL target it belonged to;
  // when identity/session is already provided it matches exactly; the legacy call extracts the existing redacted target only when exactly one workspace matches.
  const matchedTab = matches.length === 1 ? matches[0] : undefined;
  const hasRemoteMatch = matches.some((tab) =>
    Boolean(tab.workspaceIdentity || tab.remoteSessionId || tab.remoteTarget),
  );
  const remoteTarget = matchedTab?.remoteTarget;
  return {
    isRemoteWorkspace: hasRemoteMatch,
    remoteTarget: remoteTarget ? createOpenInEditorRemoteTarget(remoteTarget) : undefined,
  };
}

export function useWorkspaceOpenInEditorTarget(scope: WorkspaceOpenInEditorScope) {
  const tabs = useOptionalTabStore((state) => state.tabs);

  return useMemo(
    () => resolveWorkspaceOpenInEditorTarget(tabs, scope),
    [scope.workspaceIdentity, scope.workspacePath, scope.workspaceRemoteSessionId, tabs],
  );
}
