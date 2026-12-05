import { useSparkSessionStore } from "@/store/sparkSessionStore.js";
import { clearBrowserRecentVisitsForTask } from "@/store/browserRecentVisitsStore.js";

import { forgetWorkspaceConversation } from "@/v4/workspaceConnectionRegistry.js";
import type { IDisposable } from "@spark/rpc";
import type {
  IWindowControllerService,
  ISparkTaskService,
  WindowHostTasksRemovedSignal,
} from "@spark/services";
import { useOptionalTabStore } from "@/store/TabStoreProvider.js";
import {
  openFileManagerSidePane,
  navigateFileManagerSidePane,
  type FileManagerTarget,
} from "@/lib/workspaceSidePane.js";
/* eslint-disable max-lines */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { BROWSER_VIEW_DRAFT_SESSION_ID, createUuid } from "@spark/shared";
import { readSafeLocalStorage, writeSafeLocalStorage } from "@/lib/browserEnvironment.js";

// Persisted sidebar display-mode key (storage identifier; intentionally follows the
// existing workspace-shell key conventions in this file family).
export const SIDEBAR_AUTO_HIDE_STORAGE_KEY = "spark:workspace-shell:sidebar-auto-hide";
/** Sent by the Settings switch; the hook applies it so the sidebar changes at once. */
export const SIDEBAR_AUTO_HIDE_REQUEST_EVENT = "spark:sidebar-auto-hide-request";
import type { EmbeddedBrowserOpenUrlRequest, IPlatformService } from "@spark/shared";
import type { CodeViewerSource } from "@/lib/codeViewer.js";
// Keep-alive: the side pane terminal moves up to a module-level registry across workspace sessions.
// When a terminal tab is closed, release must be called explicitly to kill the PTY, so the resident registry does not leave orphan processes.
import { sidePaneTerminalSessionRegistry } from "@/terminal/sidePaneTerminalSessionRegistry.js";
import {
  buildTaskSidePaneMemoryKey,
  getSidePaneCollapsedPreference,
  readTaskSidePaneMemoryState,
  saveTaskSidePaneCollapsedPreference,
  saveTaskSidePaneMemoryState,
} from "@/lib/taskSidePaneMemory.js";
import {
  ensureSidePaneTab,
  closeSidePaneTab,
  closeSidePaneTabForScope,
  closeSidePaneTabs,
  isSidePaneTabOwnedByTask,
  isSidePaneTabVisibleInScope,
  closeGitSidePane,
  closeCodeViewerSidePane,
  openWhiteboardSidePane,
  openModelTrajectorySidePane,
  openTerminalSidePane,
  openSubagentSessionSidePane,
  openSubagentDirectorySidePane,
  openSelectionSideChatPane,
  openPlanDetailSidePane,
  openWorkflowRunSidePane,
  replaceWorkflowRunSidePane,
  openWorkflowRunDirectorySidePane,
  openWorkflowActorSessionSidePane,
  openWorkflowWorkspaceSidePane,
  openWorkflowArtifactSidePane,
  activateDeveloperToolsSidePane,
  activateExtensionViewSidePane,
  moveAppScopedExtensionViewTabs,
  activateExtensionLogsSidePane,
  activatePluginMarketSidePane,
  activateNewTabSidePane,
  openBrowserSidePane,
  openBrowserPermissionsSidePane,
  openOrActivateBrowserSidePaneByUrl,
  findBrowserSidePaneTabByUrl,
  applyBrowserUseSidePaneEvent,
  applyBrowserUseSidePaneVisibilityEvent,
  applyBrowserTabResidencyEvent,
  BROWSER_USE_OPERATION_INDICATOR_DURATION_MS,
  openCodeViewerSidePane,
  openCodeViewerSidePanes,
  markCodeViewerFocusRequestApplied,
  activateGitSidePane,
  getActiveSidePaneTab,
  getVisibleSidePaneTabs,
  sidePaneOwnerKey,
  markBrowserUseSidePaneTabOperation,
  reorderSidePaneTab,
  resolveSidePaneScopeState,
  adoptDraftSidePaneTabs,
  restoreSidePaneTab,
  setActiveSidePaneTab,
  syncSubagentSessionSidePaneTabs,
  toggleBrowserSidePane,
  toggleGitSidePane,
  updateBrowserSidePaneTab,
  stampSidePaneTabsOwnership,
  type BrowserSidePaneMetadata,
  type TreemappingSidePaneTab,
  type OpenScopedSubagentSideTabRequest,
  type OpenBackgroundBashSideTabRequest,
  openBackgroundBashSidePane,
  type OpenScopedSubagentDirectorySideTabRequest,
  type OpenSelectionSideChatRequest,
  type OpenScopedPlanDetailSideTabRequest,
  type OpenScopedWorkflowRunSideTabRequest,
  type OpenScopedWorkflowRunDirectorySideTabRequest,
  type OpenScopedWorkflowActorSessionSideTabRequest,
  type OpenScopedWorkflowArtifactSideTabRequest,
  type OpenScopedWorkflowWorkspaceSideTabRequest,
  type WorkspaceSidePaneState,
  type WorkspaceSidePaneTab,
} from "@/lib/workspaceSidePane.js";
import {
  buildPluginUiSidePaneTabId,
  openPluginUiSidePane,
  usePluginUiPaneTarget,
} from "@/plugin-ui/index.js";
import type { OpenPluginUiSideTabRequest } from "@/plugin-ui/contract.js";
import type { ExtensionViewSidePaneTab } from "@/extension-slots/contract.js";
import { buildFileViewerTab, useFileViewerRouter } from "@/extension-slots/index.js";
import {
  matchOfficeViewerSurfaceRoute,
  queueOfficeViewerPendingOpen,
  resolveOfficeViewerDocumentPath,
} from "@/plugin-ui/officeViewerOpen.js";
import { isRemoteWorkspaceIdentity } from "@spark/shared";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { areWorkspaceFilePathsEqual } from "@/workspace-file-tree/model.js";
import { logger } from "@/logger.js";
import { getPathLeaf, joinFilePath, toFileUrl } from "@/lib/path.js";
import { confirmOpenGeneratedHtml } from "@/lib/assistantPreviewCards.js";
import { shouldOpenWorkflowArtifactInBrowser } from "@/lib/workflowArtifactOpen.js";
import { useWhiteboardStore } from "@/store/whiteboardStore.js";
import { useModelTrajectoryOpenBridge } from "@/hooks/useModelTrajectoryOpenBridge.js";
import { useServices } from "@/hooks/useServices.js";
import { useIsOfficeMode } from "@/hooks/useInterfaceMode.js";
import { clearSelectionSideChat } from "@/lib/selectionSideChatRuntime.js";
import { clearConversationSelectionReferenceScope } from "@/lib/conversationSelectionReference.js";
import {
  resolveWorkspaceServicesForTarget,
  useBaseWorkspaceServices,
} from "@/hooks/useWorkspaceServices.js";
import { useRemoteWorkspaceSessionStore } from "@/store/remoteWorkspaceSessionStore.js";

/**
 * Real-time signal after a task is archived or deleted. On desktop the Window Host Controller gives accurate taskIds covering all workspaces;
 * Web has no Controller and falls back to the current workspace's `task_archived` / `task_deleted` events.
 * The permanent-deletion credential is re-sent after the listener is registered, so it must not depend on its order relative to the list snapshot.
 */
function subscribeTasksRemoved(
  params: {
    windowControllerService?: IWindowControllerService;
    sparkTaskService?: ISparkTaskService;
    workspacePath: string;
    workspaceIdentity?: string;
  },
  listener: (signal: WindowHostTasksRemovedSignal) => void,
): IDisposable | undefined {
  if (params.windowControllerService) {
    return params.windowControllerService.onDynamicTasksRemovedSignal()(listener);
  }
  return params.sparkTaskService?.onDynamicWorkspaceEvent({
    workspacePath: params.workspacePath,
    ...(params.workspaceIdentity ? { workspaceIdentity: params.workspaceIdentity } : {}),
  })((event) => {
    if (
      event.type !== "workspace_task_list_changed" ||
      (event.reason !== "task_archived" && event.reason !== "task_deleted") ||
      !event.taskId
    ) {
      return;
    }
    listener({
      workspacePath: event.workspacePath,
      ...(event.workspaceIdentity ? { workspaceIdentity: event.workspaceIdentity } : {}),
      taskIds: [event.taskId],
    });
  });
}

export interface BrowserNavigationRequest {
  id: string;
  targetTabId: string;
  url: string;
}

function isAgentOpenedBrowserPopup(payload: EmbeddedBrowserOpenUrlRequest): boolean {
  // The owner of a human webview uses unclaimed-iab; legacy-iab and iab:<uuid> are both Agent
  // control contexts. sourceTabId also avoids misjudging ordinary external links/terminal links as a model popup.
  return Boolean(payload.sourceTabId && payload.browserId && payload.browserId !== "unclaimed-iab");
}

export interface RecentClosedSidePaneTab {
  tab: WorkspaceSidePaneTab;
  closedAt: number;
}

const RECENT_CLOSED_SIDE_PANE_TAB_LIMIT = 8;

function createTerminalSidePaneTitle(
  current: WorkspaceSidePaneState | null,
  workspaceAbsPath: string,
): string {
  const baseTitle = getPathLeaf(workspaceAbsPath) || "Terminal";
  const usedTitles = new Set(
    current?.tabs
      .filter((tab) => tab.type === "terminal")
      .map((tab) => tab.title.trim())
      .filter(Boolean) ?? [],
  );

  if (!usedTitles.has(baseTitle)) {
    return baseTitle;
  }

  for (let index = 2; ; index += 1) {
    const candidate = `${baseTitle} ${index}`;
    if (!usedTitles.has(candidate)) {
      return candidate;
    }
  }
}

export function useAppPanels(options: {
  workspaceAbsPath: string;
  workspaceIdentity?: string;
  workspaceRemoteSessionId?: string | null;
  activeTaskId: string | null;
  /** Draft state and formal tasks share a stable id, used as the isolation boundary of the sidebar conversation. */
  sidePaneOwnerId: string | null;
  isDesktop?: boolean;
  /**
   * Display semantics: whether the view is currently presented to the user (false when the settings page covers it).
   * This hook deliberately does not consume it: Browser View events are authoritatively forwarded on the main side, so the subscription cannot be affected by visibility,
   * see the timing constraint comment on the subscription effect below.
   * The only reason to keep the parameter is as a regression guard: the four cases of useAppPanelsBrowserViewLifecycle express
   * "settings page covering" by passing false, and if anyone writes visibility back into the subscription condition, these cases fail immediately. If the parameter is removed,
   * that protection disappears with it.
   */
  isWorkspaceVisible?: boolean;
  supportsEmbeddedBrowser?: boolean;
  defaultWhiteboardNamePrefix: string;
  platform?: Pick<
    IPlatformService,
    | "onOpenBrowserUrl"
    | "onBrowserViewReady"
    | "onBrowserViewOperation"
    | "onBrowserViewVisibility"
    | "onBrowserViewCloseTab"
    | "onBrowserViewSuspend"
    | "onBrowserViewRestore"
    | "browserViewCloseTab"
    | "browserViewEnsureResident"
    | "browserViewPromoteDraftTabs"
  >;
}) {
  const {
    workspaceAbsPath,
    workspaceIdentity,
    workspaceRemoteSessionId,
    activeTaskId,
    sidePaneOwnerId,
    isDesktop,
    supportsEmbeddedBrowser: explicitSupportsEmbeddedBrowser,
    defaultWhiteboardNamePrefix,
    platform,
  } = options;
  const supportsEmbeddedBrowser = explicitSupportsEmbeddedBrowser ?? Boolean(isDesktop);
  const activeWorkspaceKey = workspaceIdentity?.trim() || workspaceAbsPath;
  const pluginUiTarget = usePluginUiPaneTarget({
    workspacePath: workspaceAbsPath,
    workspaceIdentity,
    remoteSessionId: workspaceRemoteSessionId ?? undefined,
    sessionId: activeTaskId,
  });
  const pluginUiWorkspaceKey =
    pluginUiTarget.workspaceIdentity?.trim() || pluginUiTarget.workspacePath;
  const pluginUiScopeRef = useRef({
    pluginUiSessionId: pluginUiTarget.sessionId,
    pluginUiWorkspaceKey,
  });
  pluginUiScopeRef.current = { pluginUiSessionId: pluginUiTarget.sessionId, pluginUiWorkspaceKey };
  const services = useServices();
  const { sparkAgentService, sparkSessionService } = services;
  // File viewers declared by plugins (file.viewer): the static table is read only at call time and does not re-render with contribution table increments.
  const routeFileViewer = useFileViewerRouter({
    workspacePath: workspaceAbsPath,
    ...(workspaceIdentity ? { workspaceIdentity } : {}),
  });
  const optionalPlatform = useOptionalPlatform();
  const { windowControllerService, sparkTaskService } = useBaseWorkspaceServices();
  const isOfficeMode = useIsOfficeMode();
  const sidePaneMemoryKey = useMemo(
    () =>
      buildTaskSidePaneMemoryKey({
        workspacePath: workspaceAbsPath,
        workspaceIdentity,
        taskId: activeTaskId,
      }),
    [activeTaskId, workspaceAbsPath, workspaceIdentity],
  );
  const initialSidePaneMemoryState = readTaskSidePaneMemoryState(sidePaneMemoryKey);

  // Fix note: the terminal area used to be hard-coded at the bottom of <main>, and Terminal was mounted as soon as the page loaded,
  // which not only took up height by default but also created a terminal session immediately. This is now an explicit switch, off by default,
  // and Terminal is rendered only after the user actively clicks, so the problem of "terminal should not open by default" no longer occurs.
  const [isTerminalOpen, setIsTerminalOpen] = useState(false);
  // Fix note: the right shared panel (browser / code-viewer) must be closed by default.
  // Otherwise, as soon as the workspace is entered it would first take up the main session space, contrary to the expectation of "expand only when the user actively looks".
  const [sidePaneState, setSidePaneState] = useState<WorkspaceSidePaneState | null>(
    initialSidePaneMemoryState.sidePaneState,
  );
  const [isSidePaneCollapsed, setIsSidePaneCollapsedState] = useState(
    getSidePaneCollapsedPreference(initialSidePaneMemoryState, sidePaneOwnerId) ??
      initialSidePaneMemoryState.isSidePaneCollapsed,
  );
  // Interaction note: the sidebar show/hide button sits in the outer App, not inside Sidebar.
  // This way, even when the sidebar is hidden, the entry stays in the top-left corner, so the problem of "nowhere to expand it again after collapsing" does not occur;
  // the macOS traffic-light safe area is also handled here in one place, so the button does not overlap the system window controls.
  // Start collapsed when auto-hide was left on: in auto-hide mode this flag is the PIN, so a plain `true` here
  // reopened (pinned) the sidebar on every restart and the saved auto-hide mode looked stuck open.
  const [isSidebarVisible, setIsSidebarVisible] = useState(
    // Spark: sidebar auto-hide is ON by default (Chasin 12-04: "nothing but the window"); only an explicit "0" keeps it docked.
    () => readSafeLocalStorage(SIDEBAR_AUTO_HIDE_STORAGE_KEY) === "0",
  );
  // Auto-hide mode (Zen-browser-style compact sidebar): the docked sidebar stays
  // hidden and slides out as a floating overlay when the pointer touches the left
  // edge. While enabled, isSidebarVisible acts as the PIN flag: the same toggle
  // button/shortcut pins or unpins the floating sidebar instead of docking it.
  // Entering auto-hide starts hidden (Zen behavior); leaving it restores the open
  // docked sidebar. Persisted so the mode survives restarts.
  const [isSidebarAutoHide, setIsSidebarAutoHideState] = useState(
    () => readSafeLocalStorage(SIDEBAR_AUTO_HIDE_STORAGE_KEY) !== "0",
  );
  const [browserNavigationRequest, setBrowserNavigationRequest] =
    useState<BrowserNavigationRequest | null>(null);
  const [allRecentClosedSidePaneTabs, setAllRecentClosedSidePaneTabs] = useState<
    RecentClosedSidePaneTab[]
  >([]);
  const lastActiveSubagentTabByRootRef = useRef<Map<string, string>>(new Map());
  const sidePaneOwnerIdRef = useRef(sidePaneOwnerId);
  sidePaneOwnerIdRef.current = sidePaneOwnerId;
  const activeWorkspaceKeyRef = useRef(activeWorkspaceKey);
  activeWorkspaceKeyRef.current = activeWorkspaceKey;
  const activeTabByOwnerRef = useRef<Map<string, string>>(new Map());
  const pendingDraftPromotionRef = useRef<string | null>(null);
  const draftPromotionTransportRef = useRef({ platform, workspaceRemoteSessionId });
  draftPromotionTransportRef.current = { platform, workspaceRemoteSessionId };
  const hasSyncedSidePaneScopeRef = useRef(false);
  const previousSidePaneScopeRef = useRef({
    workspaceKey: activeWorkspaceKey,
    ownerTaskId: sidePaneOwnerId,
  });
  const activeSidePaneMemoryKeyRef = useRef<string | null>(sidePaneMemoryKey);
  const latestSidePaneMemoryRef = useRef({
    sidePaneState,
    isSidePaneCollapsed,
  });
  latestSidePaneMemoryRef.current = {
    sidePaneState,
    isSidePaneCollapsed,
  };

  const mountedRef = useRef(true);
  useLayoutEffect(() => {
    mountedRef.current = true;
    // Asynchronous operations such as closing may come later than an App remount; revoke the old instance synchronously, so an old snapshot does not overwrite the new instance's tabs and collapsed state.
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // The collapsed state takes part in later decisions of the same batch of events, so the ref is synced uniformly, to avoid reading an old value before React commits.
  const setIsSidePaneCollapsed = useCallback((value: boolean | ((current: boolean) => boolean)) => {
    if (!mountedRef.current) return;
    const next =
      typeof value === "function"
        ? value(latestSidePaneMemoryRef.current.isSidePaneCollapsed)
        : value;
    latestSidePaneMemoryRef.current.isSidePaneCollapsed = next;
    saveTaskSidePaneMemoryState(activeSidePaneMemoryKeyRef.current, {
      isSidePaneCollapsed: next,
    });
    setIsSidePaneCollapsedState(next);
  }, []);

  const currentSidePaneScope = useCallback(
    () => ({
      workspaceKey: activeWorkspaceKeyRef.current,
      ownerTaskId: sidePaneOwnerIdRef.current,
      ...pluginUiScopeRef.current,
    }),
    [],
  );

  const revealSidePaneForCurrentOwner = useCallback(() => {
    setIsSidePaneCollapsed(false);
    saveTaskSidePaneCollapsedPreference(
      activeSidePaneMemoryKeyRef.current,
      sidePaneOwnerIdRef.current,
      false,
    );
  }, []);

  const commitSidePaneState = useCallback(
    (updater: (current: WorkspaceSidePaneState | null) => WorkspaceSidePaneState | null) => {
      if (!mountedRef.current) return latestSidePaneMemoryRef.current.sidePaneState;
      const next = updater(latestSidePaneMemoryRef.current.sidePaneState);
      // Closing the last tab must converge to the collapsed state; adding an entry here would make Cmd/Ctrl+W never finish closing.
      // A new-tab is created only when an empty panel is explicitly expanded, and a background close must not re-expand the panel either.
      if (getVisibleSidePaneTabs(next?.tabs ?? [], currentSidePaneScope()).length === 0) {
        setIsSidePaneCollapsed(true);
      }
      // Ordinary sidebar interactions and BrowserView IPC can arrive adjacent to each other within the same React batch.
      // If only BrowserView updates synced the ref, a concrete value arriving later would overwrite open, activate or reorder updates not yet committed.
      // All sidebar write entries commit the canonical ref first, so interactions and lifecycle are merged strictly in the order received.
      latestSidePaneMemoryRef.current = {
        ...latestSidePaneMemoryRef.current,
        sidePaneState: next,
      };
      // When the bridge changes generation, the new component renders first and the old component cleans up afterwards; saving only on unmount would let the new instance read old tabs,
      // and leave a PTY that is still alive but has lost its entry. When the state is committed, write into the existing memory synchronously, so a remount reads the same committed state.
      saveTaskSidePaneMemoryState(
        activeSidePaneMemoryKeyRef.current,
        latestSidePaneMemoryRef.current,
      );
      setSidePaneState(next);
      return next;
    },
    [currentSidePaneScope],
  );

  const commitOpenedSidePaneState = useCallback(
    (updater: (current: WorkspaceSidePaneState | null) => WorkspaceSidePaneState | null) => {
      commitSidePaneState((current) => {
        const next = stampSidePaneTabsOwnership(updater(current), {
          ownerTaskId: sidePaneOwnerIdRef.current,
          workspaceKey: activeWorkspaceKeyRef.current,
          remoteSessionId: workspaceRemoteSessionId ?? null,
        });
        const launcher = getActiveSidePaneTab(current);
        const opened = getActiveSidePaneTab(next);
        const scope = currentSidePaneScope();
        // A new tab page is replaced by the content, keeping the original position; open events from the background or other conversations must not consume the current entry.
        // The plugin marketplace keeps a back entry and is not a tool launched inside a new tab page.
        if (
          !next ||
          launcher?.type !== "new-tab" ||
          !opened ||
          opened.type === "new-tab" ||
          opened.type === "plugin-market" ||
          !isSidePaneTabVisibleInScope(launcher, scope) ||
          !isSidePaneTabVisibleInScope(opened, scope)
        )
          return next;
        const alreadyOpen = current?.tabs.some((tab) => tab.id === opened.id);
        return {
          ...next,
          tabs: alreadyOpen
            ? next.tabs.filter((tab) => tab.id !== launcher.id)
            : next.tabs.flatMap((tab) =>
                tab.id === launcher.id ? [opened] : tab.id === opened.id ? [] : [tab],
              ),
        };
      });
    },
    [commitSidePaneState, currentSidePaneScope, workspaceRemoteSessionId],
  );

  useEffect(() => {
    const previousKey = activeSidePaneMemoryKeyRef.current;
    if (previousKey === sidePaneMemoryKey) {
      return;
    }

    // tabs/collapsed state were already saved at commit time; switching only restores the target workspace and no longer overwrites memory with an old component snapshot.
    // Switching task within the same workspace should not affect the side pane, so the key is no longer split by task.
    const restored = readTaskSidePaneMemoryState(sidePaneMemoryKey);
    // App-scoped extension view tabs (docs/plugins/extension-host.md §18.1 H5) follow the current workspace:
    // moved out of the old workspace's record and attached to the new workspace; the tab id stays the same, the content is not unmounted, and the instance is not rebuilt.
    const moved = moveAppScopedExtensionViewTabs(
      latestSidePaneMemoryRef.current.sidePaneState,
      restored.sidePaneState,
      activeWorkspaceKeyRef.current,
    );
    if (moved) {
      saveTaskSidePaneMemoryState(previousKey, { sidePaneState: moved.previous });
      logger.info(
        `[App] The right panel app view tabs moved with the workspace count=${(moved.next?.tabs.length ?? 0) - (restored.sidePaneState?.tabs.length ?? 0)}`,
      );
    }
    activeSidePaneMemoryKeyRef.current = sidePaneMemoryKey;
    const collapsed =
      getSidePaneCollapsedPreference(restored, sidePaneOwnerIdRef.current) ??
      restored.isSidePaneCollapsed;
    setIsSidePaneCollapsed(collapsed);
    commitSidePaneState(() => (moved ? moved.next : restored.sidePaneState));
  }, [commitSidePaneState, sidePaneMemoryKey]);

  const markSidePaneDraftPromotion = useCallback((sessionId: string) => {
    pendingDraftPromotionRef.current = sessionId;
  }, []);

  useEffect(() => {
    const previousScope = previousSidePaneScopeRef.current;
    previousSidePaneScopeRef.current = {
      workspaceKey: activeWorkspaceKey,
      ownerTaskId: sidePaneOwnerId,
    };
    // Bug root cause (MPS01): the draft runtime's plugin session id arrives about 1s after the draft is created,
    // and when this effect reruns because pluginUiTarget changed, it treated it as "re-entering the draft" and collapsed, by the default rule, the file tree the user
    // had just opened in the draft. Only the first sync or a workspace/owner change counts as entering a scope;
    // when only the plugin scope changes inside the draft, it just reselects the active tab, and expand/collapse keeps its current value.
    const enteredScope =
      !hasSyncedSidePaneScopeRef.current ||
      previousScope.ownerTaskId !== sidePaneOwnerId ||
      previousScope.workspaceKey !== activeWorkspaceKey;
    hasSyncedSidePaneScopeRef.current = true;
    const promotedSessionId = pendingDraftPromotionRef.current;
    if (previousScope.ownerTaskId !== sidePaneOwnerId) {
      pendingDraftPromotionRef.current = null;
    }
    // Bug root cause: tabs opened in a draft are frozen as owned by the draft, and after the first send the owner switches to the new task, so these tabs are invisible
    // and the sidebar collapses with them, and the user sees "sending closes the browser". Migrate only in the owner change marked by the draft's first-send submission.
    const adoptionSessionId =
      promotedSessionId !== null &&
      sidePaneOwnerId === promotedSessionId &&
      previousScope.ownerTaskId === null &&
      previousScope.workspaceKey === activeWorkspaceKey
        ? promotedSessionId
        : null;
    let adoptedTabs: WorkspaceSidePaneTab[] = [];
    const draftCollapsed = latestSidePaneMemoryRef.current.isSidePaneCollapsed;
    commitSidePaneState((current) => {
      let next = current;
      let draftPreferredTabId: string | undefined;
      if (adoptionSessionId) {
        const adopted = adoptDraftSidePaneTabs(current, {
          workspaceKey: activeWorkspaceKey,
          ownerTaskId: adoptionSessionId,
        });
        next = adopted.sidePaneState;
        adoptedTabs = adopted.adoptedTabs;
        draftPreferredTabId = activeTabByOwnerRef.current.get(`${activeWorkspaceKey}::__draft__`);
      }
      const scopeKey = `${activeWorkspaceKey}::${sidePaneOwnerId ?? "__draft__"}`;
      const preferredTabId =
        draftPreferredTabId ??
        activeTabByOwnerRef.current.get(scopeKey) ??
        (activeTaskId ? lastActiveSubagentTabByRootRef.current.get(activeTaskId) : undefined);
      // Bug root cause: after the first-send migration the "expanded" preference was always written, and the new task has no preference of its own, so a tab collapsed in the draft
      // popped open as soon as it was sent. At first send the new task now inherits the draft's collapsed state at that time, and writes the new task's preference only when there is a visible tab.
      const collapsedPreference = adoptionSessionId
        ? draftCollapsed
        : getSidePaneCollapsedPreference(
            readTaskSidePaneMemoryState(activeSidePaneMemoryKeyRef.current),
            sidePaneOwnerId,
          );
      const resolved = resolveSidePaneScopeState(
        next,
        {
          workspaceKey: activeWorkspaceKey,
          ownerTaskId: sidePaneOwnerId,
          ...pluginUiScopeRef.current,
        },
        preferredTabId,
        collapsedPreference,
      );
      if (adoptionSessionId && resolved.sidePaneState?.activeTabId) {
        saveTaskSidePaneCollapsedPreference(
          activeSidePaneMemoryKeyRef.current,
          sidePaneOwnerId,
          draftCollapsed,
        );
      }
      // Only the single rule "a draft is collapsed by default" is exempted: other cases (no visible tab, plugin panel, existing task) still follow resolved.
      const activeTab = getActiveSidePaneTab(resolved.sidePaneState);
      const keepDraftCollapsed =
        !enteredScope &&
        sidePaneOwnerId === null &&
        Boolean(resolved.sidePaneState?.activeTabId) &&
        activeTab?.type !== "plugin-ui";
      const isSidePaneCollapsed = keepDraftCollapsed
        ? latestSidePaneMemoryRef.current.isSidePaneCollapsed
        : resolved.isSidePaneCollapsed;
      setIsSidePaneCollapsed(isSidePaneCollapsed);
      logger.debug("[App] Sync the conversation right panel scope", {
        activeTabId: resolved.sidePaneState?.activeTabId ?? null,
        activeTaskId,
        adoptedDraftTabIds: adoptedTabs.map((tab) => tab.id),
        enteredScope,
        isSidePaneCollapsed,
        ownerTaskId: sidePaneOwnerId,
        preferredTabId: preferredTabId ?? null,
        workspaceKey: activeWorkspaceKey,
      });
      return resolved.sidePaneState;
    });
    const transport = draftPromotionTransportRef.current;
    const promoteDraftTabs = transport.platform?.browserViewPromoteDraftTabs;
    if (!adoptionSessionId || !promoteDraftTabs) return;
    // The main side's human tab owner is frozen as unscoped at attach; it must be upgraded before the attach/residency of the new sessionId
    // is sent, otherwise session-mismatch would make the tab impossible to close. IPC in the same frame is handled in order.
    for (const tab of adoptedTabs) {
      if (tab.type !== "browser") continue;
      const remoteSessionId =
        tab.remoteSessionId ?? transport.workspaceRemoteSessionId ?? undefined;
      void promoteDraftTabs({
        tabIds: [tab.id],
        workspaceKey: tab.workspaceKey ?? activeWorkspaceKey,
        ...(remoteSessionId ? { remoteSessionId } : {}),
        sessionId: adoptionSessionId,
      }).catch((error: unknown) => {
        logger.warn("[App] Failed to upgrade the owner of the draft browser tab", {
          error: error instanceof Error ? error.message : String(error),
          from: BROWSER_VIEW_DRAFT_SESSION_ID,
          sessionId: adoptionSessionId,
          tabId: tab.id,
        });
      });
    }
  }, [
    activeTaskId,
    activeWorkspaceKey,
    commitSidePaneState,
    sidePaneOwnerId,
    pluginUiTarget.sessionId,
    pluginUiWorkspaceKey,
  ]);

  const pendingFileManagerTarget = useOptionalTabStore((state) => state.pendingFileManagerTarget);
  const requestFileManager = useOptionalTabStore((state) => state.requestFileManager);
  const consumeFileManager = useOptionalTabStore((state) => state.consumeFileManager);
  const handleOpenFileManager = useCallback(
    (target?: FileManagerTarget) => {
      if (
        target &&
        !target.temporaryExternalDirectory &&
        (target.workspaceIdentity?.trim() || target.workspacePath) !== activeWorkspaceKeyRef.current
      ) {
        requestFileManager(target);
        return;
      }
      revealSidePaneForCurrentOwner();
      commitOpenedSidePaneState((current) =>
        openFileManagerSidePane(
          current,
          target ?? {
            workspacePath: workspaceAbsPath,
            ...(workspaceIdentity ? { workspaceIdentity } : {}),
            ...(workspaceRemoteSessionId ? { workspaceRemoteSessionId } : {}),
          },
        ),
      );
    },
    [
      requestFileManager,
      commitOpenedSidePaneState,
      revealSidePaneForCurrentOwner,
      workspaceAbsPath,
      workspaceIdentity,
      workspaceRemoteSessionId,
    ],
  );

  useEffect(() => {
    if (!pendingFileManagerTarget) return;
    const targetKey =
      pendingFileManagerTarget.workspaceIdentity?.trim() || pendingFileManagerTarget.workspacePath;
    if (targetKey !== activeWorkspaceKey) return;
    // It must be consumed after this hook restores the target workspace's pane memory and owner, and a child Shell effect must not write into the old bucket first.
    if (!consumeFileManager(pendingFileManagerTarget)) return;
    logger.debug("[FileManager] Open the folder in the target workspace", {
      workspaceKey: targetKey,
      ownerTaskId: sidePaneOwnerIdRef.current,
    });
    handleOpenFileManager(pendingFileManagerTarget);
  }, [pendingFileManagerTarget, activeWorkspaceKey, consumeFileManager, handleOpenFileManager]);

  // Extension view tabs (docs/plugins/extension-host.md §8, §16.5): launch page entries, the views.open capability and
  // the view viewer of file.viewer share this one entry.
  const handleOpenExtensionView = useCallback(
    (tab: ExtensionViewSidePaneTab) => {
      revealSidePaneForCurrentOwner();
      commitOpenedSidePaneState((current) => activateExtensionViewSidePane(current, tab));
      logger.info(`[App] Open the right panel mode=extension-view view=${tab.viewId}`);
    },
    [commitOpenedSidePaneState, revealSidePaneForCurrentOwner],
  );

  // Extension logs tab (docs/plugins/extension-host.md §16.8): shared by the launch page "Extension logs" row and the command center.
  const handleOpenExtensionLogs = useCallback(() => {
    revealSidePaneForCurrentOwner();
    commitOpenedSidePaneState(activateExtensionLogsSidePane);
    logger.info("[App] Open the right panel mode=extension-logs");
  }, [commitOpenedSidePaneState, revealSidePaneForCurrentOwner]);

  /**
   * `.xlsx` routing: when the built-in viewer panel is available, open a spreadsheets panel tab instead and inject the document to open,
   * and when the capability gate fails or something fails afterwards, go back to the old Preview Pane path through fallback (entry routing of docs/ui/office-file-preview.md).
   * Plugin viewers (file.viewer, docs/plugins/extension-host.md §16.5) come after the `.xlsx` constant and before the built-in preview:
   * a view opens one extension view tab per file; a surface reuses the same panel flow below (open_document).
   * Returning true means this open has been taken over; once the synchronous gate passes it is taken over, and fallback is called only on asynchronous failure.
   */
  const routeOfficeViewerFile = useCallback(
    (source: CodeViewerSource, fallback: () => void): boolean => {
      if (source.type !== "file" || !source.path) return false;
      // 1. The built-in `.xlsx` constant is checked first, with unchanged behavior; 2. then the plugin declarations are checked.
      const officeRoute = matchOfficeViewerSurfaceRoute(source.path);
      const pluginRoute = officeRoute ? null : routeFileViewer(source.path);
      if (!officeRoute && !pluginRoute) return false;
      const sessionId = pluginUiTarget.sessionId;
      const bridge = services.pluginUiBridgeService;
      // The source's own ownership comes first: a file link may point to another workspace, and the old path reads the file by the source's ownership;
      // the panel, its MCP server and the pane session are all bound to the current workspace, and when the source belongs to another workspace
      // (even a local one) it cannot be addressed correctly, so it must fall back to the old path, and an external path must not be mapped into the current workspace.
      // Identity inheritance semantics are aligned with the old path (code-viewer services resolution in AnimatedSidePanePanel):
      // when the source explicitly carries a workspace root, the identity is not inherited from the current workspace: identity is optional, and when missing the root path is the identity;
      // otherwise a cross-workspace source with a missing identity would pass the ownership check and map a same-named file under another root into the current workspace.
      const sourceHasOwnWorkspace = source.workspacePath !== undefined;
      const sourceWorkspaceIdentity = sourceHasOwnWorkspace
        ? source.workspaceIdentity
        : (source.workspaceIdentity ?? workspaceIdentity);
      const sourceRemoteSessionId = source.workspaceRemoteSessionId ?? workspaceRemoteSessionId;
      const sourceWorkspaceKey =
        sourceWorkspaceIdentity?.trim() || (source.workspacePath ?? workspaceAbsPath);
      const shellWorkspaceKey = workspaceIdentity?.trim() || workspaceAbsPath;
      const sourceInLocalShellWorkspace =
        (!source.workspacePath ||
          areWorkspaceFilePathsEqual(source.workspacePath, workspaceAbsPath)) &&
        sourceWorkspaceKey === shellWorkspaceKey &&
        !sourceRemoteSessionId &&
        !workspaceRemoteSessionId &&
        !isRemoteWorkspaceIdentity(sourceWorkspaceIdentity ?? "");
      // Plugin viewers apply only to files of the local workspace (§16.5); a view viewer does not need a session.
      if (!sourceInLocalShellWorkspace || !optionalPlatform?.pluginSandbox) return false;
      // Strictly relativize: a path outside the workspace / out of bounds returns null and falls back, never degrading to the file name
      // (open_document resolves with the current workspace as root, and a file name would silently open another file with the same name).
      const relativePath = resolveOfficeViewerDocumentPath({
        workspacePath: source.workspacePath ?? workspaceAbsPath,
        filePath: source.path,
      });
      if (!relativePath) return false;
      if (pluginRoute?.target.kind === "view") {
        if (!pluginRoute.view) return false;
        logger.lifecycle.info("[extension-slots] file viewer routed", {
          itemId: pluginRoute.itemId,
          target: "view",
          path: relativePath,
        });
        handleOpenExtensionView(
          buildFileViewerTab(pluginRoute.view, {
            path: relativePath,
            workspace: {
              workspacePath: workspaceAbsPath,
              ...(workspaceIdentity ? { workspaceIdentity } : {}),
            },
          }),
        );
        return true;
      }
      const route = officeRoute ?? {
        pluginId: pluginRoute!.pluginId,
        surfaceId: pluginRoute!.target.id,
      };
      if (!sessionId || !bridge) return false;
      if (pluginRoute) {
        logger.lifecycle.info("[extension-slots] file viewer routed", {
          itemId: pluginRoute.itemId,
          target: "surface",
          path: relativePath,
        });
      }
      void (async () => {
        try {
          const surfaces = await bridge.listSurfaces({
            workspacePath: workspaceAbsPath,
            ...(workspaceIdentity ? { workspaceIdentity } : {}),
          });
          const surface =
            surfaces.find(
              (item) => item.pluginId === route.pluginId && item.id === route.surfaceId,
            ) ?? null;
          if (!surface) throw new Error(`office viewer surface not found: ${route.surfaceId}`);
          const request: OpenPluginUiSideTabRequest = {
            parentSessionId: sessionId,
            surfaceId: surface.id,
            serverName: surface.server,
            pluginId: surface.pluginId,
            resourceUri: surface.resourceUri,
            instanceId: `file:${relativePath}`,
            title: source.title || getPathLeaf(source.path),
            workspacePath: workspaceAbsPath,
            ...(workspaceIdentity ? { workspaceIdentity } : {}),
            remoteSessionId: workspaceRemoteSessionId ?? null,
          };
          // One instance tab per file: different files coexist without overwriting each other, and the same file is deduplicated and focused by a deterministic tab id.
          revealSidePaneForCurrentOwner();
          commitOpenedSidePaneState((current) =>
            openPluginUiSidePane(current, {
              ...request,
              workspaceKey: workspaceIdentity?.trim() || workspaceAbsPath,
            }),
          );
          logger.debug("[App] Open the office viewer panel and load the file", {
            surfaceId: surface.id,
            path: source.path,
            workspaceKey: workspaceIdentity?.trim() || workspaceAbsPath,
          });
          queueOfficeViewerPendingOpen({
            tabId: buildPluginUiSidePaneTabId(request),
            relativePath,
            source,
            onFallback: fallback,
          });
        } catch (error) {
          logger.warn("[office-viewer] Routing to the viewer panel failed, falling back to the Preview Pane preview", {
            path: source.path,
            message: error instanceof Error ? error.message : String(error),
          });
          fallback();
        }
      })();
      return true;
    },
    [
      commitOpenedSidePaneState,
      handleOpenExtensionView,
      optionalPlatform,
      pluginUiTarget.sessionId,
      revealSidePaneForCurrentOwner,
      routeFileViewer,
      services,
      workspaceAbsPath,
      workspaceIdentity,
      workspaceRemoteSessionId,
    ],
  );

  const handleNavigateFileManager = useCallback(
    (tabId: string, source: CodeViewerSource) => {
      // When a .xlsx is clicked in the file tree inside a file-manager tab, a viewer panel tab opens instead, and this tab's preview area is left alone.
      const fallback = () =>
        commitSidePaneState((current) => navigateFileManagerSidePane(current, tabId, source));
      if (routeOfficeViewerFile(source, fallback)) return;
      fallback();
    },
    [commitSidePaneState, routeOfficeViewerFile],
  );

  // After a file link locate runs, the preview reports back and it is recorded on the matching tab; remounting or content refresh no longer repeats the locate (docs/ui/preview-pane.md).
  const handleCodeViewerFocusRequestApplied = useCallback(
    (tabId: string, requestId: string) => {
      const current = latestSidePaneMemoryRef.current.sidePaneState;
      if (markCodeViewerFocusRequestApplied(current, tabId, requestId) === current) return;
      commitSidePaneState((state) => markCodeViewerFocusRequestApplied(state, tabId, requestId));
    },
    [commitSidePaneState],
  );

  const handleOpenCodeViewer = useCallback(
    (source: CodeViewerSource) => {
      const fallback = () => {
        revealSidePaneForCurrentOwner();
        commitOpenedSidePaneState((current) => {
          const next = openCodeViewerSidePane(current, source, sidePaneOwnerIdRef.current);
          const activeTab = getActiveSidePaneTab(next);
          const activePath =
            activeTab?.type === "code-viewer" ? (activeTab.source.path ?? "none") : "none";
          logger.info(
            `[App] Switch the right panel mode=code-viewer workspace=${workspaceAbsPath} title=${source.title} path=${activePath} tabs=${next.tabs.length}`,
          );
          return next;
        });
      };
      if (routeOfficeViewerFile(source, fallback)) return;
      fallback();
    },
    [
      commitOpenedSidePaneState,
      revealSidePaneForCurrentOwner,
      routeOfficeViewerFile,
      workspaceAbsPath,
    ],
  );

  const handleOpenCodeViewers = useCallback(
    (sources: readonly CodeViewerSource[]) => {
      if (sources.length === 0) return;
      revealSidePaneForCurrentOwner();
      commitOpenedSidePaneState((current) => {
        const next = openCodeViewerSidePanes(current, sources, sidePaneOwnerIdRef.current, 0);
        logger.info(
          `[App] Batch open the right preview workspace=${workspaceAbsPath} sources=${sources.length} tabs=${next.tabs.length}`,
        );
        return next;
      });
    },
    [commitOpenedSidePaneState, revealSidePaneForCurrentOwner, workspaceAbsPath],
  );

  const handleOpenBrowserUrl = useCallback(
    (request: string | EmbeddedBrowserOpenUrlRequest) => {
      const payload: EmbeddedBrowserOpenUrlRequest =
        typeof request === "string" ? { url: request, disposition: "foreground-tab" } : request;
      const sourceWorkspaceKey = payload.workspaceKey ?? activeWorkspaceKeyRef.current;
      const sourceSessionId = payload.sessionId ?? sidePaneOwnerIdRef.current;
      const sourceRemoteSessionId =
        payload.remoteSessionId ?? workspaceRemoteSessionId ?? undefined;
      const isCurrentOwner =
        sourceWorkspaceKey === activeWorkspaceKeyRef.current &&
        (sourceRemoteSessionId ?? "") === (workspaceRemoteSessionId ?? "") &&
        sourceSessionId === sidePaneOwnerIdRef.current;
      if (!supportsEmbeddedBrowser) {
        // The Web side has no built-in browser panel, so this falls back to a new browser tab, at least keeping external links reachable.
        window.open(payload.url, "_blank", "noopener,noreferrer");
        return;
      }

      // Interaction note: the message area is only responsible for raising the intent "open this URL",
      // while the real webview navigation, address validation and panel show/hide are still handled together on the browser panel side.
      const isShareUrl = /^https?:\/\/[^/]+\/(?:cn\/)?share\/[^/]+$/u.test(payload.url);
      const targetTabId = `browser:${createUuid()}`;
      // When an Agent-controlled guest triggers a popup, the new page still belongs to the model operation chain; it must not
      // be treated as a Browser tab newly opened by a human, inheriting the free size/zoom preference saved in setting.json.
      const agentOpened = isAgentOpenedBrowserPopup(payload);
      // The webview popup event used to carry only the URL, so a late event from conversation 1 would be taken over by the owner of the current conversation 2.
      // Keep the source scope, and grab focus only when the source is still the current owner.
      if (!isShareUrl && isCurrentOwner) {
        setBrowserNavigationRequest({
          id: createUuid(),
          targetTabId,
          url: payload.url,
        });
      }
      if (isCurrentOwner) revealSidePaneForCurrentOwner();
      logger.info(
        `[App] ${isCurrentOwner ? "Switch" : "Mounted in background"} right panel mode=browser workspace=${sourceWorkspaceKey} sessionId=${sourceSessionId} url=${payload.url}`,
      );
      commitOpenedSidePaneState((current) =>
        isShareUrl
          ? openOrActivateBrowserSidePaneByUrl(current, {
              initialUrl: payload.url,
              ownerTaskId: sourceSessionId,
              workspaceKey: sourceWorkspaceKey,
              ...(sourceRemoteSessionId ? { remoteSessionId: sourceRemoteSessionId } : {}),
            })
          : openBrowserSidePane(current, {
              tabId: targetTabId,
              initialUrl: payload.url,
              ownerTaskId: sourceSessionId,
              workspaceKey: sourceWorkspaceKey,
              // These two paths already have an owner, so remoteSessionId is not borrowed from the current UI; it must be frozen at creation.
              ...(sourceRemoteSessionId ? { remoteSessionId: sourceRemoteSessionId } : {}),
              activate: isCurrentOwner,
              agentOpened,
            }),
      );
    },
    [
      commitOpenedSidePaneState,
      revealSidePaneForCurrentOwner,
      supportsEmbeddedBrowser,
      workspaceAbsPath,
      workspaceRemoteSessionId,
    ],
  );

  const handleToggleBrowser = useCallback(() => {
    if (!supportsEmbeddedBrowser) {
      // Capability boundary: Web/mobile currently do not support the Electron webview, so no Browser side pane is created.
      logger.info(`[App] The current shell does not support an embedded browser, ignoring the switch request workspace=${workspaceAbsPath}`);
      return;
    }

    commitOpenedSidePaneState((current) => {
      const activeTab = getActiveSidePaneTab(current);
      const closingActiveBrowser =
        activeTab?.type === "browser" &&
        sidePaneOwnerKey(activeTab.ownerTaskId) === sidePaneOwnerKey(sidePaneOwnerIdRef.current);
      const next = toggleBrowserSidePane(
        current,
        sidePaneOwnerIdRef.current,
        workspaceRemoteSessionId,
      );
      if (!closingActiveBrowser) {
        revealSidePaneForCurrentOwner();
      }
      const nextActiveTab = getActiveSidePaneTab(next);
      logger.info(
        `[App] Switch the right panel mode=${nextActiveTab?.type ?? "none"} workspace=${workspaceAbsPath} tabs=${next?.tabs.length ?? 0}`,
      );
      return next;
    });
  }, [
    commitOpenedSidePaneState,
    revealSidePaneForCurrentOwner,
    supportsEmbeddedBrowser,
    workspaceAbsPath,
    workspaceRemoteSessionId,
  ]);

  const handleOpenBrowserTab = useCallback(() => {
    if (!supportsEmbeddedBrowser) {
      // Capability boundary: Web/mobile currently do not support the Electron webview, so no Browser side pane is created.
      logger.info(`[App] The current shell does not support an embedded browser, ignoring the create request workspace=${workspaceAbsPath}`);
      return;
    }

    revealSidePaneForCurrentOwner();
    commitOpenedSidePaneState((current) => {
      const next = openBrowserSidePane(current);
      const activeTab = getActiveSidePaneTab(next);
      logger.info(
        `[App] New right browser tab=${activeTab?.id ?? "none"} workspace=${workspaceAbsPath} tabs=${next.tabs.length}`,
      );
      return next;
    });
  }, [
    commitOpenedSidePaneState,
    revealSidePaneForCurrentOwner,
    supportsEmbeddedBrowser,
    workspaceAbsPath,
  ]);

  const handleOpenBrowserPermissionSettings = useCallback(
    (origin: string) => {
      if (!supportsEmbeddedBrowser) return;
      revealSidePaneForCurrentOwner();
      commitOpenedSidePaneState((current) =>
        openBrowserPermissionsSidePane(current, {
          origin,
          ownerTaskId: sidePaneOwnerIdRef.current,
          workspaceKey: activeWorkspaceKeyRef.current,
        }),
      );
    },
    [commitOpenedSidePaneState, revealSidePaneForCurrentOwner, supportsEmbeddedBrowser],
  );

  // The group of Browser View events below are all authoritative forwards from the main side,
  // and isWorkspaceVisible (= !isSettingsTabActive) must not be used as the subscription gate. The settings page is an overlay; the App is not
  // unmounted but that flag turns false, and after the effect cleanup unsubscribes, events sent by main go straight into a black hole: a lost ready would make
  // waitForGuest time out after 10 seconds and delete the tab with closeTabDurably, and when the user leaves the settings page the sidebar is empty.
  // Visibility only expresses "whether it is shown to the user right now" and cannot decide "whether to receive authoritative events"; whether to grab focus is still decided by the scope match of shouldReveal,
  // so this no longer depends on isWorkspaceVisible.
  useEffect(() => {
    if (!supportsEmbeddedBrowser || !isDesktop || !platform?.onOpenBrowserUrl) {
      return;
    }

    return platform.onOpenBrowserUrl((request) => {
      // target=_blank/window.open inside a webview used to be either swallowed by the popup policy,
      // or handed to Electron to create a BrowserWindow by default. The main process now intercepts and validates the URL,
      // and the renderer here only lands the controlled request on the right Browser tab of the currently visible workspace.
      logger.info(
        `[App] A webview asked to open a right browser tab workspace=${workspaceAbsPath} url=${request.url} disposition=${request.disposition}`,
      );
      handleOpenBrowserUrl(request);
    });
  }, [handleOpenBrowserUrl, isDesktop, platform, supportsEmbeddedBrowser, workspaceAbsPath]);

  // Browser Use events carry the workspace/session frozen at creation; a late event is only mounted in the background and must not grab the current conversation's focus.
  const handleBrowserViewReady = useCallback(
    (
      payload: Parameters<NonNullable<IPlatformService["onBrowserViewReady"]>>[0] extends (
        value: infer Payload,
      ) => void
        ? Payload
        : never,
    ) => {
      if (!isDesktop) return;
      const activeScope = {
        workspaceKey: activeWorkspaceKeyRef.current,
        remoteSessionId: workspaceRemoteSessionId ?? undefined,
        ownerTaskId: sidePaneOwnerIdRef.current,
      };
      const result = applyBrowserUseSidePaneEvent(
        latestSidePaneMemoryRef.current.sidePaneState,
        payload,
        activeScope,
      );
      commitSidePaneState(() => result.state);
      if (result.shouldReveal) revealSidePaneForCurrentOwner();
      logger.info(
        `[App] ${result.shouldReveal ? "Expand and activate" : "Mounted in background"} browser-use tab workspace=${payload.workspaceKey} sessionId=${payload.sessionId} tabId=${payload.tabId}`,
      );
    },
    [commitSidePaneState, isDesktop, revealSidePaneForCurrentOwner, workspaceRemoteSessionId],
  );

  useEffect(() => {
    if (!isDesktop || !platform?.onBrowserViewReady) return;
    return platform.onBrowserViewReady(handleBrowserViewReady);
  }, [handleBrowserViewReady, isDesktop, platform]);

  useEffect(() => {
    if (!isDesktop || !platform?.onBrowserViewOperation) return;
    return platform.onBrowserViewOperation((payload) => {
      const operationUntil = Date.now() + BROWSER_USE_OPERATION_INDICATOR_DURATION_MS;
      commitSidePaneState((current) =>
        markBrowserUseSidePaneTabOperation(current, {
          ...payload,
          operationUntil,
        }),
      );
      // browser command is the same order of magnitude as the message stream, so production must not write info logs.
      logger.debug("[App] browser-use operation", {
        operationUntil,
        sessionId: payload.sessionId,
        tabId: payload.tabId,
        workspaceKey: payload.workspaceKey,
      });
    });
  }, [commitSidePaneState, isDesktop, platform]);

  useEffect(() => {
    if (!isDesktop || !platform?.onBrowserViewVisibility) return;
    return platform.onBrowserViewVisibility((payload) => {
      if (payload.visible && payload.tabId) {
        const result = applyBrowserUseSidePaneVisibilityEvent(
          latestSidePaneMemoryRef.current.sidePaneState,
          { ...payload, tabId: payload.tabId },
          {
            workspaceKey: activeWorkspaceKeyRef.current,
            remoteSessionId: workspaceRemoteSessionId ?? undefined,
            ownerTaskId: sidePaneOwnerIdRef.current,
          },
        );
        if (result.didMatch) {
          activeTabByOwnerRef.current.set(
            `${payload.workspaceKey}::${payload.sessionId}`,
            `browser-use:${payload.tabId}`,
          );
        } else {
          // visibility is the same order of magnitude as browser command; ignoring a late event is logged only in development, to avoid flushing to disk in production.
          logger.debug("[App] Ignoring browser-use visibility with no existing shell", {
            sessionId: payload.sessionId,
            tabId: payload.tabId,
            workspaceKey: payload.workspaceKey,
          });
        }
        commitSidePaneState(() => result.state);
        if (result.shouldReveal) revealSidePaneForCurrentOwner();
        return;
      }

      const active = getActiveSidePaneTab(latestSidePaneMemoryRef.current.sidePaneState);
      if (
        active?.type === "browser-use" &&
        active.workspaceKey === payload.workspaceKey &&
        (active.remoteSessionId ?? "") === (payload.remoteSessionId ?? "") &&
        active.sessionId === payload.sessionId &&
        active.browserId === payload.browserId &&
        active.browserGeneration === payload.browserGeneration &&
        (payload.tabId === undefined || active.tabId === payload.tabId)
      ) {
        setIsSidePaneCollapsed(true);
      }
    });
  }, [
    commitSidePaneState,
    isDesktop,
    platform,
    revealSidePaneForCurrentOwner,
    workspaceRemoteSessionId,
  ]);

  useEffect(() => {
    if (!isDesktop || !platform?.onBrowserViewCloseTab) return;
    return platform.onBrowserViewCloseTab((payload) => {
      const findTargetId = (state: WorkspaceSidePaneState | null) =>
        state?.tabs.find(
          (tab) =>
            (tab.type === "browser-use" && tab.tabId === payload.tabId) ||
            (tab.type === "browser" && tab.id === payload.tabId),
        )?.id ?? null;

      // side pane state is stored separately per workspace, so looking for the target tab only in the "currently active workspace" misses it.
      // When an Agent closes a tab the user may have switched to another workspace, and the notice is silently dropped, so the persisted state of the original workspace
      // still keeps this tab; after switching back, the main-side logical tab it corresponds to no longer exists, and clicking × cannot close it, making it a ghost tab.
      // Once the notice carries the owner scope, it is routed here by workspaceKey to the matching workspace's memory and deleted directly.
      // Only workspaceKey is used for routing and no longer filtered by session: main has already decided this tab is closed, and the renderer-side shell
      // should converge no matter which task it belongs to; tabId itself is globally unique, so there is no wrong deletion across workspaces.
      const targetWorkspaceKey = payload.workspaceKey;
      if (targetWorkspaceKey && targetWorkspaceKey !== activeSidePaneMemoryKeyRef.current) {
        const stored = readTaskSidePaneMemoryState(targetWorkspaceKey);
        const targetId = findTargetId(stored.sidePaneState);
        if (!targetId) return;
        const nextState = closeSidePaneTab(stored.sidePaneState, targetId);
        saveTaskSidePaneMemoryState(targetWorkspaceKey, {
          sidePaneState: nextState,
          isSidePaneCollapsed: stored.isSidePaneCollapsed,
        });
        return;
      }

      commitSidePaneState((current) => {
        const targetId = findTargetId(current);
        if (!targetId) return current;
        return closeSidePaneTabForScope(current, targetId, currentSidePaneScope());
      });
    });
  }, [commitSidePaneState, currentSidePaneScope, isDesktop, platform]);

  useEffect(() => {
    if (!isDesktop || !platform?.onBrowserViewSuspend) return;
    return platform.onBrowserViewSuspend((payload) => {
      commitSidePaneState((current) => {
        const target = current?.tabs.find(
          (tab) =>
            ((tab.type === "browser-use" && tab.tabId === payload.tabId) ||
              (tab.type === "browser" && tab.id === payload.tabId)) &&
            tab.workspaceKey === payload.workspaceKey &&
            (tab.remoteSessionId ?? "") === (payload.remoteSessionId ?? "") &&
            (tab.type === "browser-use"
              ? tab.sessionId === payload.sessionId
              : (tab.ownerTaskId ?? "unscoped") === payload.sessionId),
        );
        if (!target) return current;
        return applyBrowserTabResidencyEvent(current, payload);
      });
    });
  }, [commitSidePaneState, isDesktop, platform]);

  useEffect(() => {
    if (!isDesktop || !platform?.onBrowserViewRestore) return;
    return platform.onBrowserViewRestore((payload) => {
      commitSidePaneState((current) => applyBrowserTabResidencyEvent(current, payload));
    });
  }, [commitSidePaneState, isDesktop, platform]);

  const handleToggleGit = useCallback(() => {
    commitOpenedSidePaneState((current) => {
      if (isOfficeMode && !current?.tabs.some((tab) => tab.type === "git")) return current;
      const closingActiveGit = getActiveSidePaneTab(current)?.type === "git";
      const next = toggleGitSidePane(current);
      if (!closingActiveGit) {
        revealSidePaneForCurrentOwner();
      }
      const activeTab = getActiveSidePaneTab(next);
      logger.info(
        `[App] Switch the right panel mode=${activeTab?.type ?? "none"} workspace=${workspaceAbsPath} tabs=${next?.tabs.length ?? 0}`,
      );
      return next;
    });
  }, [isOfficeMode, commitOpenedSidePaneState, revealSidePaneForCurrentOwner, workspaceAbsPath]);

  const handleOpenGit = useCallback(() => {
    commitOpenedSidePaneState((current) => {
      if (isOfficeMode && !current?.tabs.some((tab) => tab.type === "git")) return current;
      const next = activateGitSidePane(current);
      // The file change lookup only needs to "make sure the Git panel is open" and must not reuse toggle.
      // If it is already on the Git tab, toggle would close it, so switching to the file change scope would show no content.
      revealSidePaneForCurrentOwner();
      logger.info(
        `[App] Open the right panel mode=git workspace=${workspaceAbsPath} tabs=${next.tabs.length}`,
      );
      return next;
    });
  }, [isOfficeMode, commitOpenedSidePaneState, revealSidePaneForCurrentOwner, workspaceAbsPath]);

  const handleOpenTreemapping = useCallback(
    (source?: TreemappingSidePaneTab["source"]) => {
      // The Treemapping feature currently needs to be hidden from the sidebar. The callback shape is kept for message chain compatibility,
      // but no side pane tab is created any more, so the header or an old entry cannot bypass the menu hiding.
      logger.debug(
        `[App] Hid the treemapping sidebar entry workspace=${workspaceAbsPath} source=${source?.kind ?? "current"}`,
      );
    },
    [workspaceAbsPath],
  );

  const handleOpenWhiteboard = useCallback(() => {
    const board = useWhiteboardStore.getState().createBoard({
      defaultNamePrefix: defaultWhiteboardNamePrefix,
      workspaceIdentity,
      workspacePath: workspaceAbsPath,
    });
    revealSidePaneForCurrentOwner();
    commitOpenedSidePaneState((current) => {
      const next = openWhiteboardSidePane(current, {
        boardId: board.id,
        title: board.name,
      });
      logger.info(
        `[App] Open the right panel mode=whiteboard workspace=${workspaceAbsPath} board=${board.id} tabs=${next.tabs.length}`,
      );
      return next;
    });
  }, [
    commitOpenedSidePaneState,
    defaultWhiteboardNamePrefix,
    revealSidePaneForCurrentOwner,
    workspaceAbsPath,
    workspaceIdentity,
  ]);

  const handleOpenNewSidePaneTab = useCallback(() => {
    revealSidePaneForCurrentOwner();
    commitOpenedSidePaneState(activateNewTabSidePane);
  }, [commitOpenedSidePaneState, revealSidePaneForCurrentOwner]);

  const handleOpenPluginMarket = useCallback(() => {
    revealSidePaneForCurrentOwner();
    commitOpenedSidePaneState(activatePluginMarketSidePane);
  }, [commitOpenedSidePaneState, revealSidePaneForCurrentOwner]);

  const handleOpenDeveloperTools = useCallback(() => {
    revealSidePaneForCurrentOwner();
    commitOpenedSidePaneState((current) => {
      const next = activateDeveloperToolsSidePane(current);
      logger.info(
        `[App] Open the right panel mode=developer-tools workspace=${workspaceAbsPath} tabs=${next.tabs.length}`,
      );
      return next;
    });
  }, [commitOpenedSidePaneState, revealSidePaneForCurrentOwner, workspaceAbsPath]);

  const handleOpenTerminalTab = useCallback(() => {
    if (isOfficeMode) return;
    revealSidePaneForCurrentOwner();
    commitOpenedSidePaneState((current) => {
      const title = createTerminalSidePaneTitle(current, workspaceAbsPath);
      const next = openTerminalSidePane(current, {
        title,
        cwd: workspaceAbsPath,
        remoteSessionId: workspaceRemoteSessionId,
      });
      logger.info(
        `[App] New right terminal tab=${title} workspace=${workspaceAbsPath} tabs=${next.tabs.length}`,
      );
      return next;
    });
  }, [
    isOfficeMode,
    commitOpenedSidePaneState,
    revealSidePaneForCurrentOwner,
    workspaceAbsPath,
    workspaceRemoteSessionId,
  ]);

  const handleOpenModelTrajectory = useCallback(
    (params: { taskId: string; title?: string | null }) => {
      if (!params.taskId) {
        return;
      }
      revealSidePaneForCurrentOwner();
      commitOpenedSidePaneState((current) => {
        const next = openModelTrajectorySidePane(current, params);
        logger.info(
          `[App] Open the right panel mode=model-trajectory workspace=${workspaceAbsPath} taskId=${params.taskId} tabs=${next.tabs.length}`,
        );
        return next;
      });
    },
    [commitOpenedSidePaneState, revealSidePaneForCurrentOwner, workspaceAbsPath],
  );

  const handleOpenBackgroundBash = useCallback(
    (request: OpenBackgroundBashSideTabRequest) => {
      revealSidePaneForCurrentOwner();
      commitOpenedSidePaneState((current) => openBackgroundBashSidePane(current, request));
    },
    [commitOpenedSidePaneState, revealSidePaneForCurrentOwner],
  );

  const handleOpenSubagentSession = useCallback(
    (request: OpenScopedSubagentSideTabRequest) => {
      const workspaceKey = request.workspaceIdentity?.trim() || request.workspacePath;
      const rootSessionId = request.rootSessionId ?? request.parentSessionId;
      revealSidePaneForCurrentOwner();
      commitOpenedSidePaneState((current) => {
        const next = openSubagentSessionSidePane(current, {
          workspaceKey,
          workspacePath: request.workspacePath,
          ...(request.workspaceIdentity ? { workspaceIdentity: request.workspaceIdentity } : {}),
          ...(request.remoteSessionId ? { remoteSessionId: request.remoteSessionId } : {}),
          rootSessionId,
          parentSessionId: request.parentSessionId,
          childSessionId: request.childSessionId,
          subagentType: request.subagentType,
          title: request.title,
        });
        lastActiveSubagentTabByRootRef.current.set(rootSessionId, next.activeTabId);
        logger.debug(
          `[App] Open the sub-agent right tab parent=${request.parentSessionId} child=${request.childSessionId} workspace=${workspaceKey}`,
        );
        return next;
      });
    },
    [commitOpenedSidePaneState, revealSidePaneForCurrentOwner],
  );

  const handleOpenSubagentDirectory = useCallback(
    (request: OpenScopedSubagentDirectorySideTabRequest) => {
      const workspaceKey = request.workspaceIdentity?.trim() || request.workspacePath;
      const rootSessionId = request.rootSessionId ?? request.parentSessionId;
      revealSidePaneForCurrentOwner();
      commitOpenedSidePaneState((current) => {
        const next = openSubagentDirectorySidePane(current, {
          workspaceKey,
          workspacePath: request.workspacePath,
          ...(request.workspaceIdentity ? { workspaceIdentity: request.workspaceIdentity } : {}),
          ...(request.remoteSessionId ? { remoteSessionId: request.remoteSessionId } : {}),
          rootSessionId,
          parentSessionId: request.parentSessionId,
        });
        lastActiveSubagentTabByRootRef.current.set(rootSessionId, next.activeTabId);
        return next;
      });
    },
    [commitOpenedSidePaneState, revealSidePaneForCurrentOwner],
  );

  const handleSyncSubagentSessionTabs = useCallback(
    (request: import("@/lib/workspaceSidePane.js").SyncSubagentSessionTabsRequest) => {
      // Invalidated tabs from branch edit/retry are projection cleanup and do not enter "Recently closed".
      commitSidePaneState((current) => syncSubagentSessionSidePaneTabs(current, request));
    },
    [commitSidePaneState],
  );

  const handleOpenSelectionSideChat = useCallback(
    (request: OpenSelectionSideChatRequest) => {
      const workspaceKey = request.workspaceIdentity?.trim() || request.workspacePath;
      revealSidePaneForCurrentOwner();
      commitOpenedSidePaneState((current) => {
        const staleTab = request.replacesChildSessionId
          ? current?.tabs.find(
              (tab) =>
                tab.type === "selection-side-chat" &&
                tab.workspaceKey === workspaceKey &&
                tab.parentSessionId === request.parentSessionId &&
                tab.childSessionId === request.replacesChildSessionId,
            )
          : undefined;
        const withoutStale = staleTab ? closeSidePaneTab(current, staleTab.id) : current;
        return openSelectionSideChatPane(withoutStale, {
          ...request,
          workspaceKey,
        });
      });
      logger.debug("[App] Open the box-selection side session", {
        childSessionId: request.childSessionId,
        parentSessionId: request.parentSessionId,
        workspaceKey,
      });
    },
    [commitOpenedSidePaneState, revealSidePaneForCurrentOwner],
  );

  const handleOpenPlanDetail = useCallback(
    (request: OpenScopedPlanDetailSideTabRequest) => {
      const workspaceKey = request.workspaceIdentity?.trim() || request.workspacePath;
      revealSidePaneForCurrentOwner();
      commitOpenedSidePaneState((current) =>
        openPlanDetailSidePane(current, {
          ...request,
          workspaceKey,
        }),
      );
      logger.debug("[App] Open the plan details right tab", {
        parentSessionId: request.parentSessionId,
        toolCallId: request.toolCallId,
        workspaceKey,
      });
    },
    [commitOpenedSidePaneState, revealSidePaneForCurrentOwner],
  );

  const handleOpenPluginUi = useCallback(
    (request: OpenPluginUiSideTabRequest) => {
      const workspaceKey = request.workspaceIdentity?.trim() || request.workspacePath;
      revealSidePaneForCurrentOwner();
      commitOpenedSidePaneState((current) =>
        openPluginUiSidePane(current, { ...request, workspaceKey }),
      );
      logger.debug("[App] Open the plugin UI right tab", {
        parentSessionId: request.parentSessionId,
        toolCallId: request.toolCallId,
        pluginId: request.pluginId,
        workspaceKey,
      });
    },
    [commitOpenedSidePaneState, revealSidePaneForCurrentOwner],
  );

  const handleOpenWorkflowRun = useCallback(
    (request: OpenScopedWorkflowRunSideTabRequest) => {
      const workspaceKey = request.workspaceIdentity?.trim() || request.workspacePath;
      // An in-place replacement after "Configure" is not an open: a collapsed sidebar stays collapsed.
      const replaceRunId = request.replaceRunId;
      if (replaceRunId === undefined) setIsSidePaneCollapsed(false);
      commitOpenedSidePaneState((current) =>
        replaceRunId === undefined
          ? openWorkflowRunSidePane(current, { ...request, workspaceKey })
          : replaceWorkflowRunSidePane(current, { ...request, workspaceKey, replaceRunId }),
      );
      logger.debug("[App] Open the workflow run details right tab", {
        parentSessionId: request.parentSessionId,
        runId: request.runId,
        toolCallId: request.toolCallId,
        workspaceKey,
      });
    },
    [commitOpenedSidePaneState],
  );

  const handleOpenWorkflowRunDirectory = useCallback(
    (request: OpenScopedWorkflowRunDirectorySideTabRequest) => {
      const workspaceKey = request.workspaceIdentity?.trim() || request.workspacePath;
      setIsSidePaneCollapsed(false);
      commitOpenedSidePaneState((current) =>
        openWorkflowRunDirectorySidePane(current, {
          ...request,
          workspaceKey,
        }),
      );
      logger.debug("[App] Open the workflow run folder right tab", {
        parentSessionId: request.parentSessionId,
        workspaceKey,
      });
    },
    [commitOpenedSidePaneState],
  );

  const handleOpenWorkflowActorSession = useCallback(
    (request: OpenScopedWorkflowActorSessionSideTabRequest) => {
      const workspaceKey = request.workspaceIdentity?.trim() || request.workspacePath;
      setIsSidePaneCollapsed(false);
      commitOpenedSidePaneState((current) =>
        openWorkflowActorSessionSidePane(current, {
          ...request,
          workspaceKey,
        }),
      );
      logger.debug("[App] Open the workflow actor session right tab", {
        actorSessionId: request.actorSessionId,
        parentSessionId: request.parentSessionId,
        runId: request.runId,
        workspaceKey,
      });
    },
    [commitOpenedSidePaneState],
  );

  const handleOpenWorkflowWorkspace = useCallback(
    (request: OpenScopedWorkflowWorkspaceSideTabRequest) => {
      const workspaceKey = request.workspaceIdentity?.trim() || request.workspacePath;
      setIsSidePaneCollapsed(false);
      commitOpenedSidePaneState((current) =>
        openWorkflowWorkspaceSidePane(current, {
          ...request,
          workspaceKey,
        }),
      );
      logger.debug("[App] Open the workflow workspace right tab", {
        parentSessionId: request.parentSessionId,
        phaseId: request.phaseId,
        runId: request.runId,
        workspaceKey,
      });
    },
    [commitOpenedSidePaneState],
  );

  /**
   * Browser tab reused by URL (the landing point of opening an html artifact directly).
   *
   * Three differences from `handleOpenBrowserUrl`:
   * ① the landing point is claimed by URL instead of opening a new one each time; ② when an existing tab is hit it **still** sends one navigation request: the webview
   * stays on the old bytes and `initialUrl` has not changed, so the navigation at mount time does not run again
   * (UnifiedBrowserView's `lastAppliedInitialUrlRef` dedups by URL), and v2 would never show up;
   * ③ ownership is given by the caller and it is **always activated**: this path is triggered only by the user clicking an artifact, with no
   * background-mount case like `isCurrentOwner` (see the comment at ownerTaskId below).
   */
  const openFileUrlInBrowserSidePane = useCallback(
    (params: { url: string; ownerTaskId: string; workspaceKey: string }) => {
      const state = latestSidePaneMemoryRef.current.sidePaneState;
      const existing = findBrowserSidePaneTabByUrl(state, {
        initialUrl: params.url,
        ownerTaskId: params.ownerTaskId,
        workspaceKey: params.workspaceKey,
      });
      const targetTabId = existing?.id ?? `browser:${createUuid()}`;
      setBrowserNavigationRequest({ id: createUuid(), targetTabId, url: params.url });
      // Like the artifact tab, it only sets the current collapsed state and does not persist the preference: ownership is written as params.ownerTaskId,
      // while revealSidePaneForCurrentOwner records false under the **current** owner: on the hub's
      // path the two are not yet the same one.
      setIsSidePaneCollapsed(false);
      commitOpenedSidePaneState((current) =>
        openOrActivateBrowserSidePaneByUrl(current, {
          initialUrl: params.url,
          tabId: targetTabId,
          // Ownership is frozen explicitly, instead of relying on stampSidePaneTabsOwnership to stamp the current owner: the hub's artifact chip
          // first does handleSelectTaskInChat and then handleOpenWorkflowArtifact, and within the same synchronous block
          // sidePaneOwnerIdRef still sits on the previous conversation. The visibility of a browser tab is narrowed by ownerTaskId
          // (the default branch of isSidePaneTabVisibleInScope), and if this tab were stamped wrongly, it would never be visible again after the switch settles.
          // The artifact tab is not hurt by this move because it is narrowed by parentSessionId.
          ownerTaskId: params.ownerTaskId,
          workspaceKey: params.workspaceKey,
        }),
      );
      return targetTabId;
    },
    [commitOpenedSidePaneState],
  );

  /**
   * The **single** place that decides where an artifact click lands: an html that can be opened in the embedded browser opens the page directly, and everything else opens the artifact tab.
   *
   * What a direct open lacks is `sourcePath`: the run side panel can bring it (it has already merged the journal), while the pill summary deliberately does not
   * (state frame size, see `workflowRunArtifactSummarySchema`). When it is absent, the journal is queried once here.
   * If the query fails, an old CLI has no such query, or the artifact has no origin at all, everything falls back to the artifact tab: a click never lands on nothing.
   */
  const handleOpenWorkflowArtifact = useCallback(
    (request: OpenScopedWorkflowArtifactSideTabRequest) => {
      const workspaceKey = request.workspaceIdentity?.trim() || request.workspacePath;
      const openArtifactTab = () => {
        setIsSidePaneCollapsed(false);
        commitOpenedSidePaneState((current) =>
          openWorkflowArtifactSidePane(current, {
            ...request,
            workspaceKey,
          }),
        );
        logger.debug("[App] Open the workflow artifact right tab", {
          artifactId: request.artifactId,
          parentSessionId: request.parentSessionId,
          runId: request.runId,
          workspaceKey,
        });
      };

      if (
        !shouldOpenWorkflowArtifactInBrowser({
          contentType: request.contentType,
          supportsEmbeddedBrowser,
          workspaceIdentity: request.workspaceIdentity,
          remoteSessionId: request.remoteSessionId,
        })
      ) {
        openArtifactTab();
        return;
      }

      const openInBrowser = (sourcePath: string) => {
        // A workspace-relative sourcePath joined with workspacePath is the real local location; it is the same path as the
        // "Open in browser" on the artifact card (localSourcePath of WorkflowArtifactSidePane).
        const localHtmlPath = joinFilePath(request.workspacePath, sourcePath);
        // 47g: this page was written by the AI; ask first. If the user says no, show the artifact tab instead.
        if (!confirmOpenGeneratedHtml(localHtmlPath)) {
          openArtifactTab();
          return;
        }
        const url = toFileUrl(localHtmlPath);
        const tabId = openFileUrlInBrowserSidePane({
          url,
          ownerTaskId: request.parentSessionId,
          workspaceKey,
        });
        logger.debug("[App] An html artifact opens a browser tab directly", {
          artifactId: request.artifactId,
          parentSessionId: request.parentSessionId,
          runId: request.runId,
          tabId,
          workspaceKey,
        });
      };

      const knownSourcePath = request.sourcePath?.trim();
      if (knownSourcePath) {
        openInBrowser(knownSourcePath);
        return;
      }

      void (async () => {
        try {
          // The criterion already guarantees a local workspace (no workspaceIdentity / remoteSessionId),
          // so only workspacePath is carried here.
          const result = await sparkAgentService.conversationWorkflowRunArtifactsV4({
            workspacePath: request.workspacePath,
            sessionId: request.parentSessionId,
            runId: request.runId,
          });
          const sourcePath = result.artifacts
            .find((artifact) => artifact.id === request.artifactId)
            ?.sourcePath?.trim();
          if (!sourcePath) {
            logger.debug("[App] The html artifact has no workspace origin, falling back to the artifact tab", {
              artifactId: request.artifactId,
              runId: request.runId,
            });
            openArtifactTab();
            return;
          }
          openInBrowser(sourcePath);
        } catch (error) {
          logger.warn("[App] Failed to look up the artifact origin, falling back to the artifact tab", {
            artifactId: request.artifactId,
            error: error instanceof Error ? error.message : String(error),
            runId: request.runId,
          });
          openArtifactTab();
        }
      })();
    },
    [
      commitOpenedSidePaneState,
      openFileUrlInBrowserSidePane,
      supportsEmbeddedBrowser,
      sparkAgentService,
    ],
  );

  const closeSelectionSideChatRuntime = useCallback(
    (
      tab: Extract<WorkspaceSidePaneTab, { type: "selection-side-chat" }>,
      sessionService = sparkSessionService,
    ) => {
      clearSelectionSideChat(tab.childSessionId);
      clearConversationSelectionReferenceScope(tab.childSessionId, tab.workspaceKey);
      void sessionService
        .closeSession({
          workspacePath: tab.workspacePath,
          ...(tab.workspaceIdentity ? { workspaceIdentity: tab.workspaceIdentity } : {}),
          sessionId: tab.childSessionId,
        })
        .catch((error) => {
          if (String(error).includes("sessionNotFound")) return;
          logger.warn("[App] Failed to close the box-selection side session runtime", {
            childSessionId: tab.childSessionId,
            error: error instanceof Error ? error.message : String(error),
          });
        });
    },
    [sparkSessionService],
  );

  useEffect(() => {
    const subscription = subscribeTasksRemoved(
      {
        windowControllerService,
        sparkTaskService,
        workspacePath: workspaceAbsPath,
        workspaceIdentity,
      },
      (signal) => {
        if (signal.permanentlyDeleted) {
          logger.debug("[archive-management] Sync the permanent deletion cleanup", {
            count: signal.taskIds.length,
            workspaceIdentity: signal.workspaceIdentity,
          });
          for (const taskId of signal.taskIds) {
            if (signal.permanentlyDeleted) {
              clearBrowserRecentVisitsForTask(
                signal.workspaceIdentity?.trim() || signal.workspacePath,
                taskId,
              );
            }
            useSparkSessionStore
              .getState()
              .removeTaskState(signal.workspacePath, taskId, signal.workspaceIdentity);
            forgetWorkspaceConversation(signal, taskId);
          }
        }
        // After archive / delete the task leaves the list, and the tabs under its name have no scope left to show them; leftovers cannot be closed from the UI.
        // Browser / browser-use have their guest closed by main and the shell removed via BrowserViewCloseTab, so only the other tabs are closed here.
        const workspaceKey = signal.workspaceIdentity?.trim() || signal.workspacePath;
        const isClosing = (tab: WorkspaceSidePaneTab) =>
          tab.type !== "browser" &&
          tab.type !== "browser-use" &&
          signal.taskIds.some((taskId) => isSidePaneTabOwnedByTask(tab, workspaceKey, taskId));
        // Bug root cause: the signal covers all workspaces in the window, while the current Provider's session service belongs to the workspace being shown;
        // using it to close the side-chat child sessions of other workspaces (possibly on a remote Host) would send to the wrong Host and leak the runtime. Resolve by the signal's workspace.
        const { baseServices, sessionsById } = useRemoteWorkspaceSessionStore.getState();
        const signalSessionService = resolveWorkspaceServicesForTarget({
          currentContextServices: services,
          resolvedRemoteSessionId: signal.remoteSessionId ?? null,
          baseServices,
          sessionsById,
          isRemoteTarget: Boolean(signal.remoteSessionId),
        }).sparkSessionService;
        const releaseRuntimes = (tabs: WorkspaceSidePaneTab[]) => {
          for (const tab of tabs) {
            if (tab.type === "selection-side-chat") {
              closeSelectionSideChatRuntime(tab, signalSessionService);
            }
            if (tab.type === "terminal") sidePaneTerminalSessionRegistry.release(tab.id);
          }
        };
        for (const taskId of signal.taskIds) {
          clearConversationSelectionReferenceScope(taskId, workspaceKey);
        }

        if (workspaceKey !== activeSidePaneMemoryKeyRef.current) {
          const stored = readTaskSidePaneMemoryState(workspaceKey);
          const closingTabs = stored.sidePaneState?.tabs.filter(isClosing) ?? [];
          if (closingTabs.length === 0) return;
          releaseRuntimes(closingTabs);
          saveTaskSidePaneMemoryState(workspaceKey, {
            sidePaneState: closingTabs.reduce<WorkspaceSidePaneState | null>(
              (state, tab) => closeSidePaneTab(state, tab.id),
              stored.sidePaneState,
            ),
            isSidePaneCollapsed: stored.isSidePaneCollapsed,
          });
        } else {
          const closingTabs =
            latestSidePaneMemoryRef.current.sidePaneState?.tabs.filter(isClosing) ?? [];
          if (closingTabs.length === 0) return;
          releaseRuntimes(closingTabs);
          const closingIds = closingTabs.map((tab) => tab.id);
          commitSidePaneState((current) =>
            closeSidePaneTabs(current, closingIds, currentSidePaneScope()),
          );
        }
        logger.info("[App] The task was archived or deleted, closing its right panel tab", {
          taskIds: signal.taskIds,
          workspaceKey,
        });
      },
    );
    return () => subscription?.dispose();
  }, [
    closeSelectionSideChatRuntime,
    commitSidePaneState,
    currentSidePaneScope,
    services,
    windowControllerService,
    workspaceAbsPath,
    workspaceIdentity,
    sparkTaskService,
  ]);

  // Subscribe to the "open model call trace" request: it is raised deep in the menu through a singleton store, and consumed here after matching by workspaceKey.
  useModelTrajectoryOpenBridge(
    workspaceIdentity?.trim() || workspaceAbsPath,
    handleOpenModelTrajectory,
  );

  const handleToggleTerminal = useCallback(() => {
    setIsTerminalOpen((open) => {
      if (isOfficeMode && !open) return open;
      const nextOpen = !open;
      logger.info("[App] Toggle the bottom terminal panel", {
        open: nextOpen,
        workspace: workspaceAbsPath,
      });
      return nextOpen;
    });
  }, [isOfficeMode, workspaceAbsPath]);

  const handleToggleSidebar = useCallback(() => {
    setIsSidebarVisible((visible) => !visible);
  }, []);

  // Auto-hide mode switch. Entering starts hidden (hover the left edge to reveal,
  // or use the normal toggle to pin the floating sidebar open); leaving restores
  // the open docked sidebar so nobody lands on a "where did it go" state.
  const isSidebarAutoHideRef = useRef(isSidebarAutoHide);
  isSidebarAutoHideRef.current = isSidebarAutoHide;

  const handleSetSidebarAutoHide = useCallback((next: boolean) => {
    setIsSidebarAutoHideState(next);
    writeSafeLocalStorage(SIDEBAR_AUTO_HIDE_STORAGE_KEY, next ? "1" : "0");
    setIsSidebarVisible(!next);
  }, []);

  const handleToggleSidebarAutoHide = useCallback(() => {
    handleSetSidebarAutoHide(!isSidebarAutoHideRef.current);
  }, [handleSetSidebarAutoHide]);

  useEffect(() => {
    const onRequest = (event: Event) => {
      const next = (event as CustomEvent<boolean>).detail === true;
      if (next !== isSidebarAutoHideRef.current) handleSetSidebarAutoHide(next);
    };
    window.addEventListener(SIDEBAR_AUTO_HIDE_REQUEST_EVENT, onRequest);
    return () => window.removeEventListener(SIDEBAR_AUTO_HIDE_REQUEST_EVENT, onRequest);
  }, [handleSetSidebarAutoHide]);

  const handleToggleSidePaneCollapse = useCallback(() => {
    const nextCollapsed = !latestSidePaneMemoryRef.current.isSidePaneCollapsed;
    setIsSidePaneCollapsed(nextCollapsed);
    saveTaskSidePaneCollapsedPreference(
      activeSidePaneMemoryKeyRef.current,
      sidePaneOwnerIdRef.current,
      nextCollapsed,
    );
    // Committed in the same interaction as the show/hide, to avoid first showing a special empty state and then having an effect add the tab afterwards.
    if (!nextCollapsed)
      commitSidePaneState((current) => ensureSidePaneTab(current, currentSidePaneScope()));
    logger.info(
      `[App] ${nextCollapsed ? "Collapse" : "Expand"} right panel workspace=${workspaceAbsPath} tabs=${latestSidePaneMemoryRef.current.sidePaneState?.tabs.length ?? 0}`,
    );
  }, [commitSidePaneState, currentSidePaneScope, setIsSidePaneCollapsed, workspaceAbsPath]);

  const handleCloseCodeViewer = useCallback(() => {
    logger.info(`[App] Close the right panel mode=code-viewer workspace=${workspaceAbsPath}`);
    commitSidePaneState((current) => {
      const next = closeCodeViewerSidePane(current);
      return next;
    });
  }, [commitSidePaneState, currentSidePaneScope, setIsSidePaneCollapsed, workspaceAbsPath]);

  const handleCloseGit = useCallback(() => {
    logger.info(`[App] Close the right panel mode=git workspace=${workspaceAbsPath}`);
    commitSidePaneState((current) => {
      const next = closeGitSidePane(current);
      return next;
    });
  }, [commitSidePaneState, currentSidePaneScope, setIsSidePaneCollapsed, workspaceAbsPath]);

  const handleActivateSidePaneTab = useCallback(
    (tabId: string) => {
      const tab = latestSidePaneMemoryRef.current.sidePaneState?.tabs.find(
        (candidate) => candidate.id === tabId,
      );
      if (
        (tab?.type === "browser" || tab?.type === "browser-use") &&
        tab.residency === "suspended"
      ) {
        const logicalTabId = tab.type === "browser-use" ? tab.tabId : tab.id;
        // The attach side of a human tab freezes the owner with a `tab.remoteSessionId ?? workspaceRemoteSessionId` fallback,
        // and this must use the same source, otherwise an existing tab that did not freeze this field at creation would have a scope mismatch and could never be restored when opened.
        // The attach side of browser-use has no such fallback, and adding it there would cause a reverse mismatch, so it is distinguished by type.
        const scopedRemoteSessionId =
          tab.type === "browser-use"
            ? tab.remoteSessionId
            : (tab.remoteSessionId ?? workspaceRemoteSessionId);
        void platform
          ?.browserViewEnsureResident?.({
            tabId: logicalTabId,
            workspaceKey: tab.workspaceKey ?? activeWorkspaceKeyRef.current,
            ...(scopedRemoteSessionId ? { remoteSessionId: scopedRemoteSessionId } : {}),
            sessionId: tab.type === "browser-use" ? tab.sessionId : (tab.ownerTaskId ?? "unscoped"),
          })
          .catch((error) => {
            logger.warn("[App] Failed to activate the suspended Browser tab", {
              error: error instanceof Error ? error.message : String(error),
              tabId: logicalTabId,
            });
          });
      }
      commitSidePaneState((current) => {
        const target = current?.tabs.find((candidate) => candidate.id === tabId);
        if (target?.type === "subagent-session" || target?.type === "subagent-directory") {
          lastActiveSubagentTabByRootRef.current.set(target.rootSessionId, target.id);
        }
        return setActiveSidePaneTab(current, tabId);
      });
    },
    [commitSidePaneState, platform, workspaceRemoteSessionId],
  );

  const handleReorderSidePaneTab = useCallback(
    (activeTabId: string, overTabId: string) => {
      commitSidePaneState((current) => reorderSidePaneTab(current, activeTabId, overTabId));
    },
    [commitSidePaneState],
  );

  const rememberClosedSidePaneTabs = useCallback((tabs: WorkspaceSidePaneTab[]) => {
    const restorableTabs = tabs.filter(
      (tab) =>
        tab.type !== "selection-side-chat" && tab.type !== "browser-use" && tab.type !== "new-tab",
    );
    if (restorableTabs.length === 0) {
      return;
    }

    const closedAt = Date.now();
    setAllRecentClosedSidePaneTabs((current) => {
      const closingIds = new Set(restorableTabs.map((tab) => tab.id));
      return [
        ...restorableTabs.map((tab) => ({ tab, closedAt })),
        ...current.filter((item) => !closingIds.has(item.tab.id)),
      ].slice(0, RECENT_CLOSED_SIDE_PANE_TAB_LIMIT);
    });
  }, []);

  const closeBrowserTabsWithAuthority = useCallback(
    async (tabs: readonly WorkspaceSidePaneTab[]): Promise<boolean> => {
      const browserTabs = tabs.filter(
        (tab) => tab.type === "browser" || tab.type === "browser-use",
      );
      if (browserTabs.length === 0) return true;
      if (!platform?.browserViewCloseTab) {
        // Desktop must have main delete the logical tab/recovery snapshot first; when the bridge is missing, only the UI shell must not be deleted,
        // otherwise a closed tab would come back after restart. The Web side has no guest authority and keeps the original local close semantics.
        if (isDesktop) {
          logger.warn("[App] No main authority when closing the Browser tab");
          return false;
        }
        return true;
      }
      try {
        await Promise.all(
          browserTabs.map((tab) => {
            // Same source as the attach side: a human tab falls back to workspaceRemoteSessionId, and browser-use does not.
            // A different source would cause a scope mismatch → main refuses authorization → the UI shell is never removed → the tab cannot be closed.
            const scopedRemoteSessionId =
              tab.type === "browser-use"
                ? tab.remoteSessionId
                : (tab.remoteSessionId ?? workspaceRemoteSessionId);
            return platform.browserViewCloseTab!({
              tabId: tab.type === "browser-use" ? tab.tabId : tab.id,
              workspaceKey: tab.workspaceKey ?? activeWorkspaceKeyRef.current,
              ...(scopedRemoteSessionId ? { remoteSessionId: scopedRemoteSessionId } : {}),
              sessionId:
                tab.type === "browser-use" ? tab.sessionId : (tab.ownerTaskId ?? "unscoped"),
            });
          }),
        );
        return true;
      } catch (error) {
        logger.warn("[App] Failed to close the Browser tab through main authority", {
          error: error instanceof Error ? error.message : String(error),
          tabIds: browserTabs.map((tab) => (tab.type === "browser-use" ? tab.tabId : tab.id)),
        });
        return false;
      }
    },
    [isDesktop, platform, workspaceRemoteSessionId],
  );

  const closeSelectedSidePaneTabs = useCallback(
    async (closingTabs: WorkspaceSidePaneTab[], preferredTabId?: string) => {
      if (closingTabs.length === 0) return;
      const scope = currentSidePaneScope();
      if (!(await closeBrowserTabsWithAuthority(closingTabs))) return;
      for (const tab of closingTabs) {
        if (tab.type === "selection-side-chat") closeSelectionSideChatRuntime(tab);
        if (tab.type === "terminal") sidePaneTerminalSessionRegistry.release(tab.id);
      }
      rememberClosedSidePaneTabs(closingTabs);
      const closingIds = closingTabs.map((tab) => tab.id);
      // Bug cause: while main confirms the close, the user may switch conversation/workspace or create a new tab. Ownership and the close target are frozen
      // at click time and written back to the original registry on completion; the current visible scope and the active tab are resolved by the scope at completion.
      // After the original instance unmounts, the ref no longer represents the current tab; the close still completes, but only the originally selected tab is deleted from the latest memory.
      if (!mountedRef.current || scope.workspaceKey !== activeWorkspaceKeyRef.current) {
        const stored = readTaskSidePaneMemoryState(scope.workspaceKey);
        const next = closeSidePaneTabs(stored.sidePaneState, closingIds, scope, preferredTabId);
        saveTaskSidePaneMemoryState(scope.workspaceKey, {
          sidePaneState: next,
          isSidePaneCollapsed: stored.isSidePaneCollapsed,
        });
      } else {
        const liveScope = currentSidePaneScope();
        commitSidePaneState((current) =>
          closeSidePaneTabs(
            current,
            closingIds,
            liveScope,
            liveScope.ownerTaskId === scope.ownerTaskId
              ? (preferredTabId ??
                  (liveScope.ownerTaskId
                    ? lastActiveSubagentTabByRootRef.current.get(liveScope.ownerTaskId)
                    : null))
              : undefined,
          ),
        );
      }
      logger.info("[App] Close the right panel tab", { tabIds: closingIds, ...scope });
    },
    [
      closeBrowserTabsWithAuthority,
      closeSelectionSideChatRuntime,
      commitSidePaneState,
      currentSidePaneScope,
      rememberClosedSidePaneTabs,
    ],
  );

  const visibleSidePaneTabs = useCallback(
    () =>
      getVisibleSidePaneTabs(
        latestSidePaneMemoryRef.current.sidePaneState?.tabs ?? [],
        currentSidePaneScope(),
      ),
    [currentSidePaneScope],
  );

  const handleCloseSidePaneTab = useCallback(
    (tabId: string) => {
      void closeSelectedSidePaneTabs(visibleSidePaneTabs().filter((tab) => tab.id === tabId));
    },
    [closeSelectedSidePaneTabs, visibleSidePaneTabs],
  );

  const handleCloseOtherSidePaneTabs = useCallback(
    (tabId: string) => {
      const tabs = visibleSidePaneTabs();
      if (!tabs.some((tab) => tab.id === tabId)) return;
      void closeSelectedSidePaneTabs(
        tabs.filter((tab) => tab.id !== tabId),
        tabId,
      );
    },
    [closeSelectedSidePaneTabs, visibleSidePaneTabs],
  );

  const handleCloseAllSidePaneTabs = useCallback(() => {
    void closeSelectedSidePaneTabs(visibleSidePaneTabs());
  }, [closeSelectedSidePaneTabs, visibleSidePaneTabs]);

  const handleReopenClosedSidePaneTab = useCallback(
    (tabId: string) => {
      const item = allRecentClosedSidePaneTabs.find((entry) => entry.tab.id === tabId);
      if (
        !item ||
        !isSidePaneTabVisibleInScope(item.tab, currentSidePaneScope()) ||
        (isOfficeMode && (item.tab.type === "terminal" || item.tab.type === "git"))
      )
        return;

      // Interaction note: when a tab in the recently closed list is clicked to reopen, the right panel must be expanded at the same time.
      // Otherwise the tab state is restored but the user still sees the collapsed state, and would wrongly think the click had no effect.
      revealSidePaneForCurrentOwner();
      commitSidePaneState((sidePaneCurrent) => {
        let restoredTab = item.tab;
        if (item.tab.type === "browser") {
          const {
            residency: _residency,
            residencyGeneration: _residencyGeneration,
            ...browserTab
          } = item.tab;
          restoredTab = { ...browserTab, id: `browser:${createUuid()}` };
        }
        const next = restoreSidePaneTab(sidePaneCurrent, restoredTab);
        if (restoredTab.type === "subagent-session" || restoredTab.type === "subagent-directory") {
          lastActiveSubagentTabByRootRef.current.set(restoredTab.rootSessionId, restoredTab.id);
        }
        return next;
      });
      setAllRecentClosedSidePaneTabs((current) =>
        current.filter((entry) => entry.tab.id !== tabId),
      );
      logger.info(`[App] Reopen the recently closed right panel tab=${tabId} workspace=${workspaceAbsPath}`);
    },
    [
      isOfficeMode,
      allRecentClosedSidePaneTabs,
      currentSidePaneScope,
      commitSidePaneState,
      revealSidePaneForCurrentOwner,
      workspaceAbsPath,
    ],
  );

  const handleBrowserNavigationRequestHandled = useCallback((requestId: string) => {
    setBrowserNavigationRequest((current) => (current?.id === requestId ? null : current));
  }, []);

  const handleBrowserPageMetadataChange = useCallback(
    (tabId: string, metadata: BrowserSidePaneMetadata) => {
      // Interaction note: Browser's title/favicon come from webview events and must be written back by tab id.
      // If only one global copy of the metadata were stored when several Browser tabs coexist, a later-loaded page would overwrite other tabs' titles.
      commitSidePaneState((current) => updateBrowserSidePaneTab(current, tabId, metadata));
    },
    [commitSidePaneState],
  );

  const recentClosedSidePaneTabs = useMemo(
    () =>
      allRecentClosedSidePaneTabs.filter(
        (item) =>
          isSidePaneTabVisibleInScope(item.tab, {
            workspaceKey: activeWorkspaceKey,
            ownerTaskId: sidePaneOwnerId,
          }) &&
          (!isOfficeMode || (item.tab.type !== "terminal" && item.tab.type !== "git")),
      ),
    [activeWorkspaceKey, sidePaneOwnerId, allRecentClosedSidePaneTabs, isOfficeMode],
  );

  return {
    // Office mode only hides the new-entry point; filtering the panel state would make already opened terminals and reviews disappear on switching.
    isTerminalOpen,
    markSidePaneDraftPromotion,
    setIsTerminalOpen,
    sidePaneState,
    recentClosedSidePaneTabs,
    isSidePaneCollapsed,
    setIsSidePaneCollapsed,
    isSidebarVisible,
    isSidebarAutoHide,
    handleSetSidebarAutoHide,
    handleToggleSidebarAutoHide,
    browserNavigationRequest,
    setBrowserNavigationRequest,
    handleOpenFileManager,
    handleNavigateFileManager,
    handleCodeViewerFocusRequestApplied,
    // Callbacks
    handleOpenCodeViewer,
    handleOpenCodeViewers,
    handleOpenBrowserUrl,
    handleToggleBrowser,
    handleOpenBrowserTab,
    handleOpenBrowserPermissionSettings,
    handleToggleGit,
    handleOpenGit,
    handleOpenTreemapping,
    handleOpenWhiteboard,
    handleOpenDeveloperTools,
    handleOpenExtensionView,
    handleOpenExtensionLogs,
    handleOpenPluginMarket,
    handleOpenNewSidePaneTab,
    handleOpenTerminalTab,
    handleOpenModelTrajectory,
    handleOpenSubagentSession,
    handleOpenBackgroundBash,
    handleOpenSubagentDirectory,
    handleSyncSubagentSessionTabs,
    handleOpenSelectionSideChat,
    handleOpenPlanDetail,
    handleOpenPluginUi,
    handleOpenWorkflowRun,
    handleOpenWorkflowRunDirectory,
    handleOpenWorkflowActorSession,
    handleOpenWorkflowWorkspace,
    handleOpenWorkflowArtifact,
    handleToggleTerminal,
    handleToggleSidebar,
    handleToggleSidePaneCollapse,
    handleCloseCodeViewer,
    handleCloseGit,
    handleActivateSidePaneTab,
    handleReorderSidePaneTab,
    handleCloseSidePaneTab,
    handleCloseOtherSidePaneTabs,
    handleCloseAllSidePaneTabs,
    handleReopenClosedSidePaneTab,
    handleBrowserNavigationRequestHandled,
    handleBrowserPageMetadataChange,
  };
}
