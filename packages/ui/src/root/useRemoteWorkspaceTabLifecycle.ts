import { useEffect, useRef } from "react";
import type { IPlatformService } from "@spark/shared";
import { logger } from "@/logger.js";
import {
  bindRemoteWorkspaceIdentity,
  bindRemoteWorkspacePath,
  unbindRemoteWorkspaceIdentity,
  unbindRemoteWorkspacePath,
  unregisterRemoteWorkspaceSession,
} from "@/store/remoteWorkspaceSessionStore.js";
import {
  isWorkspaceTab,
  type TabStoreState,
  type WindowTabState,
  type WorkspaceTabState,
} from "@/store/tabStore.js";

function remoteWorkspaceKey(tab: WorkspaceTabState): string | null {
  if (
    !tab.workspaceIdentity?.trim() &&
    !tab.remoteSessionId &&
    !tab.remoteTarget
  ) {
    return null;
  }

  return tab.workspaceIdentity?.trim() || tab.workspacePath;
}

export function collectClosedRemoteWorkspaceKeys(
  previousWorkspaceTabs: WorkspaceTabState[],
  nextWorkspaceTabs: WorkspaceTabState[],
): string[] {
  const nextRemoteWorkspaceKeys = new Set(
    nextWorkspaceTabs.flatMap((tab) => {
      const workspaceKey = remoteWorkspaceKey(tab);
      return workspaceKey ? [workspaceKey] : [];
    }),
  );
  const closedRemoteWorkspaceKeys = new Set<string>();

  for (const previousTab of previousWorkspaceTabs) {
    const workspaceKey = remoteWorkspaceKey(previousTab);
    const sameTab = nextWorkspaceTabs.find((tab) => tab.id === previousTab.id);
    const rekeyedTab = nextWorkspaceTabs.find(
      (tab) => tab.previousWorkspaceIdentity?.trim() === workspaceKey,
    );
    if (
      !workspaceKey ||
      nextRemoteWorkspaceKeys.has(workspaceKey) ||
      Boolean(sameTab) ||
      Boolean(rekeyedTab)
    ) {
      continue;
    }
    closedRemoteWorkspaceKeys.add(workspaceKey);
  }

  return [...closedRemoteWorkspaceKeys];
}

export function collectClosedRemoteWorkspaceSessionIds(
  previousWorkspaceTabs: WorkspaceTabState[],
  nextWorkspaceTabs: WorkspaceTabState[],
  rememberedSessionIdsByWorkspaceKey: ReadonlyMap<string, string>,
): string[] {
  const previousLiveSessionIds = new Set(
    previousWorkspaceTabs
      .map((tab) => tab.remoteSessionId)
      .filter((sessionId): sessionId is string => Boolean(sessionId)),
  );

  return collectClosedRemoteWorkspaceKeys(
    previousWorkspaceTabs,
    nextWorkspaceTabs,
  ).flatMap((workspaceKey) => {
      const sessionId = rememberedSessionIdsByWorkspaceKey.get(workspaceKey);
      // A tab that still carries a remoteSessionId is released by the normal removal flow below in this hook,
      // and here only the session that was "disconnected first, tab field cleared later" is released, to avoid a duplicate dispose.
    return sessionId && !previousLiveSessionIds.has(sessionId)
      ? [sessionId]
      : [];
  });
}

export function useRemoteWorkspaceTabLifecycle({
  tabs,
  activeWorkspaceTab,
  platform,
  onRemoteWorkspaceTabsClosed,
  tabStoreApi,
}: {
  tabs: WindowTabState[];
  activeWorkspaceTab: WorkspaceTabState | null;
  platform: IPlatformService;
  onRemoteWorkspaceTabsClosed?: (workspaceKeys: string[]) => void;
  tabStoreApi?: {
    getState(): { lastClosedWorkspaceEvent: TabStoreState["lastClosedWorkspaceEvent"] };
    subscribe(
      listener: (state: {
        lastClosedWorkspaceEvent: TabStoreState["lastClosedWorkspaceEvent"];
      }) => void,
    ): () => void;
  };
}) {
  const previousWorkspaceTabsRef = useRef<WindowTabState[]>([]);
  const rememberedSessionIdsByWorkspaceKeyRef = useRef<Map<string, string>>(
    new Map(),
  );
  const explicitlyClosedWorkspaceKeysRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const previousWorkspaceTabs =
      previousWorkspaceTabsRef.current.filter(isWorkspaceTab);
    const nextWorkspaceTabs = tabs.filter(isWorkspaceTab);
    const closedRemoteWorkspaceKeys = collectClosedRemoteWorkspaceKeys(
      previousWorkspaceTabs,
      nextWorkspaceTabs,
    );
    const closedRemoteSessionIds = collectClosedRemoteWorkspaceSessionIds(
      previousWorkspaceTabs,
      nextWorkspaceTabs,
      rememberedSessionIdsByWorkspaceKeyRef.current,
    );
    if (!tabStoreApi && closedRemoteWorkspaceKeys.length > 0) {
      onRemoteWorkspaceTabsClosed?.(closedRemoteWorkspaceKeys);
      for (const workspaceKey of closedRemoteWorkspaceKeys) {
        rememberedSessionIdsByWorkspaceKeyRef.current.delete(workspaceKey);
      }
    }
    for (const tab of nextWorkspaceTabs) {
      const workspaceKey = remoteWorkspaceKey(tab);
      if (workspaceKey && tab.remoteSessionId) {
        rememberedSessionIdsByWorkspaceKeyRef.current.set(
          workspaceKey,
          tab.remoteSessionId,
        );
      }
    }

    for (const sessionId of closedRemoteSessionIds) {
      if (
        tabStoreApi &&
        ![...explicitlyClosedWorkspaceKeysRef.current].some(
          (workspaceKey) =>
            rememberedSessionIdsByWorkspaceKeyRef.current.get(workspaceKey) ===
            sessionId,
        )
      ) {
        continue;
      }
      void (async () => {
        try {
          // A disconnect event first clears the remoteSessionId on the tab, so the normal removal flow below
          // cannot release that session. Here the remembered sessionId completes the cleanup path for "close the tab after a disconnect".
          await platform.disposeRemoteSession(sessionId);
        } catch (error) {
          logger.warn("[Root] Failed to release the disconnected remote session:", {
            sessionId,
            error,
          });
        } finally {
          unregisterRemoteWorkspaceSession(sessionId);
        }
      })();
    }

    const nextRemoteSessionIds = new Set(
      nextWorkspaceTabs
        .map((tab) => tab.remoteSessionId)
        .filter((sessionId): sessionId is string => Boolean(sessionId)),
    );

    for (const previousTab of previousWorkspaceTabs) {
      const stillExists = nextWorkspaceTabs.some(
        (nextTab) => nextTab.id === previousTab.id,
      );
      if (stillExists) {
        continue;
      }

      if (!previousTab.remoteSessionId) {
        continue;
      }

      const survivingRemoteTab = nextWorkspaceTabs.find((nextTab) => {
        if (!nextTab.remoteSessionId) {
          return false;
        }

        if (previousTab.workspaceIdentity && nextTab.workspaceIdentity) {
          return nextTab.workspaceIdentity === previousTab.workspaceIdentity;
        }

        return nextTab.workspacePath === previousTab.workspacePath;
      });

      if (survivingRemoteTab?.remoteSessionId) {
        // The mapping used to be maintained by workspacePath only, so closing a remote tab with the same path would "unbind" another remote tab too.
        // Here the binding of the surviving tab is reused first, and the workspaceIdentity mapping is refreshed in sync, to avoid later RPCs hitting the wrong session.
        bindRemoteWorkspacePath(
          survivingRemoteTab.workspacePath,
          survivingRemoteTab.remoteSessionId,
        );
        if (survivingRemoteTab.workspaceIdentity) {
          bindRemoteWorkspaceIdentity(
            survivingRemoteTab.workspaceIdentity,
            survivingRemoteTab.remoteSessionId,
          );
        }
      } else {
        unbindRemoteWorkspacePath(previousTab.workspacePath);
        if (previousTab.workspaceIdentity) {
          unbindRemoteWorkspaceIdentity(previousTab.workspaceIdentity);
        }
      }
    }

    const disposedSessionIds = new Set<string>();
    for (const previousTab of previousWorkspaceTabs) {
      const sessionId = previousTab.remoteSessionId;
      if (
        !sessionId ||
        nextRemoteSessionIds.has(sessionId) ||
        disposedSessionIds.has(sessionId)
      ) {
        continue;
      }
      if (
        tabStoreApi &&
        !explicitlyClosedWorkspaceKeysRef.current.has(
          remoteWorkspaceKey(previousTab) ?? "",
        )
      ) {
        continue;
      }

      disposedSessionIds.add(sessionId);
      const workspacePath = previousTab.workspacePath;
      void (async () => {
        try {
          logger.info(
            "[Root] The remote workspace tab was removed, releasing the remote session",
            {
            workspacePath,
            workspaceIdentity: previousTab.workspaceIdentity,
            sessionId,
            },
          );
          await platform.disposeRemoteSession(sessionId);
        } catch (error) {
          logger.warn("[Root] Failed to release the remote session:", {
            sessionId,
            error,
          });
        } finally {
          unregisterRemoteWorkspaceSession(sessionId);
        }
      })();
    }

    previousWorkspaceTabsRef.current = nextWorkspaceTabs;
    explicitlyClosedWorkspaceKeysRef.current.clear();
  }, [onRemoteWorkspaceTabsClosed, platform, tabStoreApi, tabs]);

  useEffect(() => {
    if (!tabStoreApi || !onRemoteWorkspaceTabsClosed) return;
    // Bug cause: lastSequence resets to zero on every resubscribe; the callback changes as the controller is rebuilt, and after resubscribing the next
    // store change would replay the user-close from before the subscription, clearing the "connecting" state after the same directory was reopened, canceling its in-flight reconnect and deleting
    // the remote history. Start from the latest sequence number at subscription time, and handle only close events after that.
    let lastSequence = tabStoreApi.getState().lastClosedWorkspaceEvent?.sequence ?? 0;
    return tabStoreApi.subscribe((state) => {
      const event = state.lastClosedWorkspaceEvent;
      if (!event || event.sequence <= lastSequence) return;
      lastSequence = event.sequence;
      if (event.origin === "user-close") {
        explicitlyClosedWorkspaceKeysRef.current.add(event.workspaceKey);
        onRemoteWorkspaceTabsClosed([event.workspaceKey]);
      }
    });
  }, [onRemoteWorkspaceTabsClosed, tabStoreApi]);

  useEffect(() => {
    if (!activeWorkspaceTab?.remoteSessionId) {
      return;
    }

    // When switching among multiple remote tabs of the same path, the path mapping cannot be bound only once at connect time,
    // otherwise after the switch the mapping stays on the old tab, and a hook that resolves services by workspacePath may still hit the old session.
    // Here after the active tab switches, the path and workspaceIdentity mappings are refreshed to the current tab, so workspace-level RPCs follow the current tab.
    bindRemoteWorkspacePath(
      activeWorkspaceTab.workspacePath,
      activeWorkspaceTab.remoteSessionId,
    );
    if (activeWorkspaceTab.workspaceIdentity) {
      bindRemoteWorkspaceIdentity(
        activeWorkspaceTab.workspaceIdentity,
        activeWorkspaceTab.remoteSessionId,
      );
    }
  }, [
    activeWorkspaceTab?.remoteSessionId,
    activeWorkspaceTab?.workspaceIdentity,
    activeWorkspaceTab?.workspacePath,
  ]);
}
