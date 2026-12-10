import { buildTaskWorkspaceKey } from "@/lib/taskQueryCache.js";

interface WorkspaceShellTargetTab {
  workspacePath: string;
  remoteSessionId?: string;
  workspaceIdentity?: string;
}

export interface RootWorkspaceShellTarget {
  workspaceShellPath: string | null;
  workspaceIdentity?: string;
  workspaceRemoteSessionId?: string;
}

function normalizeOptionalString(value?: string | null): string | undefined {
  const normalized = value?.trim();
  return normalized ? normalized : undefined;
}

export function resolveRootWorkspaceShellTarget({
  activeWorkspaceTab,
  activeWorkspacePath,
  activeWorkspaceIdentity,
  workspaceTabs,
}: {
  activeWorkspaceTab: WorkspaceShellTargetTab | null;
  activeWorkspacePath: string | null;
  activeWorkspaceIdentity: string | null;
  /** All workspace tabs of the current window; when a non-workspace tab such as Settings is active, used to recover the tab that was covered. */
  workspaceTabs: readonly WorkspaceShellTargetTab[];
}): RootWorkspaceShellTarget {
  if (activeWorkspaceTab) {
    return {
      workspaceShellPath: activeWorkspaceTab.workspacePath,
      workspaceIdentity: normalizeOptionalString(activeWorkspaceTab.workspaceIdentity),
      workspaceRemoteSessionId: normalizeOptionalString(activeWorkspaceTab.remoteSessionId),
    };
  }

  // When the Settings tab covers a workspace, the active tab is not a workspace tab.
  // Previously only workspacePath was a fallback and workspaceIdentity was not, so a disconnected SSH path was misjudged as a local base service.
  const workspaceIdentity = normalizeOptionalString(activeWorkspaceIdentity);
  // The fix above still set workspaceRemoteSessionId to undefined. The completion notification hook in App uses it as
  // the endpointKey of the sessions-index registry, and when missing it would build one more store under the `__base__` key for the same remote workspace,
  // and subscribe once more to the same topic; the CLI keeps only the latest subscription for the same connection/topic, so the subscription the sidebar was using
  // is silently replaced and never receives frames again - showing as the left tasks spinning forever, with the time stuck at the moment the settings page was opened.
  // The covered workspace tab is still in the tab list, and here it is recovered by workspaceKey, ensuring the shell target matches the tab activation state exactly.
  const coveredWorkspaceTab =
    activeWorkspacePath === null
      ? undefined
      : workspaceTabs.find(
          (tab) =>
            buildTaskWorkspaceKey(tab.workspacePath, tab.workspaceIdentity) ===
            buildTaskWorkspaceKey(activeWorkspacePath, workspaceIdentity),
        );

  return {
    workspaceShellPath: activeWorkspacePath,
    workspaceIdentity,
    workspaceRemoteSessionId: normalizeOptionalString(coveredWorkspaceTab?.remoteSessionId),
  };
}
