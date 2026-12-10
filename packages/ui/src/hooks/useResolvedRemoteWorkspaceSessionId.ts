import { useTabStore } from "@/store/TabStoreProvider.js";
import { useShallow } from "zustand/react/shallow";
import { isWorkspaceTab, type WorkspaceTabState } from "@/store/tabStore.js";
import { useRemoteWorkspaceSessionStore } from "@/store/remoteWorkspaceSessionStore.js";
import {
  resolveWorkspaceRemoteSessionId,
  type WorkspaceServiceResolverState,
} from "@/lib/workspaceServiceResolver.js";

export function resolveRemoteWorkspaceSessionIdForTarget<TServices>(params: {
  workspacePath: string | null | undefined;
  preferredRemoteSessionId?: string | null;
  workspaceIdentity?: string | null;
  remoteTarget?: unknown;
  activeTab?: Pick<
    WorkspaceTabState,
    "workspacePath" | "workspaceIdentity" | "remoteSessionId" | "remoteTarget"
  > | null;
  state: WorkspaceServiceResolverState<TServices>;
}): string | null {
  if (!params.workspacePath) {
    return null;
  }

  const workspaceIdentity = params.workspaceIdentity?.trim() || undefined;
  const matchingActiveTab =
    params.activeTab &&
    (workspaceIdentity
      ? params.activeTab.workspaceIdentity?.trim() === workspaceIdentity
      : params.activeTab.workspacePath === params.workspacePath)
      ? params.activeTab
      : null;
  const activeTabWorkspaceIdentity = matchingActiveTab?.workspaceIdentity?.trim() || undefined;
  const explicitRemoteSessionId = [
    params.preferredRemoteSessionId,
    matchingActiveTab?.remoteSessionId,
  ].find((candidateSessionId): candidateSessionId is string =>
    Boolean(candidateSessionId && params.state.sessionsById[candidateSessionId]),
  );

  return (
    resolveWorkspaceRemoteSessionId(
      {
        workspacePath: params.workspacePath,
        workspaceIdentity: workspaceIdentity ?? activeTabWorkspaceIdentity,
        remoteSessionId: explicitRemoteSessionId,
        // A missing identity may also be a local workspace, and it must not always be faked into an old remote tab.
        // The path fallback for old data is opened only when an exactly matching active tab, or the target tab already located by the caller, really carries remoteTarget.
        // is the path fallback for old data opened.
        remoteTarget: matchingActiveTab?.remoteTarget ?? params.remoteTarget,
      },
      params.state,
    ) ?? null
  );
}

export function useResolvedRemoteWorkspaceSessionId(
  workspacePath: string | null | undefined,
  preferredRemoteSessionId?: string | null,
  workspaceIdentity?: string | null,
  remoteTarget?: unknown,
): string | null {
  const activeWorkspaceTab = useTabStore(
    useShallow((state) => {
      if (!workspacePath || !state.activeTabId) {
        return null;
      }

      const activeTab = state.tabs.find((tab) => tab.id === state.activeTabId);
      if (!activeTab || !isWorkspaceTab(activeTab)) {
        return null;
      }

      const matches = workspaceIdentity
        ? activeTab.workspaceIdentity?.trim() === workspaceIdentity.trim()
        : activeTab.workspacePath === workspacePath;
      // Creating and completing the tab classification for the first time used to update all session rows of the same workspace; subscribe only to the fields the connection resolution really consumes.
      return matches
        ? {
            workspacePath: activeTab.workspacePath,
            workspaceIdentity: activeTab.workspaceIdentity,
            remoteSessionId: activeTab.remoteSessionId,
            remoteTarget: activeTab.remoteTarget,
          }
        : null;
    }),
  );

  return useRemoteWorkspaceSessionStore((state) =>
    resolveRemoteWorkspaceSessionIdForTarget({
      workspacePath,
      preferredRemoteSessionId,
      workspaceIdentity,
      remoteTarget,
      activeTab: activeWorkspaceTab,
      state,
    }),
  );
}
