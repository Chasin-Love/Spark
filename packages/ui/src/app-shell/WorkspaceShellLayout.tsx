import { isTopBarAutoHideEnabled } from "@/topBarAutoHide.js";
import { emitNativeEdgeCursor, onNativeEdgeCursor, setNativeEdgeCursorAvailable } from "@/nativeEdgeCursor.js";
import type { DraftPluginUiOpenRequest } from "@/plugin-ui/contract.js";
import { usePaneLayoutStore } from "@/v4/paneLayoutStore.js";
import { useWorkbenchGroupStore } from "@/v4/workbenchGroupStore.js";
/* eslint-disable max-lines -- the workspace shell currently orchestrates the layout interplay of sidebar, chat, terminal and browser pane in one place; keep it in one file for now rather than scattering key layout state to satisfy a line cap.*/
import { GlanceHost } from "@/GlanceHost.js";
import { useSparkFrameColor } from "@/hooks/useSparkFrameColor.js";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
  CSSProperties,
  ReactNode,
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
} from "react";
import type { PanelImperativeHandle } from "react-resizable-panels";
import { GripHorizontal, LoaderCircle } from "lucide-react";
import { TID_APP_HEADER } from "@spark/shared/test-ids";
// Keep-alive: when a workspace tab truly closes, reclaim the side pane terminal's resident PTY/xterm by workspaceKey.
// Symmetric to Terminal.tsx's openWorkspaceKeys reclamation below.
import { sidePaneTerminalSessionRegistry } from "@/terminal/sidePaneTerminalSessionRegistry.js";
import { V4ChatPane } from "@/v4/V4ChatPane.js";
import { V4WorkspaceChatArea } from "@/v4/V4WorkspaceChatArea.js";
import { V4SplitPaneEntryProvider } from "@/v4/splitPaneEntryContext.js";
import {
  readFloatingAnchorPreference,
  SidePaneFullViewConversationHost,
  writeFloatingAnchorPreference,
  type FloatingAnchor,
  type SidePaneFullViewFloating,
  type SidePaneFullViewHostMode,
} from "@/side-pane-full-view/index.js";
import {
  SavedWorkflowHubProvider,
  type SavedWorkflowHubTarget,
} from "@/v4/savedWorkflowHubContext.js";
import {
  WorkflowRunOpenProvider,
  type WorkflowRunOpenTarget,
} from "@/v4/workflowRunOpenContext.js";
import { useConversationDropTarget } from "@/v4/composer/conversationDropTarget.js";
import type { WorkbenchSessionBinding } from "@/v4/workbenchGroupStore.js";
import {
  selectWorkbenchSession,
  openSessionBeside,
  type WorkbenchSessionTarget,
} from "@/v4/workbenchSessionPlacement.js";
import {
  usePaneSessionPersistence,
  useRemotePaneSessionLookup,
} from "@/v4/usePaneSessionPersistence.js";
import { requestV4ComposerDraftWorkspaceTransfer } from "@/v4/composer/composerDraftWorkspaceTransfer.js";
import { ProjectComposerMenu, ProjectDirectoryProvider } from "@/project-sidebar/index.js";
import { DesktopTopOverlay } from "@/DesktopTopOverlay.js";
import { DesktopWindowFrame } from "@/DesktopWindowFrame.js";
import { WorkspacePluginPreview } from "@/workspace-plugin-preview/index.js";
import { useIsOfficeMode } from "@/hooks/useInterfaceMode.js";
import { GitBranchSwitcher } from "@/GitBranchSwitcher.js";
import {
  ManagedWorktreeCreationView,
  WorktreeBranchPicker,
  WorktreeToggle,
  useManagedWorktreeCreations,
  useManagedWorktreeSettlements,
  useWorktreeSupport,
} from "@/managed-worktrees/index.js";
import type { ManagedWorktreeCreationSettlement } from "@spark/shared";
import { ScopedErrorBoundary } from "@/ErrorBoundary.js";

import { AUTOMATIONS_TOAST_ANCHOR_ID, AutomationsSection } from "@/settings/AutomationsSection.js";
import type {
  SavedWorkflowLaunchTarget,
  SavedWorkflowsOpenArtifactParams,
  SavedWorkflowsOpenRunParams,
} from "@/settings/saved-workflows/SavedWorkflowsSection.js";
import { AutomationsMainBreadcrumbFrame } from "@/settings/AutomationsMainBreadcrumbFrame.js";
import { PluginStorePage } from "@/settings/PluginStorePage.js";
import { TaskFindDialog } from "@/quickpick/TaskFindDialog.js";
import { WebRemoteControlMobileShell } from "@/WebRemoteControlMobileShell.js";
import { resolveTopOverlayLeadingPaddingClass, WorkspaceHeader } from "@/WorkspaceHeader.js";
import { SidebarWorkspaceContext } from "@/SidebarWorkspaceContext.js";
import { WorkspaceSidebar, type SidebarFileTreeOpenRequest } from "@/WorkspaceSidebar.js";
import { AnimatedSidePanePanel } from "@/app-shell/AnimatedSidePanePanel.js";
import {
  findScreenshotSurfaceTabForRender,
  useBrowserScreenshotSurfaceRequest,
} from "@/browser-use/useBrowserScreenshotSurfaceRequest.js";
import { AnimatedTerminalPanel } from "@/app-shell/AnimatedTerminalPanel.js";
import { SIDE_PANE_DEFAULT_EXPANDED_SIZE } from "@/app-shell/sidePaneLayout.js";
import { useAnimatedResizablePanel } from "@/app-shell/useAnimatedResizablePanel.js";
import { ensureTaskNavigationWorkspace } from "@/app-shell/taskNavigationWorkspace.js";

import {
  resolveWorkspaceShellPanelRadiusPx,
  resolveWorkspaceShellResizeHandleInsetPx,
  resolveWorkspaceShellWindowChromeClass,
} from "@/app-shell/workspaceShellWindowChrome.js";
import {
  getDefaultWebRemoteNavigationHeightPx,
  resolveWebRemoteNavigationDragState,
  resolveWebRemoteNavigationToggleState,
  shouldRenderWebRemoteNavigationPanel,
} from "@/app-shell/webRemoteNavigationLayout.js";
import type { WebRemoteNavigationState } from "@/app-shell/webRemoteNavigationLayout.js";
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import { ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable.js";
import { toast } from "@/components/ui/toast.js";
import {
  getGitDirtyFileCount,
  resolveGitBranchTriggerLabel,
} from "@/git-branch-switcher/display.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { useBaseWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import { getPathLeaf, toFileUrl } from "@/lib/path.js";
import { shouldKeepSidebarOpen } from "@/lib/sidebarAutoHideKeepOpen.js";
import { installSparkHitDiagnostic } from "@/lib/sparkHitDiagnostic.js";
import { SPARK_DELIVERY_ID } from "@/lib/sparkBuildLabel.js";
import { buildFileLinkLineFocus } from "@/lib/codeViewer.js";
import {
  confirmOpenGeneratedHtml,
  shouldOpenAssistantHtmlInBrowser,
} from "@/lib/assistantPreviewCards.js";
import { setWorkspaceSidebarResizeActive } from "@/lib/workspaceSidebarResizeState.js";
import { buildTaskWorkspaceKey } from "@/lib/taskQueryCache.js";
import {
  addWorkspacePathOpenRequestListener,
  selectWorkspacePathFileService,
  shouldFallbackWorkspacePathToCodeViewer,
  type WorkspacePathOpenRequest,
} from "@/lib/workspacePathNavigation.js";
import {
  buildSelectionSideChatKey,
  requestSelectionSideChatOpen,
} from "@/lib/selectionSideChatRuntime.js";
import { getActiveSelectionSideChatTab } from "@/lib/workspaceSidePane.js";
import { logger } from "@/logger.js";
import {
  areWorkspaceFilePathsEqual,
  isWorkspaceFilePathInside,
} from "@/workspace-file-tree/model.js";
import type { WorkspaceShellLayoutProps } from "@/app-shell/types.js";
import { isWorkspaceTab } from "@/store/tabStore.js";
import { isSameWorkspaceTab } from "@/store/tabWorkspaceIdentity.js";
import { useTabStore, useTabStoreApi } from "@/store/TabStoreProvider.js";
import { useSparkSessionStore } from "@/store/sparkSessionStore.js";
import type {
  ComposerMentionPrefill,
  SparkSessionStoreState,
} from "@/store/sparkSessionStoreTypes.js";

const WEB_REMOTE_CONTROL_MOBILE_QUERY = "(max-width: 767px)";
const WEB_REMOTE_CONTROL_COLLAPSE_ONCE_SESSION_KEY =
  "spark:web-remote-control:collapse-navigation-once";
const WEB_REMOTE_CONTROL_VIEWPORT_HEIGHT_FALLBACK_PX = 800;
const WEB_REMOTE_CONTROL_DRAG_CLICK_THRESHOLD_PX = 4;
const WORKSPACE_SIDEBAR_DEFAULT_WIDTH_PX = 264;
const WORKSPACE_SIDEBAR_MIN_WIDTH_PX = 264;
const WORKSPACE_SIDEBAR_MAX_WIDTH_RATIO = 0.5;
const WORKSPACE_SIDEBAR_WIDTH_STORAGE_KEY = "spark:workspace-shell:sidebar-width-px";
const LEGACY_WORKSPACE_SHELL_LAYOUT_STORAGE_KEY =
  "react-resizable-panels:workspace-shell-layout:sidebar:content";
const WORKSPACE_SIDEBAR_RESIZE_KEYBOARD_STEP_PX = 16;
const WORKSPACE_SIDEBAR_PANEL_WIDTH_CSS_VAR = "--workspace-sidebar-panel-width";
const WORKSPACE_SIDEBAR_WIDTH_CSS_VAR = "--workspace-sidebar-width";
const CONVERSATION_AUTO_COLLAPSE_SIDE_PANE_WIDTH_PX = 480;
// Fix reason: WorkspaceShellLayout is a memo component, and default []/{} would create new references on every default call;
// remote-control/local entries reuse constants when these sets are defaulted, avoiding shallow-compare false positives on props changes.
const EMPTY_REMOTE_WORKSPACE_RECOVERY_BY_WORKSPACE_KEY: NonNullable<
  WorkspaceShellLayoutProps["remoteWorkspaceRecoveryByWorkspaceKey"]
> = {};
/** Auto-hide sidebar: touch the left edge this long to reveal; wait this long after leaving to hide. */
// Zen: hover-hack-delay 0 (reveal at once).
const SIDEBAR_AUTO_HIDE_REVEAL_DELAY_MS = 90; // v35: short hover intent, so a mouse passing the edge does not open it
// v11: 100 ms (was 300); Chasin wants the collapse to start within ~150 ms of the pointer leaving.
// Zen: zen.view.compact.sidebar-keep-hover.duration = 150 ms.
const SIDEBAR_AUTO_HIDE_LEAVE_DELAY_MS = 150;
const CONVERSATION_AUTO_COLLAPSE_SIDEBAR_WIDTH_PX = 360;
const CONVERSATION_AUTO_COLLAPSE_RESIZE_IDLE_MS = 300;
// Performance fix: ResizablePanelGroup receiving a deeply-equal new panelIds array
// would recompute layout context following chat streaming renders; a fixed array semantically never changes with messages.
const WORKSPACE_BODY_PANEL_IDS = ["conversation-column", "browser"];
const WORKSPACE_CONVERSATION_PANEL_IDS = ["conversation", "terminal"];

type WebRemoteNavigationDragSession = {
  pointerId: number;
  startHeightPx: number;
  startY: number;
  didDrag: boolean;
};

type WorkspaceSidebarResizeSession = {
  containerWidthPx: number;
  pointerId: number;
  startWidthPx: number;
  startX: number;
};

// Bug cause: the header JSX's inline callbacks shared the Shell render environment, so an old header would string together file-link callbacks from past rounds.
// Create actions in their own scope, keeping only the original store action and workspace identity, without changing worktree selection semantics.
function createDraftWorktreeCallbacks(
  setDraftWorktree: SparkSessionStoreState["setDraftWorktree"],
  workspacePath: string,
  workspaceIdentity: string | undefined,
) {
  return {
    onSelect: (ref: string | null) => setDraftWorktree(workspacePath, { ref }, workspaceIdentity),
    onCheckedChange: (checked: boolean) =>
      setDraftWorktree(workspacePath, checked ? { ref: null } : null, workspaceIdentity),
  };
}

function clampWorkspaceSidebarWidth(widthPx: number, containerWidthPx?: number) {
  const maxWidthPx =
    containerWidthPx && containerWidthPx > 0
      ? Math.max(
          WORKSPACE_SIDEBAR_MIN_WIDTH_PX,
          containerWidthPx * WORKSPACE_SIDEBAR_MAX_WIDTH_RATIO,
        )
      : Number.POSITIVE_INFINITY;

  return Math.round(Math.max(WORKSPACE_SIDEBAR_MIN_WIDTH_PX, Math.min(widthPx, maxWidthPx)));
}

function readStoredWorkspaceSidebarWidthPx(): number | null {
  if (typeof window === "undefined") {
    return null;
  }

  try {
    const raw = window.localStorage.getItem(WORKSPACE_SIDEBAR_WIDTH_STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? clampWorkspaceSidebarWidth(parsed) : null;
  } catch {
    return null;
  }
}

function readLegacyWorkspaceSidebarWidthRatio(): number | null {
  if (typeof window === "undefined") {
    return null;
  }

  try {
    const raw = window.localStorage.getItem(LEGACY_WORKSPACE_SHELL_LAYOUT_STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as { sidebar?: unknown };
    const ratio = Number(parsed.sidebar);
    return Number.isFinite(ratio) && ratio > 0 ? ratio / 100 : null;
  } catch {
    return null;
  }
}

function persistWorkspaceSidebarWidthPx(widthPx: number) {
  if (typeof window === "undefined") {
    return;
  }

  try {
    window.localStorage.setItem(WORKSPACE_SIDEBAR_WIDTH_STORAGE_KEY, String(Math.round(widthPx)));
  } catch {
    // ignore
  }
}

function getWebRemoteControlViewportHeight() {
  if (typeof window === "undefined") {
    return WEB_REMOTE_CONTROL_VIEWPORT_HEIGHT_FALLBACK_PX;
  }

  return window.innerHeight || WEB_REMOTE_CONTROL_VIEWPORT_HEIGHT_FALLBACK_PX;
}

function getIsWebRemoteControlMobileViewport() {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia(WEB_REMOTE_CONTROL_MOBILE_QUERY).matches
  );
}

function consumeWebRemoteControlCollapseIntent(): boolean {
  if (typeof window === "undefined") {
    return false;
  }

  try {
    if (window.sessionStorage.getItem(WEB_REMOTE_CONTROL_COLLAPSE_ONCE_SESSION_KEY) === "1") {
      window.sessionStorage.removeItem(WEB_REMOTE_CONTROL_COLLAPSE_ONCE_SESSION_KEY);
      return true;
    }
  } catch {
    // ignore
  }

  return false;
}

function markWebRemoteControlCollapseIntent() {
  if (typeof window === "undefined") {
    return;
  }

  try {
    window.sessionStorage.setItem(WEB_REMOTE_CONTROL_COLLAPSE_ONCE_SESSION_KEY, "1");
  } catch {
    // ignore
  }
}

export const WorkspaceShellLayout = memo(function WorkspaceShellLayout(
  props: WorkspaceShellLayoutProps,
) {
  return (
    <ProjectDirectoryProvider isDesktop={props.isDesktop}>
      <WorkspaceShellLayoutContent {...props} />
    </ProjectDirectoryProvider>
  );
});

const WorkspaceShellLayoutContent = memo(function WorkspaceShellLayoutComponent({
  services,
  workspaceReadOnlyReason,
  workspaceMainView,
  pluginStoreOpenVersion,
  openAutomationId,
  openAutomationTab,
  openWorkflow,
  onOpenWorkflowConsumed,
  onOpenSavedWorkflowInHub,
  onWorkspaceMainViewChange,
  onOpenAutomationConsumed,
  handleOpenAutomations,
  handleOpenPluginStore,
  onConnectRemote,
  onSelectRemoteProject,
  onCancelRemoteProject,
  onReconnectRemoteWorkspace,
  onLogout,
  onLogin,
  user,
  reconnectingRemoteWorkspaceKeys,
  remoteWorkspaceRecoveryByWorkspaceKey = EMPTY_REMOTE_WORKSPACE_RECOVERY_BY_WORKSPACE_KEY,
  remoteWorkspaceErrorByWorkspaceKey,

  onCreateTask,
  onCreateConversationTask,
  onCreateConversationTaskOnSource,
  onResolveConversationWorkspace,
  onOpenWorkspace,
  onOpenFolderFromWorkspaceMenu,
  onOpenRemoteWorkspace,
  allowOpenWorkspace = true,
  webRemoteControlWorkspaceSwitcher,
  initialSidebarFileTreeOpen,
  initialWebRemoteControlMobileNavigationIntent,
  webRemoteControlTerminalTransportState,
  allowRemoteWorkspace = true,
  workspaceAbsPath,
  workspaceRemoteSessionId,
  workspaceIdentity,
  isWorkspaceVisible = true,
  isDesktop,
  isMacDesktop,
  isWindowsDesktop,
  workspaceShellSparkState,
  theme,
  isMacFullscreen,
  desktopWindowChromeState,
  macWindowControlsLeftPaddingPx,
  windowsWindowControlsRightPaddingPx = 136,
  updateReadyVersion,
  updateState,
  sidebarContainerRef,
  toggleSidebarShortcutLabel,
  newTaskShortcutLabel,
  goBackShortcutLabel,
  goForwardShortcutLabel,
  toggleSidePaneShortcutLabel,
  toggleSidePaneFullViewShortcutLabel,
  canGoBack,
  canGoForward,
  canTaskNavBack,
  canTaskNavForward,
  isTerminalOpen,
  isSidebarVisible,
  sidebarAutoHide,
  onToggleSidebarAutoHide,
  isSidePaneOpen,
  sidePaneFullView,
  isBrowserOpen,
  supportsEmbeddedBrowser,
  sidePaneState,
  recentClosedSidePaneTabs,
  projectName,
  workspaceTabs,
  activeTaskId,
  sidePaneOwnerId,
  handleSidePaneDraftPromotion,
  activeTraceId,
  activeSessionId,
  activeTaskProvider,
  resolvedActiveTaskMeta,
  activeTaskTitle,
  activeTaskChangeSummary,
  gitWorktreeReviewSourceId,
  gitWorktreeChangeSummary,
  activeGitSourceId,
  gitState,
  browserNavigationRequest,
  browserRestoreUrls,
  providerConfigFile,
  taskNativeSessionLogFile,
  taskSessionFile,
  conversationFindActiveIndex,
  conversationFindNavigationRequestId,
  conversationFindQuery,
  onConversationFindMatchStateChange,
  searchResultHighlightRequest,
  onSearchResultHighlightDone,
  fileChangeFindActiveIndex,
  fileChangeFindNavigationRequestId,
  fileChangeFindQuery,
  onFileChangeFindMatchCountChange,
  appLogoUrl,
  platform,
  reloadSessionDisabled,
  reloadSessionPending,
  handleReloadSession,
  handleSelectTask,
  handleTaskNavBack,
  handleTaskNavForward,
  handleStartDraftInWorkspace,
  handleOpenCommandCenter,
  handleRefreshGit,
  handleBrowserUrlChange,
  handleBrowserPageMetadataChange,
  handleToggleSidebar,
  handleToggleTerminal,
  handleToggleBrowser,
  handleOpenBrowserTab,
  handleOpenBrowserPermissionSettings,
  handleOpenWhiteboard,
  handleOpenDeveloperTools,
  handleOpenFileManager,
  handleNavigateFileManager,
  handleCodeViewerFocusRequestApplied,
  handleOpenPluginMarket,
  handleOpenTerminalTab,
  handleToggleGit,
  handleOpenGitReview,
  handleToggleSidePane,
  handleOpenBrowserUrl,
  handleOpenCodeViewer,
  handleAutoOpenAssistantPptx,
  handleOpenSubagentSession,
  handleOpenBackgroundBash,
  handleOpenSubagentDirectory,
  handleSyncSubagentSessionTabs,
  handleOpenSelectionSideChat,
  handleOpenPlanDetail,
  handleOpenWorkflowRun,
  handleOpenWorkflowRunDirectory,
  handleOpenWorkflowActorSession,
  handleOpenWorkflowWorkspace,
  handleOpenWorkflowArtifact,
  handleCloseCodeViewer,
  handleCloseGit,
  handleActivateSidePaneTab,
  handleOpenNewSidePaneTab,
  handleReorderSidePaneTab,
  handleCloseSidePaneTab,
  handleCloseOtherSidePaneTabs,
  handleCloseAllSidePaneTabs,
  handleReopenClosedSidePaneTab,
  handleBrowserNavigationRequestHandled,
  setIsTerminalOpen,
  setGitSelectedSourceId,
  taskFindDialogProps,
}: WorkspaceShellLayoutProps) {
  const { intl } = useSparkIntl();
  const isOfficeMode = useIsOfficeMode();
  const baseServices = useBaseWorkspaceServices();
  const tabStoreApi = useTabStoreApi();
  useLayoutEffect(
    () =>
      tabStoreApi.subscribe((next, previous) => {
        if (
          next.activeTabId === previous.activeTabId &&
          next.activeWorkspacePath === previous.activeWorkspacePath &&
          next.activeWorkspaceIdentity === previous.activeWorkspaceIdentity
        )
          return;
        // Switching workspaces does not trigger the original workspace's startDraft; cancel the request at navigation commit, avoiding a stray new draft after returning.
        if (!previous.activeWorkspacePath) return;
        const store = useSparkSessionStore.getState();
        const identity = previous.activeWorkspaceIdentity ?? undefined;
        const request = store.getWorkspaceState(
          previous.activeWorkspacePath,
          identity,
        ).pluginUiOpenRequest;
        if (request)
          store.clearPluginUiOpenRequest(previous.activeWorkspacePath, request.requestId, identity);
      }),
    [tabStoreApi],
  );
  const isLinuxDesktop = Boolean(isDesktop && !isMacDesktop && !isWindowsDesktop);
  const isWebRemoteControlShell = Boolean(webRemoteControlWorkspaceSwitcher);
  // Windows/Linux originally missed the outer whitespace, leaving the standalone panel pressed against the window edge; desktop uniformly uses 4px spacing.
  const hasDesktopPanelInset = isMacDesktop || isWindowsDesktop || isLinuxDesktop;
  const usesInlineWindowControls = Boolean(isWindowsDesktop || isLinuxDesktop);
  const workspaceShellRadiusOptions = {
    isMacDesktop,
    isWindowsDesktop,
    isLinuxDesktop,
    macOSMajorVersion: desktopWindowChromeState?.macOSMajorVersion,
  };
  const workspacePanelRadiusPx = resolveWorkspaceShellPanelRadiusPx(workspaceShellRadiusOptions);
  const workspaceResizeHandleInsetPx = resolveWorkspaceShellResizeHandleInsetPx(
    workspaceShellRadiusOptions,
  );
  const collapsedSidebarWidthPx = hasDesktopPanelInset ? (isWindowsDesktop ? 8 : 4) : 0;
  const [isWebRemoteControlNavigationCollapsed, setIsWebRemoteControlNavigationCollapsed] =
    useState(() => (isWebRemoteControlShell ? consumeWebRemoteControlCollapseIntent() : false));
  const [webRemoteControlNavigationHeightPx, setWebRemoteControlNavigationHeightPx] = useState(
    () => {
      const viewportHeight = getWebRemoteControlViewportHeight();
      return resolveWebRemoteNavigationDragState({
        heightPx: getDefaultWebRemoteNavigationHeightPx(viewportHeight),
        viewportHeight,
      }).heightPx;
    },
  );
  const [isWebRemoteControlTaskSwitching, setIsWebRemoteControlTaskSwitching] = useState(false);
  const [draftHeaderDropTargetController, registerDraftHeaderDropTarget] =
    useConversationDropTarget();
  const workspaceKey = workspaceIdentity?.trim() || workspaceAbsPath;
  useSparkFrameColor(workspaceKey); // v34: frame colour of the current project
  const fileTreeOpenRequestIdRef = useRef(0);
  const [fileTreeOpenRequest, setFileTreeOpenRequest] = useState<SidebarFileTreeOpenRequest | null>(
    () =>
      initialSidebarFileTreeOpen
        ? {
            id: 0,
            target: {
              workspacePath: workspaceAbsPath,
              workspaceName: getPathLeaf(workspaceAbsPath),
              workspaceIdentity,
              workspaceRemoteSessionId,
            },
          }
        : null,
  );
  const handleOpenSidebarFiles = useCallback(
    (target: SidebarFileTreeOpenRequest["target"]) => {
      // The file entry is consumed by the right-side tab; the request clears after consumption, avoiding re-opening when the sidebar remounts.
      setFileTreeOpenRequest(null);
      handleOpenFileManager(target);
    },
    [handleOpenFileManager],
  );
  const [isWebRemoteControlMobileViewport, setIsWebRemoteControlMobileViewport] = useState(
    getIsWebRemoteControlMobileViewport,
  );
  const [isWebRemoteControlNavigationDragging, setIsWebRemoteControlNavigationDragging] =
    useState(false);
  const webRemoteControlNavigationHeightRef = useRef(webRemoteControlNavigationHeightPx);
  const webRemoteControlNavigationCollapsedRef = useRef(isWebRemoteControlNavigationCollapsed);
  const webRemoteControlNavigationDragRef = useRef<WebRemoteNavigationDragSession | null>(null);
  const suppressWebRemoteControlNavigationClickRef = useRef(false);
  const screenshotSurfaceRequest = useBrowserScreenshotSurfaceRequest(sidePaneState?.tabs ?? []);
  const screenshotSurfaceTab = screenshotSurfaceRequest
    ? findScreenshotSurfaceTabForRender(sidePaneState?.tabs ?? [], screenshotSurfaceRequest)
    : undefined;
  const restorePaneSession = useTabStore((state) =>
    state.tabs.some(
      (tab) =>
        isWorkspaceTab(tab) &&
        tab.restorePaneSession &&
        (tab.workspaceIdentity?.trim() || tab.workspacePath) === workspaceKey,
    ),
  );
  const lookupPaneSession = useRemotePaneSessionLookup(
    workspaceAbsPath,
    workspaceIdentity,
    workspaceRemoteSessionId,
  );
  // The tab decides the launch position; the pane reuses the existing selection persistence; no remote queries before services are ready.
  usePaneSessionPersistence({
    workspaceKey,
    activeSessionId: activeTaskId,
    draftFocusVersion: workspaceShellSparkState.draftFocusVersion,
    enabled: !isWebRemoteControlShell,
    restoreOnStartup: Boolean(isDesktop && restorePaneSession),
    selectSession: (sessionId) => handleSelectTask(workspaceAbsPath, sessionId, workspaceIdentity),
    lookupSession: isDesktop ? lookupPaneSession : undefined,
    onSessionMissing: () => handleStartDraftInWorkspace(workspaceAbsPath, workspaceIdentity),
  });
  const workspaceShellRef = useRef<HTMLDivElement | null>(null);
  const liveChromeStateRef = useRef(desktopWindowChromeState);
  liveChromeStateRef.current = desktopWindowChromeState;
  // v24 diagnostic: one log line with the real frame geometry, so the report shows what the native window does (no behaviour change).
  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        const rect = (el: Element | null) => {
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
        };
        const content = document.getElementById("content");
        const cs = content ? getComputedStyle(content) : null;
        logger.lifecycle.info("[spark-frame] layout", {
          isDesktop: Boolean(isDesktop),
          isWindowsDesktop: Boolean(isWindowsDesktop),
          hasDesktopPanelInset,
          sidebarAutoHideActive,
          topBarAutoHideActive,
          inner: { w: window.innerWidth, h: window.innerHeight },
          screen: { w: window.screen.width, h: window.screen.height, ratio: window.devicePixelRatio },
          maximized: liveChromeStateRef.current?.isMaximized ?? null,
          overscan: liveChromeStateRef.current?.overscan ?? null,
          frameColor: getComputedStyle(document.documentElement).getPropertyValue("--spark-frame-color").trim(),
          contentPadding: cs ? `${cs.paddingTop} ${cs.paddingRight} ${cs.paddingBottom} ${cs.paddingLeft}` : null,
          content: rect(content),
          card: rect(document.querySelector("[data-workspace-conversation-frame]")),
          rootBg: getComputedStyle(document.querySelector("[data-desktop-window-frame]") ?? document.body).backgroundColor,
        });
      } catch {
        // diagnostic only
      }
    }, 4000);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    const shell = workspaceShellRef.current;
    if (!shell) return;
    const scope =
      "[data-project-sidebar-panel], [data-workspace-conversation-frame], [data-workspace-side-frame]";
    const timers = new Map<HTMLElement, number>();
    let hovered: HTMLElement | null = null;
    let dragging = false;
    const animations = new Map<HTMLElement, Animation>();
    const setVisible = (element: HTMLElement, visible: boolean) => {
      if (element.hasAttribute("data-scrollbar-active") === visible) return;
      const current = getComputedStyle(element).getPropertyValue("--forge-scrollbar-thumb");
      animations.get(element)?.cancel();
      element.toggleAttribute("data-scrollbar-active", visible);
      const target = visible
        ? getComputedStyle(element).getPropertyValue("--color-border")
        : "transparent";
      if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        const animation = element.animate(
          [{ "--forge-scrollbar-thumb": current }, { "--forge-scrollbar-thumb": target }],
          { duration: 200, easing: "ease" },
        );
        animations.set(element, animation);
        animation.onfinish = () => {
          animations.delete(element);
        };
      }
    };
    const hideLater = (element: HTMLElement) => {
      window.clearTimeout(timers.get(element));
      timers.set(
        element,
        window.setTimeout(() => {
          timers.delete(element);
          if (element === hovered || dragging) return;
          setVisible(element, false);
        }, 1000),
      );
    };
    const reveal = (element: HTMLElement) => {
      setVisible(element, true);
      hideLater(element);
    };
    const onScroll = (event: Event) => {
      const element = event.target;
      if (element instanceof HTMLElement && element.closest(scope)) {
        element.setAttribute("data-scrollbar-container", "");
        reveal(element);
      }
    };
    let thumbHovered: HTMLElement | null = null;
    const setThumbHovered = (element: HTMLElement | null) => {
      if (thumbHovered === element) return;
      thumbHovered?.removeAttribute("data-scrollbar-hover");
      thumbHovered = element;
      element?.setAttribute("data-scrollbar-hover", "");
    };
    let pointerFrame = 0;
    let pendingPointer: MouseEvent | null = null;
    const updatePointer = (event: MouseEvent) => {
      let element = event.target instanceof HTMLElement ? event.target : null;
      let next: HTMLElement | null = null;
      if (!element || !element.closest(scope)) {
        setThumbHovered(null);
        if (hovered) hideLater(hovered);
        hovered = null;
        return;
      }
      while (element && shell.contains(element)) {
        if (
          element.scrollHeight <= element.clientHeight &&
          element.scrollWidth <= element.clientWidth
        ) {
          element = element.parentElement;
          continue;
        }
        const rect = element.getBoundingClientRect();
        const vertical =
          element.scrollHeight > element.clientHeight &&
          element.offsetWidth > element.clientWidth &&
          event.clientX >= rect.right - 10 &&
          event.clientX <= rect.right;
        const horizontal =
          element.scrollWidth > element.clientWidth &&
          element.offsetHeight > element.clientHeight &&
          event.clientY >= rect.bottom - 10 &&
          event.clientY <= rect.bottom;
        if (vertical || horizontal) {
          next = element;
          break;
        }
        element = element.parentElement;
      }
      if (!next) {
        // Query mounted nodes instead of retaining removed session/panel DOM in a Set.
        for (const candidate of shell.querySelectorAll<HTMLElement>("[data-scrollbar-container]")) {
          const rect = candidate.getBoundingClientRect();
          if (
            event.clientX >= rect.right - 14 &&
            event.clientX <= rect.right &&
            event.clientY >= rect.top &&
            event.clientY <= rect.bottom &&
            candidate.scrollHeight > candidate.clientHeight
          ) {
            next = candidate;
            break;
          }
        }
      }
      const previous = hovered;
      hovered = next;
      if (previous && previous !== next) hideLater(previous);
      let hitThumb = false;
      if (next) {
        reveal(next);
        const rect = next.getBoundingClientRect();
        const vertical = event.clientX >= rect.right - 14 && next.scrollHeight > next.clientHeight;
        const track = vertical ? next.clientHeight : next.clientWidth;
        const extent = vertical ? next.scrollHeight : next.scrollWidth;
        const offset = vertical ? next.scrollTop : next.scrollLeft;
        const length = Math.min(track, Math.max(32, (track * track) / extent));
        const start = extent > track ? (offset / (extent - track)) * (track - length) : 0;
        const position = vertical
          ? event.clientY - rect.top - next.clientTop
          : event.clientX - rect.left - next.clientLeft;
        hitThumb = position >= start && position <= start + length;
      }
      setThumbHovered(hitThumb ? next : null);
    };
    const onPointerMove = (event: MouseEvent) => {
      pendingPointer = event;
      if (pointerFrame) return;
      pointerFrame = requestAnimationFrame(() => {
        pointerFrame = 0;
        if (pendingPointer) updatePointer(pendingPointer);
        pendingPointer = null;
      });
    };
    const onPointerDown = () => {
      dragging = thumbHovered !== null;
      if (dragging) thumbHovered?.setAttribute("data-scrollbar-dragging", "");
    };
    const onPointerUp = () => {
      dragging = false;
      shell
        .querySelectorAll("[data-scrollbar-dragging]")
        .forEach((element) => element.removeAttribute("data-scrollbar-dragging"));
      shell.querySelectorAll<HTMLElement>("[data-scrollbar-active]").forEach(hideLater);
    };
    const onPointerLeave = () => {
      cancelAnimationFrame(pointerFrame);
      pointerFrame = 0;
      pendingPointer = null;
      setThumbHovered(null);
      const previous = hovered;
      hovered = null;
      if (previous) hideLater(previous);
    };
    const onBlur = () => {
      setThumbHovered(null);
      hovered = null;
      onPointerUp();
    };
    // Capture real scrolling without switching overflow/width; each scroll container times independently, avoiding content jitter.
    shell.addEventListener("scroll", onScroll, true);
    shell.addEventListener("mousemove", onPointerMove, true);
    shell.addEventListener("mousedown", onPointerDown, true);
    shell.addEventListener("pointerleave", onPointerLeave);
    window.addEventListener("mouseup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
    window.addEventListener("blur", onBlur);
    return () => {
      shell.removeEventListener("scroll", onScroll, true);
      shell.removeEventListener("mousemove", onPointerMove, true);
      shell.removeEventListener("mousedown", onPointerDown, true);
      shell.removeEventListener("pointerleave", onPointerLeave);
      window.removeEventListener("mouseup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      window.removeEventListener("blur", onBlur);
      setThumbHovered(null);
      shell
        .querySelectorAll("[data-scrollbar-dragging]")
        .forEach((element) => element.removeAttribute("data-scrollbar-dragging"));
      cancelAnimationFrame(pointerFrame);
      timers.forEach(window.clearTimeout);
      timers.clear();
      shell
        .querySelectorAll("[data-scrollbar-container]")
        .forEach((element) => element.removeAttribute("data-scrollbar-container"));
      animations.forEach((animation) => animation.cancel());
      animations.clear();
      shell
        .querySelectorAll("[data-scrollbar-active]")
        .forEach((element) => element.removeAttribute("data-scrollbar-active"));
    };
  }, []);

  const workspaceSidebarPanelElementRef = useRef<HTMLDivElement | null>(null);
  const conversationPanelElementRef = useRef<HTMLDivElement | null>(null);
  const conversationAutoCollapseStateRef = useRef({
    handleToggleSidebar,
    handleToggleSidePane,
    isSidebarVisible,
    isSidePaneOpen,
    workspaceKey,
  });
  const conversationAutoCollapseResizeTimerRef = useRef<number | null>(null);
  const workspaceSidebarResizeSessionRef = useRef<WorkspaceSidebarResizeSession | null>(null);
  const [workspaceSidebarPanelWidthPx, setWorkspaceSidebarPanelWidthPx] = useState(
    () => readStoredWorkspaceSidebarWidthPx() ?? WORKSPACE_SIDEBAR_DEFAULT_WIDTH_PX,
  );
  const workspaceSidebarPanelWidthPxRef = useRef(workspaceSidebarPanelWidthPx);
  const openWorkspaceKeys = useMemo(
    () => workspaceTabs.map((tab) => tab.workspaceIdentity?.trim() || tab.workspacePath),
    [workspaceTabs],
  );
  // Keep-alive reclamation: when a workspace tab truly closes (removed from openWorkspaceKeys), reclaim that workspace's
  // resident side pane terminal session (kill the PTY + destroy the xterm), avoiding orphaned process leaks.
  // Switching workspaces does not remove the workspaceKey from this set, so kept-alive sessions are unaffected.
  // Symmetric to the openWorkspaceKeys reclamation logic at Terminal.tsx:145-177 below.
  useEffect(() => {
    const retained = new Set(openWorkspaceKeys);
    sidePaneTerminalSessionRegistry.releaseByPredicate(
      (entry) => Boolean(entry.workspaceKey) && !retained.has(entry.workspaceKey),
    );
  }, [openWorkspaceKeys]);
  // Full view (docs/ui/side-pane-full-view.md) is read-only derived: it does not change existing state like sidebar or panel widths, and naturally restores on exit.
  const fullViewController = isWebRemoteControlShell ? undefined : sidePaneFullView;
  const activeFullView =
    workspaceMainView === "chat" ? (fullViewController?.fullView ?? null) : null;
  const isFullView = activeFullView !== null;
  const fullViewMode: SidePaneFullViewHostMode = !activeFullView
    ? "normal"
    : activeFullView.surface === "conversation"
      ? "conversation"
      : "floating";
  const isFloatingFullView = fullViewMode === "floating";
  const isFullViewRef = useRef(isFullView);
  isFullViewRef.current = isFullView;
  const [fullViewSlotElement, setFullViewSlotElement] = useState<HTMLDivElement | null>(null);
  const [floatingAnchor, setFloatingAnchor] = useState<FloatingAnchor>(
    readFloatingAnchorPreference,
  );
  const handleFloatingAnchorChange = useCallback((anchor: FloatingAnchor) => {
    setFloatingAnchor(anchor);
    writeFloatingAnchorPreference(anchor);
  }, []);
  const handleFullViewFloatingChange = useCallback(
    (floating: SidePaneFullViewFloating) => fullViewController?.setFloating(floating),
    [fullViewController],
  );
  const handleOpenFullViewConversation = useCallback(
    () => fullViewController?.setSurface("conversation"),
    [fullViewController],
  );
  const fullViewConversationTitle =
    activeTaskTitle?.trim() || intl.formatMessage({ id: "taskList.untitled" });
  // Full view keeps the left task list and the top-left button group; sidebar visibility is decided only by the user's toggle.
  const isSidebarPanelVisible = isSidebarVisible;
  // Auto-hide (Zen compact-style) mode: the docked sidebar leaves the flex flow
  // and the same single-mounted panel becomes a floating overlay. Hovering the
  // left-edge strip reveals it; the normal toggle pins/unpins it (isSidebarVisible
  // doubles as the pin flag). Desktop shell only; web-remote keeps docked logic.
  const sidebarAutoHideActive = sidebarAutoHide === true && !isWebRemoteControlShell;
  const [sidebarHoverRevealed, setSidebarHoverRevealed] = useState(false);
  const sidebarAutoHideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // v35: Ctrl+Alt+S shows the floating sidebar and keeps it until pressed again (idea from Zen "Toggle Floating Sidebar").
  const sidebarKeyPinnedRef = useRef(false);
  // v143: tracks whether the last input was the keyboard (see sidebarAutoHideKeepOpen.ts).
  const sidebarLastInputKeyboardRef = useRef(false);
  useEffect(() => {
    const onKey = () => {
      sidebarLastInputKeyboardRef.current = true;
    };
    const onPointer = () => {
      sidebarLastInputKeyboardRef.current = false;
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onPointer, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onPointer, true);
    };
  }, []);
  const cancelSidebarAutoHideHide = useCallback(() => {
    if (sidebarAutoHideTimerRef.current !== null) {
      clearTimeout(sidebarAutoHideTimerRef.current);
      sidebarAutoHideTimerRef.current = null;
    }
  }, []);
  // Hover intent (Zen-like): the edge must be touched for a short moment, so a mouse that only
  // brushes the window edge does not pop the sidebar open.
  const sidebarRevealIntentTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelSidebarRevealIntent = useCallback(() => {
    if (sidebarRevealIntentTimerRef.current !== null) {
      clearTimeout(sidebarRevealIntentTimerRef.current);
      sidebarRevealIntentTimerRef.current = null;
    }
  }, []);
  const handleSidebarStripEnter = useCallback(() => {
    cancelSidebarAutoHideHide();
    cancelSidebarRevealIntent();
    sidebarRevealIntentTimerRef.current = setTimeout(() => {
      sidebarRevealIntentTimerRef.current = null;
      setSidebarHoverRevealed(true);
    }, SIDEBAR_AUTO_HIDE_REVEAL_DELAY_MS);
  }, [cancelSidebarAutoHideHide, cancelSidebarRevealIntent]);
  const scheduleSidebarAutoHideHide = useCallback(() => {
    cancelSidebarAutoHideHide();
    if (sidebarKeyPinnedRef.current) return;
    const attempt = () => {
      // Menus and popovers opened from the sidebar live in portals, so the pointer "leaves" the
      // sidebar while they are open. Keep it revealed until keyboard focus and menus are gone
      // (plain :focus-within would pin it open after any mouse click on a sidebar row).
      const panel = document.getElementById("sidebar");
      // Item 15: only a popper that is actually on screen keeps the sidebar open. A mounted but hidden or closing wrapper
      // used to pin it open and add 150 ms re-checks, which showed up as the sidebar lingering after the pointer left.
      const menuOpen = Array.from(
        document.querySelectorAll('[role="menu"][data-state="open"], [data-radix-popper-content-wrapper]'),
      ).some((node) => (node as HTMLElement).getClientRects().length > 0);
      if (
        shouldKeepSidebarOpen({
          menuVisible: menuOpen,
          focusVisibleInside: panel?.querySelector(":focus-visible") != null,
          lastInputWasKeyboard: sidebarLastInputKeyboardRef.current,
        })
      ) {
        sidebarAutoHideTimerRef.current = setTimeout(attempt, SIDEBAR_AUTO_HIDE_LEAVE_DELAY_MS);
        return;
      }
      sidebarAutoHideTimerRef.current = null;
      setSidebarHoverRevealed(false);
    };
    sidebarAutoHideTimerRef.current = setTimeout(attempt, SIDEBAR_AUTO_HIDE_LEAVE_DELAY_MS);
  }, [cancelSidebarAutoHideHide]);
  useEffect(() => {
    if (!sidebarAutoHideActive) {
      sidebarKeyPinnedRef.current = false;
      return undefined;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.ctrlKey || !event.altKey || event.shiftKey || event.metaKey) return;
      if (event.key.toLowerCase() !== "s" || event.getModifierState?.("AltGraph")) return;
      event.preventDefault();
      if (sidebarKeyPinnedRef.current) {
        sidebarKeyPinnedRef.current = false;
        cancelSidebarAutoHideHide();
        setSidebarHoverRevealed(false);
      } else {
        sidebarKeyPinnedRef.current = true;
        cancelSidebarAutoHideHide();
        setSidebarHoverRevealed(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [sidebarAutoHideActive, cancelSidebarAutoHideHide]);
  // Leaving an edge trigger (strip or toggle button): drop a pending reveal AND start the close
  // timer. Without the second part, a sidebar revealed from a trigger the pointer never moved
  // into (it left the trigger before reaching the panel) had no pointerleave to hide it and
  // stayed open forever. Entering the panel cancels this timer.
  const handleSidebarTriggerLeave = useCallback(() => {
    cancelSidebarRevealIntent();
    scheduleSidebarAutoHideHide();
  }, [cancelSidebarRevealIntent, scheduleSidebarAutoHideHide]);
  useEffect(
    () => () => {
      cancelSidebarAutoHideHide();
      cancelSidebarRevealIntent();
    },
    [cancelSidebarAutoHideHide, cancelSidebarRevealIntent],
  );
  // v11: pointer-position tracking for the floating sidebar. pointerleave alone missed fast exits
  // through the window edge (Chromium delivers no leave event there), which delayed or skipped the hide.
  // While the floating sidebar is revealed, every pointermove outside the panel starts the close timer
  // (once) and every move inside cancels it; leaving the window entirely also starts it.
  useEffect(() => {
    if (!sidebarAutoHideActive || isSidebarVisible || !sidebarHoverRevealed) return undefined;
    const onMove = (event: PointerEvent) => {
      const panel = document.getElementById("sidebar");
      if (!panel) return;
      const rect = panel.getBoundingClientRect();
      const inside =
        event.clientX >= rect.left - 8 &&
        event.clientX <= rect.right + 8 &&
        event.clientY >= rect.top - 8 &&
        event.clientY <= rect.bottom + 8;
      if (inside) {
        cancelSidebarAutoHideHide();
      } else if (sidebarAutoHideTimerRef.current === null) {
        scheduleSidebarAutoHideHide();
      }
    };
    const onLeaveWindow = () => {
      if (sidebarAutoHideTimerRef.current === null) scheduleSidebarAutoHideHide();
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    document.documentElement.addEventListener("mouseleave", onLeaveWindow);
    return () => {
      window.removeEventListener("pointermove", onMove);
      document.documentElement.removeEventListener("mouseleave", onLeaveWindow);
    };
  }, [
    sidebarAutoHideActive,
    isSidebarVisible,
    sidebarHoverRevealed,
    cancelSidebarAutoHideHide,
    scheduleSidebarAutoHideHide,
  ]);
  // Native cursor feed (Zen ZenMouseTracker idea): forward the main-process cursor position to the auto-hide logic,
  // because over a window-drag region (bezel strip, revealed bar) the page receives no pointer events.
  useEffect(() => {
    // v15: do not trust the API existing. A stale preload/main without the feed leaves every edge trigger dead,
    // so availability flips on only with the first real cursor event; until then the fallback hover strips stay.
    setNativeEdgeCursorAvailable(false);
    const off = platform.onWindowEdgeCursor?.((cursor) => {
      setNativeEdgeCursorAvailable(true);
      emitNativeEdgeCursor(cursor);
    });
    return () => {
      off?.();
      setNativeEdgeCursorAvailable(false);
    };
  }, [platform]);
  useEffect(() => {
    if (!sidebarAutoHideActive || isSidebarVisible) return undefined;
    return onNativeEdgeCursor((cursor) => {
      if (!sidebarHoverRevealed) {
        // Left edge touched (including the bezel): start the same short hover intent the edge strip uses.
        if (cursor.inside && cursor.x <= 8 && sidebarRevealIntentTimerRef.current === null) {
          handleSidebarStripEnter();
        } else if ((!cursor.inside || cursor.x > 8) && sidebarRevealIntentTimerRef.current !== null) {
          cancelSidebarRevealIntent();
        }
        return;
      }
      const panel = document.getElementById("sidebar");
      if (!panel) return;
      const rect = panel.getBoundingClientRect();
      const inside =
        cursor.inside &&
        cursor.x >= rect.left - 8 &&
        cursor.x <= rect.right + 8 &&
        cursor.y >= rect.top - 8 &&
        cursor.y <= rect.bottom + 8;
      if (inside) cancelSidebarAutoHideHide();
      else if (sidebarAutoHideTimerRef.current === null) scheduleSidebarAutoHideHide();
    });
  }, [
    sidebarAutoHideActive,
    isSidebarVisible,
    sidebarHoverRevealed,
    handleSidebarStripEnter,
    cancelSidebarRevealIntent,
    cancelSidebarAutoHideHide,
    scheduleSidebarAutoHideHide,
  ]);
  const isSidebarFloatingRevealed = sidebarAutoHideActive
    ? isSidebarVisible || sidebarHoverRevealed
    : isSidebarPanelVisible;
  // Merged top row: the top row hides until the top edge is touched, and the icon group (logo, back, forward,
  // new chat) lives at the top of the left sidebar. With the sidebar hidden by auto-hide, the group shows with the floating sidebar.
  // The bezel strip is a drag region again: the native cursor feed (nativeEdgeCursor.ts) triggers the reveal over it.
  // v16: the experimental separate top strip is retired (it forked the reveal into two surfaces that fought each other);
  // the auto-hide WorkspaceHeader is the single revealed plane, bezel-coloured, growing in layout from the top edge.
  const topSpacerNoDrag = false;
  useEffect(() => installSparkHitDiagnostic(SPARK_DELIVERY_ID), []);
  const topBarAutoHideActive =
    usesInlineWindowControls && !isWebRemoteControlShell && isTopBarAutoHideEnabled();
  // v76: on Windows the auto-hide bar is a region of the frame background ABOVE the content card (not inside it),
  // so the card's own rounded top corners sit against the frame colour and no corner junction ("cut") can appear.
  const windowsFrameTopBar = topBarAutoHideActive && isWindowsDesktop;
  const compactLeftGroup =
    usesInlineWindowControls && isTopBarAutoHideEnabled() && sidebarAutoHideActive && !isSidebarVisible;
  const {
    panelRef: terminalPanelRef,
    panelElementRef: terminalPanelElementRef,
    isVisible: isTerminalVisible,
  } = useAnimatedResizablePanel({
    // The floating window carries only the conversation itself; the terminal shows only in the normal view and the full view's conversation tab, with open state unchanged.
    open: isTerminalOpen && !isFloatingFullView,
    expandedSize: "30%",
    rememberExpandedSize: true,
  });
  const {
    panelRef: sidePanePanelRef,
    panelElementRef: sidePanePanelElementRef,
    isVisible: isSidePaneVisible,
  } = useAnimatedResizablePanel({
    // The screenshot surface is sized by the browser-use tab's own fixed carrier layer; the whole right-side
    // ResizablePanel must not be stretched open, or the automation page would flash a blank tab bar, and during panel transitions the guest surface
    // could still be judged non-composable by Chromium.
    open: workspaceMainView === "chat" && isSidePaneOpen,
    expandedSize: SIDE_PANE_DEFAULT_EXPANDED_SIZE,
    rememberExpandedSize: true,
    resizeOnInitialVisibleMount: false,
    animateWidth: true,
  });
  const mobileSidePanePanelRef = useRef<PanelImperativeHandle | null>(null);
  const mobileSidePanePanelElementRef = useRef<HTMLDivElement | null>(null);
  const workspaceSessionActionDisabled =
    Boolean(workspaceReadOnlyReason) || reloadSessionDisabled || reloadSessionPending;
  const simplifyHeaderForNarrowRemote = isWebRemoteControlShell && isWebRemoteControlMobileViewport;
  const showTopOverlayNewTaskButton = !isSidebarVisible;
  const workspaceSidebarResizeLabel = intl.formatMessage({
    id: "workspaceSidebar.resizeSidebar",
  });

  useEffect(() => {
    conversationAutoCollapseStateRef.current = {
      handleToggleSidebar,
      handleToggleSidePane,
      isSidebarVisible,
      isSidePaneOpen,
      workspaceKey,
    };
  }, [handleToggleSidebar, handleToggleSidePane, isSidebarVisible, isSidePaneOpen, workspaceKey]);

  useEffect(() => {
    if (workspaceMainView !== "chat") {
      return;
    }

    if (typeof window === "undefined") {
      return;
    }

    const readConversationWidthPx = () =>
      conversationPanelElementRef.current?.getBoundingClientRect().width ?? null;

    const collapseSidebarIfStillNarrow = () => {
      const widthPx = readConversationWidthPx();
      if (widthPx === null) {
        return;
      }

      const {
        handleToggleSidebar: collapseSidebar,
        isSidebarVisible: latestIsSidebarVisible,
        workspaceKey: latestWorkspaceKey,
      } = conversationAutoCollapseStateRef.current;

      if (latestIsSidebarVisible && widthPx < CONVERSATION_AUTO_COLLAPSE_SIDEBAR_WIDTH_PX) {
        logger.info("[WorkspaceShellLayout] The conversation is too narrow, collapsing the left sidebar automatically", {
          widthPx: Math.round(widthPx),
          thresholdPx: CONVERSATION_AUTO_COLLAPSE_SIDEBAR_WIDTH_PX,
          workspaceKey: latestWorkspaceKey,
        });
        collapseSidebar();
      }
    };

    const runAutoCollapseForWindowResize = () => {
      const widthPx = readConversationWidthPx();
      if (widthPx === null) {
        return;
      }

      const {
        handleToggleSidePane: collapseSidePane,
        isSidePaneOpen: latestIsSidePaneOpen,
        workspaceKey: latestWorkspaceKey,
      } = conversationAutoCollapseStateRef.current;
      // In full view the conversation is fixed-positioned by its host; the conversation column width does not represent the visible conversation area and must not drive panel or sidebar collapse.
      if (isFullViewRef.current) {
        return;
      }

      // Functional note: auto-collapse responds only to the conversation's actual width after the user changes the window size.
      // It does not listen to the conversation's own ResizeObserver, avoiding the policy closing a panel the user just opened by hand.
      if (latestIsSidePaneOpen && widthPx < CONVERSATION_AUTO_COLLAPSE_SIDE_PANE_WIDTH_PX) {
        logger.info("[WorkspaceShellLayout] The conversation is too narrow, collapsing the right panel automatically", {
          widthPx: Math.round(widthPx),
          thresholdPx: CONVERSATION_AUTO_COLLAPSE_SIDE_PANE_WIDTH_PX,
          workspaceKey: latestWorkspaceKey,
        });
        collapseSidePane();
        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(collapseSidebarIfStillNarrow);
        });
        return;
      }

      collapseSidebarIfStillNarrow();
    };

    const handleWindowResize = () => {
      if (conversationAutoCollapseResizeTimerRef.current !== null) {
        window.clearTimeout(conversationAutoCollapseResizeTimerRef.current);
      }

      // Bugfix: large-session resize traces show auto-collapsing the sidebar triggers WorkspaceSidebar
      // and many tooltip/menu subtrees to re-render; while dragging the window, wait for resize idle first, keeping the original collapse semantics.
      conversationAutoCollapseResizeTimerRef.current = window.setTimeout(() => {
        conversationAutoCollapseResizeTimerRef.current = null;
        runAutoCollapseForWindowResize();
      }, CONVERSATION_AUTO_COLLAPSE_RESIZE_IDLE_MS);
    };

    window.addEventListener("resize", handleWindowResize);

    return () => {
      if (conversationAutoCollapseResizeTimerRef.current !== null) {
        window.clearTimeout(conversationAutoCollapseResizeTimerRef.current);
        conversationAutoCollapseResizeTimerRef.current = null;
      }
      window.removeEventListener("resize", handleWindowResize);
    };
  }, [workspaceMainView]);

  useEffect(() => {
    workspaceSidebarPanelWidthPxRef.current = workspaceSidebarPanelWidthPx;
  }, [workspaceSidebarPanelWidthPx]);

  const applyWorkspaceSidebarWidthDuringDrag = useCallback(
    (nextWidthPx: number) => {
      workspaceSidebarPanelWidthPxRef.current = nextWidthPx;
      const shellElement = workspaceShellRef.current;
      if (!shellElement) {
        return;
      }

      // Bugfix: large-session traces show that dragging the sidebar setState'd on every pointermove,
      // making the big WorkspaceShellLayout, WorkspaceSidebar and ChatView trees re-render repeatedly.
      // The in-drag width is only a transient layout value, written straight to a CSS variable; React state commits on release.
      shellElement.style.setProperty(
        WORKSPACE_SIDEBAR_PANEL_WIDTH_CSS_VAR,
        `${isSidebarPanelVisible ? nextWidthPx : collapsedSidebarWidthPx}px`,
      );
      shellElement.style.setProperty(WORKSPACE_SIDEBAR_WIDTH_CSS_VAR, `${nextWidthPx}px`);
    },
    [collapsedSidebarWidthPx, isSidebarPanelVisible],
  );

  useEffect(() => {
    if (readStoredWorkspaceSidebarWidthPx() !== null) {
      return;
    }

    const legacyRatio = readLegacyWorkspaceSidebarWidthRatio();
    const shellElement = workspaceShellRef.current;
    if (legacyRatio === null || !shellElement) {
      return;
    }

    const containerWidthPx = shellElement.getBoundingClientRect().width;
    if (!Number.isFinite(containerWidthPx) || containerWidthPx <= 0) {
      return;
    }

    // Fix reason: the outer workspace shell no longer uses react-resizable-panels,
    // but old versions persisted sidebar/content percentages. Migrated to pixel widths,
    // ordinary window resizes no longer trigger the RRP layout store, while the user-dragged sidebar width is still preserved.
    const migratedWidthPx = clampWorkspaceSidebarWidth(
      containerWidthPx * legacyRatio,
      containerWidthPx,
    );
    workspaceSidebarPanelWidthPxRef.current = migratedWidthPx;
    setWorkspaceSidebarPanelWidthPx(migratedWidthPx);
    persistWorkspaceSidebarWidthPx(migratedWidthPx);
  }, []);

  const applyWorkspaceSidebarWidth = useCallback(
    (nextWidthPx: number, options: { persist: boolean }) => {
      const containerWidthPx = workspaceShellRef.current?.getBoundingClientRect().width;
      const resolvedWidthPx = clampWorkspaceSidebarWidth(nextWidthPx, containerWidthPx);
      workspaceSidebarPanelWidthPxRef.current = resolvedWidthPx;
      setWorkspaceSidebarPanelWidthPx((currentWidthPx) =>
        currentWidthPx === resolvedWidthPx ? currentWidthPx : resolvedWidthPx,
      );
      if (options.persist) {
        persistWorkspaceSidebarWidthPx(resolvedWidthPx);
      }
      return resolvedWidthPx;
    },
    [],
  );

  const handleWorkspaceSidebarResizeStart = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!isSidebarPanelVisible || (event.pointerType === "mouse" && event.button !== 0)) {
        return;
      }

      const shellElement = workspaceShellRef.current;
      if (!shellElement) {
        return;
      }

      const containerWidthPx = shellElement.getBoundingClientRect().width;
      workspaceSidebarResizeSessionRef.current = {
        containerWidthPx,
        pointerId: event.pointerId,
        startWidthPx: workspaceSidebarPanelWidthPxRef.current,
        startX: event.clientX,
      };
      setWorkspaceSidebarResizeActive({
        active: true,
        panelElement: workspaceSidebarPanelElementRef.current,
        shellElement,
      });
      event.currentTarget.setPointerCapture(event.pointerId);
      event.preventDefault();
    },
    [isSidebarPanelVisible],
  );

  const handleWorkspaceSidebarResizeMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const resizeSession = workspaceSidebarResizeSessionRef.current;
      if (!resizeSession || resizeSession.pointerId !== event.pointerId) {
        return;
      }

      event.preventDefault();
      const nextWidthPx = clampWorkspaceSidebarWidth(
        resizeSession.startWidthPx + event.clientX - resizeSession.startX,
        resizeSession.containerWidthPx,
      );
      applyWorkspaceSidebarWidthDuringDrag(nextWidthPx);
      event.currentTarget.setAttribute("aria-valuenow", String(Math.round(nextWidthPx)));
    },
    [applyWorkspaceSidebarWidthDuringDrag],
  );

  const finishWorkspaceSidebarResize = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>, cancelled = false) => {
      const resizeSession = workspaceSidebarResizeSessionRef.current;
      if (!resizeSession || resizeSession.pointerId !== event.pointerId) {
        return;
      }

      workspaceSidebarResizeSessionRef.current = null;
      setWorkspaceSidebarResizeActive({
        active: false,
        panelElement: workspaceSidebarPanelElementRef.current,
        shellElement: workspaceShellRef.current,
      });
      setWorkspaceSidebarPanelWidthPx((currentWidthPx) => {
        const finalWidthPx = workspaceSidebarPanelWidthPxRef.current;
        return currentWidthPx === finalWidthPx ? currentWidthPx : finalWidthPx;
      });
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      if (!cancelled) {
        persistWorkspaceSidebarWidthPx(workspaceSidebarPanelWidthPxRef.current);
      }
    },
    [],
  );

  const handleWorkspaceSidebarResizeKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (!isSidebarPanelVisible) {
        return;
      }

      const containerWidthPx = workspaceShellRef.current?.getBoundingClientRect().width;
      const maxWidthPx =
        containerWidthPx && containerWidthPx > 0
          ? containerWidthPx * WORKSPACE_SIDEBAR_MAX_WIDTH_RATIO
          : workspaceSidebarPanelWidthPxRef.current;
      let nextWidthPx: number | null = null;

      if (event.key === "ArrowLeft") {
        nextWidthPx =
          workspaceSidebarPanelWidthPxRef.current - WORKSPACE_SIDEBAR_RESIZE_KEYBOARD_STEP_PX;
      } else if (event.key === "ArrowRight") {
        nextWidthPx =
          workspaceSidebarPanelWidthPxRef.current + WORKSPACE_SIDEBAR_RESIZE_KEYBOARD_STEP_PX;
      } else if (event.key === "Home") {
        nextWidthPx = WORKSPACE_SIDEBAR_MIN_WIDTH_PX;
      } else if (event.key === "End") {
        nextWidthPx = maxWidthPx;
      }

      if (nextWidthPx === null) {
        return;
      }

      event.preventDefault();
      applyWorkspaceSidebarWidth(nextWidthPx, { persist: true });
    },
    [applyWorkspaceSidebarWidth, isSidebarPanelVisible],
  );

  useEffect(() => {
    return () => {
      setWorkspaceSidebarResizeActive({
        active: false,
        panelElement: workspaceSidebarPanelElementRef.current,
        shellElement: workspaceShellRef.current,
      });
    };
  }, []);

  useEffect(() => {
    webRemoteControlNavigationHeightRef.current = webRemoteControlNavigationHeightPx;
    webRemoteControlNavigationCollapsedRef.current = isWebRemoteControlNavigationCollapsed;
  }, [isWebRemoteControlNavigationCollapsed, webRemoteControlNavigationHeightPx]);
  useEffect(() => {
    if (
      !isWebRemoteControlShell ||
      typeof window === "undefined" ||
      typeof window.matchMedia !== "function"
    ) {
      return;
    }

    const mediaQueryList = window.matchMedia(WEB_REMOTE_CONTROL_MOBILE_QUERY);
    const syncMobileViewport = () => {
      setIsWebRemoteControlMobileViewport(mediaQueryList.matches);
    };

    syncMobileViewport();
    if (typeof mediaQueryList.addEventListener === "function") {
      mediaQueryList.addEventListener("change", syncMobileViewport);
      return () => {
        mediaQueryList.removeEventListener("change", syncMobileViewport);
      };
    }

    mediaQueryList.addListener(syncMobileViewport);
    return () => {
      mediaQueryList.removeListener(syncMobileViewport);
    };
  }, [isWebRemoteControlShell]);

  useEffect(() => {
    if (!isWebRemoteControlShell || typeof window === "undefined") {
      return;
    }

    const clampNavigationHeightToViewport = () => {
      if (webRemoteControlNavigationCollapsedRef.current) {
        return;
      }

      const viewportHeight = getWebRemoteControlViewportHeight();
      setWebRemoteControlNavigationHeightPx(
        (currentHeightPx) =>
          resolveWebRemoteNavigationDragState({
            heightPx: currentHeightPx,
            viewportHeight,
          }).heightPx,
      );
    };

    window.addEventListener("resize", clampNavigationHeightToViewport);
    return () => {
      window.removeEventListener("resize", clampNavigationHeightToViewport);
    };
  }, [isWebRemoteControlShell]);
  const applyWebRemoteNavigationState = useCallback((nextState: WebRemoteNavigationState) => {
    setWebRemoteControlNavigationHeightPx(nextState.heightPx);
    setIsWebRemoteControlNavigationCollapsed(nextState.isCollapsed);
  }, []);
  const toggleWebRemoteNavigation = useCallback(() => {
    const nextState = resolveWebRemoteNavigationToggleState({
      currentHeightPx: webRemoteControlNavigationHeightRef.current,
      isCollapsed: webRemoteControlNavigationCollapsedRef.current,
      viewportHeight: getWebRemoteControlViewportHeight(),
    });

    logger.debug("[WorkspaceShellLayout] Quick switch of the Web remote navigation", nextState);
    applyWebRemoteNavigationState(nextState);
  }, [applyWebRemoteNavigationState]);
  const handleWebRemoteNavigationResizeStart = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>) => {
      if (!isWebRemoteControlShell || !isWebRemoteControlMobileViewport) {
        return;
      }
      if (event.pointerType === "mouse" && event.button !== 0) {
        return;
      }

      const startHeightPx = webRemoteControlNavigationCollapsedRef.current
        ? 0
        : webRemoteControlNavigationHeightRef.current;
      webRemoteControlNavigationDragRef.current = {
        pointerId: event.pointerId,
        startHeightPx,
        startY: event.clientY,
        didDrag: false,
      };
      suppressWebRemoteControlNavigationClickRef.current = true;
      setIsWebRemoteControlNavigationDragging(true);
      event.currentTarget.setPointerCapture(event.pointerId);
      logger.debug("[WorkspaceShellLayout] Web remote navigation drag started", {
        startHeightPx,
      });
    },
    [isWebRemoteControlMobileViewport, isWebRemoteControlShell],
  );
  const handleWebRemoteNavigationResizeMove = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>) => {
      const dragSession = webRemoteControlNavigationDragRef.current;
      if (!dragSession || dragSession.pointerId !== event.pointerId) {
        return;
      }

      const deltaY = event.clientY - dragSession.startY;
      if (!dragSession.didDrag && Math.abs(deltaY) < WEB_REMOTE_CONTROL_DRAG_CLICK_THRESHOLD_PX) {
        return;
      }

      event.preventDefault();
      dragSession.didDrag = true;
      applyWebRemoteNavigationState(
        resolveWebRemoteNavigationDragState({
          heightPx: dragSession.startHeightPx + deltaY,
          viewportHeight: getWebRemoteControlViewportHeight(),
        }),
      );
    },
    [applyWebRemoteNavigationState],
  );
  const finishWebRemoteNavigationResize = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>, cancelled = false) => {
      const dragSession = webRemoteControlNavigationDragRef.current;
      if (!dragSession || dragSession.pointerId !== event.pointerId) {
        return;
      }

      webRemoteControlNavigationDragRef.current = null;
      setIsWebRemoteControlNavigationDragging(false);
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }

      if (cancelled) {
        suppressWebRemoteControlNavigationClickRef.current = false;
        return;
      }

      if (!dragSession.didDrag) {
        toggleWebRemoteNavigation();
        return;
      }

      const nextState = resolveWebRemoteNavigationDragState({
        heightPx: dragSession.startHeightPx + event.clientY - dragSession.startY,
        viewportHeight: getWebRemoteControlViewportHeight(),
      });
      logger.debug("[WorkspaceShellLayout] Web remote navigation drag ended", nextState);
      applyWebRemoteNavigationState(nextState);
    },
    [applyWebRemoteNavigationState, toggleWebRemoteNavigation],
  );
  const handleWebRemoteNavigationHandleClick = useCallback(() => {
    if (suppressWebRemoteControlNavigationClickRef.current) {
      suppressWebRemoteControlNavigationClickRef.current = false;
      return;
    }

    toggleWebRemoteNavigation();
  }, [toggleWebRemoteNavigation]);
  const handleWebRemoteTaskOpen = useCallback(
    ({ crossWorkspace }: { crossWorkspace: boolean }) => {
      if (!isWebRemoteControlShell || !isWebRemoteControlMobileViewport) {
        return;
      }

      // Bugfix: on remote-control mobile, keeping the top navigation expanded after "task selected" squeezes the conversation area, forcing one more manual collapse to read or write messages.
      // Here it auto-collapses after a task click; on cross-workspace jumps the session intent is written once more, keeping the new page's first frame collapsed too.
      setIsWebRemoteControlNavigationCollapsed(true);
      if (crossWorkspace) {
        markWebRemoteControlCollapseIntent();
      }
    },
    [isWebRemoteControlMobileViewport, isWebRemoteControlShell],
  );
  const handleWebRemoteTaskSwitchingChange = useCallback((switching: boolean) => {
    setIsWebRemoteControlTaskSwitching(switching);
  }, []);
  const renderWebRemoteNavigationPanel = shouldRenderWebRemoteNavigationPanel({
    isCollapsed: isWebRemoteControlNavigationCollapsed,
    isMobileViewport: isWebRemoteControlMobileViewport,
    isWebRemoteControlShell,
  });
  const activeSearchResultHighlightRequest = useMemo(() => {
    if (!searchResultHighlightRequest || searchResultHighlightRequest.taskId !== activeTaskId) {
      return null;
    }

    const activeWorkspaceKey = buildTaskWorkspaceKey(workspaceAbsPath, workspaceIdentity);
    const requestWorkspaceKey = buildTaskWorkspaceKey(
      searchResultHighlightRequest.workspacePath,
      searchResultHighlightRequest.workspaceIdentity,
    );
    return activeWorkspaceKey === requestWorkspaceKey ? searchResultHighlightRequest : null;
  }, [activeTaskId, searchResultHighlightRequest, workspaceAbsPath, workspaceIdentity]);
  const renderChatFindDialog = () => <TaskFindDialog {...taskFindDialogProps} placement="chat" />;
  const gitDirtyFileCount = useMemo(() => {
    // Key business logic: the same file can appear in both staged and unstaged.
    // Dedup by path before counting, so the entry's "uncommitted changed files" is not double-counted.
    return getGitDirtyFileCount(gitState.datasets);
  }, [gitState.datasets.staged, gitState.datasets.unstaged]);
  // Bug cause: previously a local workspace without identity took the first tab by path; when a remote tab with the same path came first,
  // a local task's Header would show the remote device and connection state. Sharing TabStore's matching rule, an identity-less query hits only local tabs.
  const currentWorkspaceTab = useMemo(
    () =>
      workspaceTabs.find((tab) => isSameWorkspaceTab(tab, workspaceAbsPath, { workspaceIdentity })),
    [workspaceAbsPath, workspaceIdentity, workspaceTabs],
  );
  const workspaceRemoteTarget = currentWorkspaceTab?.remoteTarget;
  const workspaceLocalPathForRemoteMcpSync = currentWorkspaceTab?.localWorkspacePath;
  const webRemoteNavigationPanelStyle = useMemo<CSSProperties | undefined>(
    () =>
      isWebRemoteControlShell
        ? ({
            "--web-remote-navigation-height": `${webRemoteControlNavigationHeightPx}px`,
          } as CSSProperties)
        : undefined,
    [isWebRemoteControlShell, webRemoteControlNavigationHeightPx],
  );
  const workspaceShellSplitStyle = useMemo(
    () =>
      ({
        ...webRemoteNavigationPanelStyle,
        "--workspace-sidebar-panel-width": `${
          isSidebarPanelVisible ? workspaceSidebarPanelWidthPx : collapsedSidebarWidthPx
        }px`,
        "--workspace-sidebar-width": `${workspaceSidebarPanelWidthPx}px`,
        "--workspace-panel-radius": `${workspacePanelRadiusPx}px`,
        "--workspace-resize-handle-inset": `${workspaceResizeHandleInsetPx}px`,
      }) as CSSProperties,
    [
      collapsedSidebarWidthPx,
      isSidebarPanelVisible,
      workspacePanelRadiusPx,
      workspaceResizeHandleInsetPx,
      workspaceSidebarPanelWidthPx,
      webRemoteNavigationPanelStyle,
    ],
  );
  const findFileLinkOwnerWorkspace = useCallback(
    (
      targetPath: string,
      targetWorkspaceIdentity?: string,
      targetWorkspaceRemoteSessionId?: string,
    ) => {
      const matches = workspaceTabs.filter(
        (tab) =>
          isWorkspaceFilePathInside(tab.workspacePath, targetPath) &&
          (!targetWorkspaceIdentity || tab.workspaceIdentity === targetWorkspaceIdentity) &&
          (!targetWorkspaceRemoteSessionId ||
            tab.remoteSessionId === targetWorkspaceRemoteSessionId),
      );
      if (matches.length === 0) {
        return null;
      }
      return (
        matches.sort((left, right) => {
          const leftActive = left.workspaceIdentity === workspaceIdentity ? 1 : 0;
          const rightActive = right.workspaceIdentity === workspaceIdentity ? 1 : 0;
          if (leftActive !== rightActive) {
            return rightActive - leftActive;
          }
          return right.workspacePath.length - left.workspacePath.length;
        })[0] ?? null
      );
    },
    [workspaceIdentity, workspaceTabs],
  );
  const openFileTreeRequest = useCallback((request: Omit<SidebarFileTreeOpenRequest, "id">) => {
    fileTreeOpenRequestIdRef.current += 1;
    setFileTreeOpenRequest({
      id: fileTreeOpenRequestIdRef.current,
      ...request,
    });
  }, []);
  const showChatMainView = useCallback(() => {
    onWorkspaceMainViewChange("chat");
  }, [onWorkspaceMainViewChange]);
  const handleOpenDraftPluginUi = useCallback(
    (request: DraftPluginUiOpenRequest) => {
      if (!isDesktop || workspaceReadOnlyReason || workspaceRemoteSessionId) return;
      const store = useSparkSessionStore.getState();
      const draft = store.getWorkspaceState(workspaceAbsPath, workspaceIdentity);
      useWorkbenchGroupStore.getState().deactivateActiveGroup();
      usePaneLayoutStore.getState().resetToPrimaryPane();
      // Return the existing root draft, keeping project and input; the current formal session must not be treated as a plugin target.
      if (draft.activeTaskId !== null)
        store.startDraft(workspaceAbsPath, undefined, workspaceIdentity, {
          projectId: draft.draftProjectId,
          taskGroupId: draft.draftTaskGroupId,
        });
      store.requestPluginUiOpen(request);
      showChatMainView();
    },
    [
      isDesktop,
      workspaceReadOnlyReason,
      workspaceRemoteSessionId,
      workspaceAbsPath,
      workspaceIdentity,
      showChatMainView,
    ],
  );
  // The Shell entry for the nav.primary slot (docs/plugins/extension-host.md section 16.4): root drafts and back-to-conversation both belong to Shell.
  // useMemo keeps the reference stable, avoiding piercing the sidebar's memo.
  const navPrimarySlot = useMemo(
    () => ({
      sessionId: activeTaskId,
      onOpenDraftUi: handleOpenDraftPluginUi,
      onShowChat: showChatMainView,
    }),
    [activeTaskId, handleOpenDraftPluginUi, showChatMainView],
  );
  const primaryNavigationBack =
    workspaceMainView === "plugin-store" ? showChatMainView : handleTaskNavBack;
  const canPrimaryNavigationBack = workspaceMainView === "plugin-store" || canTaskNavBack;
  useEffect(() => {
    if (
      isWebRemoteControlShell &&
      (workspaceMainView === "automations" || workspaceMainView === "plugin-store")
    ) {
      // Fix reason: mobile remote control reusing the desktop shell may keep the previous main-view state;
      // remote control does not carry Automations and must immediately fall back to the chat page outside the continuous/replayable boundary.
      onWorkspaceMainViewChange("chat");
    }
  }, [isWebRemoteControlShell, onWorkspaceMainViewChange, workspaceMainView]);
  const handleCreateTaskInChat = useCallback(
    (request?: Parameters<typeof onCreateTask>[0]) => {
      // workspaceReadOnlyReason judges the active workspace; when a request explicitly carries targetWorkspace,
      // the target belongs to another project (launching a saved workflow cross-project, docs/dynamic-workflow/launch.md "The detail page"),
      // the active workspace's read-onlyness does not apply, and the real guard is the root action's isWorkspaceReadOnly on the target.
      const hasTargetWorkspace =
        typeof request === "object" && request !== null && Boolean(request.targetWorkspace);
      if (!hasTargetWorkspace && workspaceReadOnlyReason) {
        return;
      }
      showChatMainView();
      onCreateTask(request);
    },
    [onCreateTask, showChatMainView, workspaceReadOnlyReason],
  );
  const shellWorkbenchBinding = useMemo<WorkbenchSessionBinding | null>(
    () =>
      activeTaskId
        ? {
            workspaceScope: {
              workspacePath: workspaceAbsPath,
              ...(workspaceIdentity?.trim() ? { workspaceIdentity } : {}),
              ...(workspaceRemoteSessionId ? { remoteSessionId: workspaceRemoteSessionId } : {}),
            },
            sessionId: activeTaskId,
          }
        : null,
    [activeTaskId, workspaceAbsPath, workspaceIdentity, workspaceRemoteSessionId],
  );
  // Entering a draft once changed the sidebar's select-task callback, re-rendering every project; clicks now use the most recently committed binding, keeping split navigation semantics.
  const shellWorkbenchBindingRef = useRef(shellWorkbenchBinding);
  useLayoutEffect(() => {
    shellWorkbenchBindingRef.current = shellWorkbenchBinding;
  }, [shellWorkbenchBinding]);
  const handleOpenSessionBeside = useCallback((target: WorkbenchSessionTarget) => {
    openSessionBeside(shellWorkbenchBindingRef.current, target);
  }, []);
  const handleCreateAutomationInChat = useCallback(
    (prompt: string, targetWorkspace?: { workspacePath: string; workspaceIdentity?: string }) => {
      // With a target, skip the active-workspace read-only check and leave validation on the target to handleCreateTaskInChat / the root action
      // (docs/dynamic-workflow/launch.md "The detail page"); without a target the shape is unchanged.
      if (!targetWorkspace && workspaceReadOnlyReason) return;
      handleCreateTaskInChat({
        initialPrompt: prompt,
        ...(targetWorkspace ? { targetWorkspace } : {}),
      });
    },
    [handleCreateTaskInChat, workspaceReadOnlyReason],
  );
  // A workflow "run" is now launched directly by the hub (docs/dynamic-workflow/launch.md): the GUI creates an empty session +
  // sends the startSavedWorkflow command, no longer composing conversation copy. This layer only brings the session to the foreground after accepted.
  const handleSelectTaskInChat = useCallback(
    (
      targetWorkspacePath: string,
      taskId: string,
      targetWorkspaceIdentity?: string,
      targetRemoteSessionId?: string,
      expectedUnreadAt?: number,
    ) => {
      if (!isWebRemoteControlShell) {
        const workspaceResult = ensureTaskNavigationWorkspace({
          workspacePath: targetWorkspacePath,
          workspaceIdentity: targetWorkspaceIdentity,
          activateTabByPath: tabStoreApi.getState().activateTabByPath,
          addLocalWorkspaceTab: (workspacePath) => {
            tabStoreApi.getState().addTab(workspacePath);
          },
        });
        if (!workspaceResult.accepted) {
          logger.warn("[automations] The remote workspace of the run history target is not connected, keeping the current page", {
            sessionId: taskId,
            workspaceIdentity: targetWorkspaceIdentity,
            workspacePath: targetWorkspacePath,
          });
          toast(intl.formatMessage({ id: "automations.runs.openSessionFailed" }));
          return;
        }
        if (workspaceResult.openedLocalTab) {
          logger.info("[automations] Opening a local workspace tab for the run history session", {
            sessionId: taskId,
            workspacePath: targetWorkspacePath,
          });
        }
        const resolvedRemoteSessionId =
          targetRemoteSessionId ??
          // Tab classification changes do not affect the click callback; the target connection is read from the window store, keeping the latest remote identity.
          tabStoreApi
            .getState()
            .tabs.filter(isWorkspaceTab)
            .find(
              (tab) =>
                (tab.workspaceIdentity?.trim() || tab.workspacePath) ===
                (targetWorkspaceIdentity?.trim() || targetWorkspacePath),
            )?.remoteSessionId;
        const target: WorkbenchSessionTarget = {
          workspacePath: targetWorkspacePath,
          ...(targetWorkspaceIdentity?.trim()
            ? { workspaceIdentity: targetWorkspaceIdentity }
            : {}),
          ...(resolvedRemoteSessionId ? { remoteSessionId: resolvedRemoteSessionId } : {}),
          sessionId: taskId,
        };
        selectWorkbenchSession(shellWorkbenchBindingRef.current, target);
      }
      // Automations closes only after the target workspace is already active or successfully opened, avoiding the look of a successful jump on failure.
      showChatMainView();
      if (typeof expectedUnreadAt === "number") {
        handleSelectTask(targetWorkspacePath, taskId, targetWorkspaceIdentity, expectedUnreadAt);
      } else {
        handleSelectTask(targetWorkspacePath, taskId, targetWorkspaceIdentity);
      }
    },
    [handleSelectTask, intl, isWebRemoteControlShell, showChatMainView, tabStoreApi],
  );
  // After a hub direct launch is accepted, switch to the new session (the run card is already on top): reuse the run-history navigation,
  // target always carries the workflow's owning project coordinates (invariant 7), and remoteSessionId decides the connection endpoint.
  // The "saved" chip's landing: handed to App to switch the main view and set the deep link (same navigation history as the "automations" entry).
  const handleOpenSavedWorkflowInHub = useCallback(
    (target: SavedWorkflowHubTarget) => {
      onOpenSavedWorkflowInHub(target);
    },
    [onOpenSavedWorkflowInHub],
  );
  const handleNavigateToLaunchedRun = useCallback(
    (target: SavedWorkflowLaunchTarget, sessionId: string) => {
      handleSelectTaskInChat(
        target.workspacePath,
        sessionId,
        target.workspaceIdentity,
        target.remoteSessionId,
      );
    },
    [handleSelectTaskInChat],
  );
  // Workflow run history "view instance": first return to the conversation that launched it (the side page is visible only in chat view), then open the instance details page.
  const handleOpenSavedWorkflowRun = useCallback(
    (params: SavedWorkflowsOpenRunParams) => {
      // The hub is a cross-project view: the instance must open in the project that launched it, not the active project (invariant 8).
      // params always carry workspacePath/identity; fall back to the active workspace only when they are abnormally absent.
      const targetWorkspacePath = params.workspacePath || workspaceAbsPath;
      const targetWorkspaceIdentity =
        params.workspaceIdentity ?? (workspaceIdentity?.trim() ? workspaceIdentity : undefined);
      // remoteSessionId is not in the contract: reverse-look it up from open tabs by target workspace; a hit on the active project takes the active value.
      const targetRemoteSessionId = workspaceTabs.find(
        (tab) =>
          tab.workspacePath === targetWorkspacePath &&
          (!targetWorkspaceIdentity || tab.workspaceIdentity === targetWorkspaceIdentity),
      )?.remoteSessionId;
      handleSelectTaskInChat(
        targetWorkspacePath,
        params.sessionId,
        targetWorkspaceIdentity,
        targetRemoteSessionId,
      );
      handleOpenWorkflowRun({
        workspacePath: targetWorkspacePath,
        ...(targetWorkspaceIdentity ? { workspaceIdentity: targetWorkspaceIdentity } : {}),
        ...(targetRemoteSessionId ? { remoteSessionId: targetRemoteSessionId } : {}),
        parentSessionId: params.sessionId,
        toolCallId: params.toolCallId,
        runId: params.runId,
        workflowName: params.workflowName,
      });
    },
    [
      handleOpenWorkflowRun,
      handleSelectTaskInChat,
      workspaceAbsPath,
      workspaceIdentity,
      workspaceTabs,
    ],
  );
  // The sidebar run line (docs/dynamic-workflow/presentation.md "The sidebar run line"): same jump as the composer badge -
  // select the conversation first, then open the run pane. A run without a toolCallId (should not exist) only selects the conversation.
  const handleOpenSidebarWorkflowRun = useCallback(
    (target: WorkflowRunOpenTarget) => {
      if (target.run.toolCallId === undefined) {
        const targetRemoteSessionId = workspaceTabs.find(
          (tab) =>
            tab.workspacePath === target.workspacePath &&
            (!target.workspaceIdentity || tab.workspaceIdentity === target.workspaceIdentity),
        )?.remoteSessionId;
        handleSelectTaskInChat(
          target.workspacePath,
          target.sessionId,
          target.workspaceIdentity,
          targetRemoteSessionId,
        );
        return;
      }
      handleOpenSavedWorkflowRun({
        sessionId: target.sessionId,
        runId: target.run.runId,
        toolCallId: target.run.toolCallId,
        workflowName: target.run.name ?? "",
        workspacePath: target.workspacePath,
        ...(target.workspaceIdentity ? { workspaceIdentity: target.workspaceIdentity } : {}),
      });
    },
    [handleOpenSavedWorkflowRun, handleSelectTaskInChat, workspaceTabs],
  );
  // The hub's artifact chip: character-identical to "view instance" (the same "return to the launching conversation first" path),
  // except the destination is a `workflow-artifact` tab instead of the run details page.
  const handleOpenSavedWorkflowArtifact = useCallback(
    (params: SavedWorkflowsOpenArtifactParams) => {
      const targetWorkspacePath = params.workspacePath || workspaceAbsPath;
      const targetWorkspaceIdentity =
        params.workspaceIdentity ?? (workspaceIdentity?.trim() ? workspaceIdentity : undefined);
      const targetRemoteSessionId = workspaceTabs.find(
        (tab) =>
          tab.workspacePath === targetWorkspacePath &&
          (!targetWorkspaceIdentity || tab.workspaceIdentity === targetWorkspaceIdentity),
      )?.remoteSessionId;
      handleSelectTaskInChat(
        targetWorkspacePath,
        params.sessionId,
        targetWorkspaceIdentity,
        targetRemoteSessionId,
      );
      handleOpenWorkflowArtifact({
        workspacePath: targetWorkspacePath,
        ...(targetWorkspaceIdentity ? { workspaceIdentity: targetWorkspaceIdentity } : {}),
        ...(targetRemoteSessionId ? { remoteSessionId: targetRemoteSessionId } : {}),
        parentSessionId: params.sessionId,
        runId: params.runId,
        artifactId: params.artifactId,
        ...(params.title === undefined ? {} : { title: params.title }),
        // The hub's chip payload carries contentType (an html artifact opens a browser tab directly from it); `sourcePath`
        // is not in that payload and is filled by `handleOpenWorkflowArtifact` querying journal itself.
        ...(params.contentType === undefined ? {} : { contentType: params.contentType }),
      });
    },
    [
      handleOpenWorkflowArtifact,
      handleSelectTaskInChat,
      workspaceAbsPath,
      workspaceIdentity,
      workspaceTabs,
    ],
  );
  const handlePaneActiveSessionChange = useCallback(
    (
      scope: {
        workspacePath: string;
        workspaceIdentity?: string;
        remoteSessionId?: string;
      },
      sessionId: string,
      origin?: "draft-promotion",
    ) => {
      if (origin === "draft-promotion") handleSidePaneDraftPromotion(sessionId);
      handleSelectTaskInChat(
        scope.workspacePath,
        sessionId,
        scope.workspaceIdentity,
        scope.remoteSessionId,
      );
    },
    [handleSelectTaskInChat, handleSidePaneDraftPromotion],
  );

  const handleStartDraftInWorkspaceInChat = useCallback(
    (
      targetWorkspacePath: string,
      targetWorkspaceIdentity?: string,
      targetWorkspacePurpose?: import("@spark/shared").WorkspacePurpose,
      createSource?: import("@spark/shared").SessionCreateSource,
    ) => {
      showChatMainView();
      handleStartDraftInWorkspace(
        targetWorkspacePath,
        targetWorkspaceIdentity,
        targetWorkspacePurpose,
        createSource,
      );
    },
    [handleStartDraftInWorkspace, showChatMainView],
  );
  const handleCreateProjectDraft = useCallback(
    (path: string, identity?: string) =>
      handleStartDraftInWorkspaceInChat(path, identity, undefined, "project"),
    [handleStartDraftInWorkspaceInChat],
  );
  const activeWorkspacePurpose = currentWorkspaceTab?.workspacePurpose ?? "project";
  const handleSelectConversationWorkspace = useCallback(async () => {
    if (!onResolveConversationWorkspace) {
      return;
    }
    let target: Awaited<ReturnType<typeof onResolveConversationWorkspace>>;
    try {
      target = await onResolveConversationWorkspace();
    } catch (error) {
      logger.error("[WorkspaceShellLayout] Failed to switch the conversation workspace", {
        error,
      });
      return;
    }
    // Bug cause: this used to reverse-look up a conversation tab's identity in workspaceTabs by targetWorkspacePath.
    // Multiple devices' conversation backing paths are the same fixed directory under their own homes; with equal homes it would hit another device.
    // Now identity is resolved by Root per Source ownership and passed back along; Shell consumes it directly, no more path equality.
    const targetWorkspaceKey = target.workspaceIdentity?.trim() || target.workspacePath;
    if ((workspaceIdentity?.trim() || workspaceAbsPath) !== targetWorkspaceKey) {
      requestV4ComposerDraftWorkspaceTransfer({
        sourceWorkspacePath: workspaceAbsPath,
        sourceWorkspaceIdentity: workspaceIdentity,
        targetWorkspacePath: target.workspacePath,
        targetWorkspaceIdentity: target.workspaceIdentity,
      });
    }
    handleStartDraftInWorkspaceInChat(
      target.workspacePath,
      target.workspaceIdentity,
      "conversation",
    );
  }, [
    handleStartDraftInWorkspaceInChat,
    onResolveConversationWorkspace,
    workspaceAbsPath,
    workspaceIdentity,
  ]);
  const handleSelectComposerPlugin = useCallback(
    (mention: ComposerMentionPrefill) => {
      useSparkSessionStore
        .getState()
        .requestComposerTextInsert(
          workspaceAbsPath,
          mention.markdown,
          workspaceIdentity,
          mention,
          "prepend-if-missing",
        );
    },
    [workspaceAbsPath, workspaceIdentity],
  );
  // v4 pane lifecycle callbacks (stable references, for memo-friendly pane hosts to consume):
  // after createSession/fork, join the existing selection path; after deleting a session, return to draft.
  const handleV4SessionCreated = useCallback(
    (sessionId: string, origin?: "draft-promotion") => {
      if (origin === "draft-promotion") handleSidePaneDraftPromotion(sessionId);
      handleSelectTask(workspaceAbsPath, sessionId, workspaceIdentity);
    },
    [handleSelectTask, handleSidePaneDraftPromotion, workspaceAbsPath, workspaceIdentity],
  );
  // The draft header keeps the project menu and Git branch; the project directory comes from the shared Provider.
  // Shell only wires existing navigation callbacks; the pane holds no second project list or cwd attribution inference.
  const draftProjectId = useSparkSessionStore(
    (state) => state.getWorkspaceState(workspaceAbsPath, workspaceIdentity).draftProjectId ?? null,
  );
  // The worktree checkbox opens only for local desktop Git project drafts (docs/git/worktree.md section 3.1).
  const worktreeEligible =
    activeWorkspacePurpose === "project" &&
    !isOfficeMode &&
    !isWebRemoteControlShell &&
    !workspaceIdentity &&
    !workspaceRemoteSessionId &&
    gitState.summary.isRepository &&
    Boolean(draftProjectId);
  const worktreeSupport = useWorktreeSupport(workspaceAbsPath, workspaceIdentity, worktreeEligible);
  const draftWorktree = useSparkSessionStore(
    (state) => state.getWorkspaceState(workspaceAbsPath, workspaceIdentity).draftWorktree ?? null,
  );
  const setDraftWorktree = useSparkSessionStore((state) => state.setDraftWorktree);
  const draftWorktreeCallbacks = useMemo(
    () => createDraftWorktreeCallbacks(setDraftWorktree, workspaceAbsPath, workspaceIdentity),
    [setDraftWorktree, workspaceAbsPath, workspaceIdentity],
  );
  const viewWorktreeCreation = useSparkSessionStore((state) => state.viewWorktreeCreation);
  const viewedCreationId = useSparkSessionStore(
    (state) =>
      state.getWorkspaceState(workspaceAbsPath, workspaceIdentity).draftWorktreeCreationId ?? null,
  );
  const worktreeCreations = useManagedWorktreeCreations();
  // The end event arrives before the record list push (section 3.3), and the list still holds the record then; a ref reads the latest list in the callback.
  const worktreeCreationsRef = useRef(worktreeCreations);
  worktreeCreationsRef.current = worktreeCreations;
  const beginWorktreeHandoff = useSparkSessionStore((state) => state.beginWorktreeHandoff);
  const worktreeHandoff = useSparkSessionStore(
    (state) => state.getWorkspaceState(workspaceAbsPath, workspaceIdentity).worktreeHandoff ?? null,
  );
  const viewedCreation =
    activeTaskId === null && viewedCreationId
      ? (worktreeCreations.find((creation) => creation.id === viewedCreationId) ?? null)
      : null;
  // Before the session's first snapshot arrives, the creation view overlays the already-mounted session (section 3.3).
  const handoffCreation =
    worktreeHandoff && worktreeHandoff.sessionId === activeTaskId ? worktreeHandoff.creation : null;
  // Creation ended: open the session if it started; on abandon, put the first message back into a new draft (section 3.5). Only the currently shown record is handled.
  const handleWorktreeSettlement = useCallback(
    (settlement: ManagedWorktreeCreationSettlement) => {
      const state = useSparkSessionStore
        .getState()
        .getWorkspaceState(settlement.workspacePath, workspaceIdentity);
      if (state.draftWorktreeCreationId !== settlement.creationId) return;
      const creation = worktreeCreationsRef.current.find(
        (entry) => entry.id === settlement.creationId,
      );
      // Bug cause: the creation view used to unmount and open the session right at the end event, but the session's first snapshot arrives hundreds of milliseconds later,
      // leaving the main area blank in between. Now the last record is kept, overlaying the session, until the timeline has content (section 3.3).
      if (settlement.outcome === "session-started" && creation)
        beginWorktreeHandoff(
          settlement.workspacePath,
          { sessionId: settlement.sessionId, creation },
          workspaceIdentity,
        );
      viewWorktreeCreation(settlement.workspacePath, null, workspaceIdentity);
      if (settlement.outcome === "session-started") {
        handleSelectTaskInChat(settlement.workspacePath, settlement.sessionId);
        return;
      }
      handleCreateTaskInChat({
        ...(state.draftProjectId !== undefined ? { projectId: state.draftProjectId } : {}),
        ...(settlement.promptText ? { initialPrompt: settlement.promptText } : {}),
      });
    },
    [
      beginWorktreeHandoff,
      handleCreateTaskInChat,
      handleSelectTaskInChat,
      viewWorktreeCreation,
      workspaceIdentity,
    ],
  );
  useManagedWorktreeSettlements(handleWorktreeSettlement);
  const draftComposerHeader = useMemo(
    () => (
      <>
        <ProjectComposerMenu
          showEditProject
          workspacePath={workspaceAbsPath}
          workspaceIdentity={workspaceIdentity}
          compactForRemoteControl={isWebRemoteControlShell}
          onCreateTask={handleCreateTaskInChat}
          onSelectConversationWorkspace={handleSelectConversationWorkspace}
          allowRemoteWorkspace={allowRemoteWorkspace}
          onOpenRemoteWorkspace={onOpenRemoteWorkspace}
          onConnectRemote={onConnectRemote}
          onCancelRemote={onCancelRemoteProject}
        >
          {isOfficeMode && !isWebRemoteControlShell ? (
            <WorkspacePluginPreview
              onOpen={handleOpenPluginStore}
              onSelectPlugin={handleSelectComposerPlugin}
              workspacePath={workspaceAbsPath}
              workspaceIdentity={workspaceIdentity}
              remoteSessionId={workspaceRemoteSessionId ?? undefined}
            />
          ) : !isOfficeMode &&
            activeWorkspacePurpose === "project" &&
            draftWorktree &&
            draftProjectId ? (
            // Worktree mode: the branch only decides the new worktree's starting point, without switching the main directory (section 3.2).
            <WorktreeBranchPicker
              projectId={draftProjectId}
              selectedRef={draftWorktree.ref}
              // Bug cause: this used `branchName ?? "HEAD"`, while GitBranchSwitcher uses resolveGitBranchTriggerLabel;
              // with a detached HEAD one showed "HEAD" and the other "detached HEAD", and checking worktree made the capsule text and width jump (WT-34).
              currentBranchLabel={resolveGitBranchTriggerLabel({
                headRefType: gitState.summary.headRefType,
                currentBranchName: gitState.summary.branchName ?? null,
                detachedLabel: intl.formatMessage({ id: "git.head.detached" }),
                fallbackLabel: intl.formatMessage({ id: "git.branchSwitcher.label" }),
              })}
              onSelect={draftWorktreeCallbacks.onSelect}
              // Bug cause: the two branch capsules had different outer spacing (px-1 pt-2 vs px-0 pt-0); checking worktree
              // made the composer header 4px taller and the checkbox shift 8px right, looking jittery. Both now use the same outer spacing.
              className="px-0 pt-0"
            />
          ) : !isOfficeMode && activeWorkspacePurpose === "project" ? (
            <GitBranchSwitcher
              workspacePath={workspaceAbsPath}
              gitSummary={gitState.summary}
              dirtyFileCount={gitDirtyFileCount}
              onRefreshGit={handleRefreshGit}
              compactForRemoteControl={isWebRemoteControlShell}
              className="px-0 pt-0"
              popoverClassName="w-72"
              branchListClassName="max-h-48"
              // Bugfix (old comment preserved verbatim): the input area sits at the bottom, and Radix collision avoidance would flip the branch menu downward.
              // Here it is locked to pop upward, keeping the menu from covering the input area and the operation direction stable.
              avoidPopoverCollisions={false}
            />
          ) : null}
        </ProjectComposerMenu>
        {/* The worktree checkbox is fixed at the far right of the header (docs/git/worktree.md §3.2): rendered after the project menu,
            and ml-auto takes up the remaining space in between. Its height follows the h-7 of the other capsules, so the three hover containers do not differ in height. */}
        {worktreeEligible && worktreeSupport.visible ? (
          <WorktreeToggle
            className="ml-auto"
            checked={Boolean(draftWorktree)}
            disabled={!worktreeSupport.available}
            onCheckedChange={draftWorktreeCallbacks.onCheckedChange}
          />
        ) : null}
      </>
    ),
    [
      isOfficeMode,
      workspaceRemoteSessionId,
      handleOpenPluginStore,
      handleSelectComposerPlugin,
      allowRemoteWorkspace,
      activeWorkspacePurpose,
      gitDirtyFileCount,
      gitState.summary,
      handleRefreshGit,
      handleSelectConversationWorkspace,
      handleCreateTaskInChat,
      isWebRemoteControlShell,
      onOpenRemoteWorkspace,
      onConnectRemote,
      onCancelRemoteProject,
      workspaceAbsPath,
      workspaceIdentity,
      worktreeEligible,
      worktreeSupport.available,
      worktreeSupport.visible,
      draftWorktree,
      draftProjectId,
      draftWorktreeCallbacks,
    ],
  );
  const handleV4SessionDeleted = useCallback(() => {
    if (activeTaskId) {
      for (const tab of sidePaneState?.tabs ?? []) {
        if (tab.type === "selection-side-chat" && tab.parentSessionId === activeTaskId) {
          handleCloseSidePaneTab(tab.id);
        }
      }
    }
    handleStartDraftInWorkspaceInChat(workspaceAbsPath, workspaceIdentity);
  }, [
    activeTaskId,
    handleCloseSidePaneTab,
    handleStartDraftInWorkspaceInChat,
    sidePaneState?.tabs,
    workspaceAbsPath,
    workspaceIdentity,
  ]);
  const handleOpenMarkdownFileLink = useCallback(
    async (target: WorkspacePathOpenRequest) => {
      if (workspaceReadOnlyReason && target.serviceScope !== "base-local") {
        return;
      }
      try {
        const fileService = selectWorkspacePathFileService(
          target,
          services.fileService,
          baseServices.fileService,
        );
        const fileStat = await fileService.stat({
          path: target.path,
        });
        if (fileStat.type === "file") {
          if (
            shouldOpenAssistantHtmlInBrowser({
              path: target.path,
              workspaceIdentity: target.workspaceIdentity,
              workspaceRemoteSessionId: target.workspaceRemoteSessionId,
              compactForRemoteControl: isWebRemoteControlShell,
            })
          ) {
            if (!confirmOpenGeneratedHtml(target.path)) return;
            handleOpenBrowserUrl(toFileUrl(target.path));
            return;
          }
          handleOpenCodeViewer({
            type: "file",
            title: getPathLeaf(target.path),
            path: target.path,
            // Bugfix: only path was passed here; the line number in the link was dropped and the preview always stopped at line 1.
            // Each click carries a new focusRequestId, so reusing an already-open tab of the same file can re-locate too.
            ...buildFileLinkLineFocus(target.lineRanges),
            workspacePath: target.workspacePath,
            workspaceIdentity: target.workspaceIdentity,
            workspaceRemoteSessionId: target.workspaceRemoteSessionId,
          });
          return;
        }

        if (target.serviceScope === "base-local") {
          openFileTreeRequest({
            target: {
              workspacePath: target.path,
              workspaceName: target.label || getPathLeaf(target.path),
              revealPath: target.path,
              temporaryExternalDirectory: true,
            },
          });
          return;
        }

        const ownerWorkspace = findFileLinkOwnerWorkspace(
          target.path,
          target.workspaceIdentity,
          target.workspaceRemoteSessionId,
        );
        if (ownerWorkspace) {
          openFileTreeRequest({
            target: {
              workspacePath: ownerWorkspace.workspacePath,
              workspaceName: ownerWorkspace.label,
              workspaceIdentity: ownerWorkspace.workspaceIdentity,
              workspaceRemoteSessionId: ownerWorkspace.remoteSessionId,
              revealPath: areWorkspaceFilePathsEqual(ownerWorkspace.workspacePath, target.path)
                ? undefined
                : target.path,
            },
          });
          return;
        }

        openFileTreeRequest({
          target: {
            workspacePath: target.path,
            workspaceName: target.label || getPathLeaf(target.path),
            revealPath: target.path,
            temporaryExternalDirectory: true,
          },
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        logger.warn("[WorkspaceShell] Failed to open the markdown file link", {
          path: target.path,
          error: message,
        });
        if (shouldFallbackWorkspacePathToCodeViewer(target)) {
          // Bugfix: a markdown file link may point to a path that no longer exists.
          // On stat failure, keep the old behavior and let CodeViewer show the concrete read error, avoiding a click with no feedback at all.
          handleOpenCodeViewer({
            type: "file",
            title: getPathLeaf(target.path),
            path: target.path,
            ...buildFileLinkLineFocus(target.lineRanges),
            workspacePath: target.workspacePath,
            workspaceIdentity: target.workspaceIdentity,
            workspaceRemoteSessionId: target.workspaceRemoteSessionId,
          });
        }
        toast(intl.formatMessage({ id: "workspaceFileTree.openFailed" }));
      }
    },
    [
      findFileLinkOwnerWorkspace,
      baseServices.fileService,
      handleOpenBrowserUrl,
      handleOpenCodeViewer,
      intl,
      isWebRemoteControlShell,
      openFileTreeRequest,
      services.fileService,
      workspaceReadOnlyReason,
    ],
  );
  useEffect(
    () =>
      addWorkspacePathOpenRequestListener((target) => {
        void handleOpenMarkdownFileLink(target);
      }),
    [handleOpenMarkdownFileLink],
  );
  const handleRevealGitFileInTree = useCallback(
    (path: string) => {
      if (workspaceReadOnlyReason) {
        return;
      }
      openFileTreeRequest({
        target: {
          workspacePath: workspaceAbsPath,
          workspaceName: projectName,
          workspaceIdentity,
          workspaceRemoteSessionId,
          revealPath: path,
        },
      });
    },
    [
      openFileTreeRequest,
      projectName,
      workspaceAbsPath,
      workspaceIdentity,
      workspaceRemoteSessionId,
      workspaceReadOnlyReason,
    ],
  );
  const activeSelectionSideChatSessionId = activeTaskId
    ? (getActiveSelectionSideChatTab(sidePaneState, {
        workspaceKey,
        parentSessionId: activeTaskId,
      })?.childSessionId ?? null)
    : null;
  const handleOpenSelectionSideConversationLauncher = useCallback(() => {
    if (!activeTaskId) return;
    const requested = requestSelectionSideChatOpen(
      buildSelectionSideChatKey(workspaceKey, activeTaskId),
    );
    if (!requested) {
      // The fixed entry has commands taken over by the current main SessionPane; if the pane is not mounted yet, the shell must not assemble remote identity or protocol on its own.
      logger.warn("[WorkspaceShell] The side chat entry has no main session controller available", {
        parentSessionId: activeTaskId,
        workspaceKey,
      });
    }
  }, [activeTaskId, workspaceKey]);
  const hasUpdateStatusButton =
    updateReadyVersion !== null ||
    updateState?.kind === "update-available" ||
    updateState?.kind === "download-progress" ||
    updateState?.kind === "update-downloaded";
  const renderSidePanePanel = (options: { mobileOverlay?: boolean } = {}) => (
    <AnimatedSidePanePanel
      services={services}
      isDesktop={isDesktop}
      isWindowsDesktop={isWindowsDesktop}
      frameClassName={resolveWorkspaceShellWindowChromeClass({
        isMacDesktop,
        isWindowsDesktop,
        isLinuxDesktop,
        macOSMajorVersion: desktopWindowChromeState?.macOSMajorVersion,
        isWindowsMaximized: desktopWindowChromeState?.isMaximized ?? false,
        supportsNativeRoundedCorners:
          desktopWindowChromeState?.supportsNativeRoundedCorners ?? null,
      })}
      showWindowControls={!options.mobileOverlay && usesInlineWindowControls}
      // Workspace keep-alive and sidebar animations preserve DOM; standalone guest overlays must follow the current page's display state in sync.
      isVisible={
        isWorkspaceVisible &&
        workspaceMainView === "chat" &&
        isSidePaneOpen &&
        (options.mobileOverlay || isSidePaneVisible)
      }
      onCloseSidePane={handleToggleSidePane}
      toggleSidePaneShortcutLabel={toggleSidePaneShortcutLabel}
      fullViewToggle={
        !options.mobileOverlay && fullViewController
          ? {
              active: isFullView,
              onToggle: fullViewController.toggle,
              shortcutLabel: toggleSidePaneFullViewShortcutLabel,
            }
          : undefined
      }
      fullView={
        !options.mobileOverlay && activeFullView && fullViewController
          ? {
              surface: activeFullView.surface,
              conversationTitle: fullViewConversationTitle,
              leadingInsetClassName: resolveTopOverlayLeadingPaddingClass({
                isSidebarVisible,
                isMacDesktop,
                isMacFullscreen,
                hasUpdateReady: hasUpdateStatusButton,
              }),
              onSelectSurface: fullViewController.setSurface,
            }
          : null
      }
      fullViewSlotRef={options.mobileOverlay ? undefined : setFullViewSlotElement}
      sidePaneState={sidePaneState}
      recentClosedSidePaneTabs={recentClosedSidePaneTabs}
      isBrowserOpen={isBrowserOpen}
      supportsEmbeddedBrowser={supportsEmbeddedBrowser}
      workspaceAbsPath={workspaceAbsPath}
      taskCwd={
        resolvedActiveTaskMeta?.taskId === activeTaskId ? resolvedActiveTaskMeta?.cwd : undefined
      }
      workspaceIdentity={workspaceIdentity}
      workspaceRemoteSessionId={workspaceRemoteSessionId}
      activeTaskId={activeTaskId}
      sidePaneOwnerId={sidePaneOwnerId}
      gitState={gitState}
      activeGitSourceId={activeGitSourceId}
      panelRef={options.mobileOverlay ? mobileSidePanePanelRef : sidePanePanelRef}
      panelElementRef={
        options.mobileOverlay ? mobileSidePanePanelElementRef : sidePanePanelElementRef
      }
      browserNavigationRequest={browserNavigationRequest}
      browserRestoreUrls={browserRestoreUrls}
      screenshotSurfaceRequest={options.mobileOverlay ? null : screenshotSurfaceRequest}
      screenshotSurfaceTabId={options.mobileOverlay ? null : (screenshotSurfaceTab?.id ?? null)}
      fileChangeFindActiveIndex={fileChangeFindActiveIndex}
      fileChangeFindNavigationRequestId={fileChangeFindNavigationRequestId}
      fileChangeFindQuery={fileChangeFindQuery}
      onFileChangeFindMatchCountChange={onFileChangeFindMatchCountChange}
      onCloseCodeViewer={handleCloseCodeViewer}
      onCloseGit={handleCloseGit}
      onActivateTab={handleActivateSidePaneTab}
      onOpenNewTab={handleOpenNewSidePaneTab}
      onReorderTab={handleReorderSidePaneTab}
      onCloseTab={handleCloseSidePaneTab}
      onCloseOtherTabs={handleCloseOtherSidePaneTabs}
      onCloseAllTabs={handleCloseAllSidePaneTabs}
      onReopenClosedTab={handleReopenClosedSidePaneTab}
      onOpenBrowserTab={handleOpenBrowserTab}
      onOpenBrowserPermissionSettings={handleOpenBrowserPermissionSettings}
      onOpenWhiteboard={handleOpenWhiteboard}
      onOpenDeveloperTools={handleOpenDeveloperTools}
      onOpenFileManager={handleOpenFileManager}
      onNavigateFileManager={handleNavigateFileManager}
      onCodeViewerFocusRequestApplied={handleCodeViewerFocusRequestApplied}
      onOpenPluginMarket={handleOpenPluginMarket}
      onCreateTask={handleCreateTaskInChat}
      isMacDesktop={isMacDesktop}
      onOpenTerminalTab={handleOpenTerminalTab}
      onOpenReviewTab={handleToggleGit}
      onOpenSelectionSideConversation={handleOpenSelectionSideConversationLauncher}
      onRevealGitFileInTree={handleRevealGitFileInTree}
      onOpenBrowserUrl={handleOpenBrowserUrl}
      onOpenCodeViewer={handleOpenCodeViewer}
      onOpenFileLink={handleOpenMarkdownFileLink}
      onOpenBackgroundBash={handleOpenBackgroundBash}
      onOpenSubagentSession={handleOpenSubagentSession}
      onOpenWorkflowActorSession={handleOpenWorkflowActorSession}
      onOpenWorkflowWorkspace={handleOpenWorkflowWorkspace}
      onOpenWorkflowArtifact={handleOpenWorkflowArtifact}
      onOpenWorkflowRun={handleOpenWorkflowRun}
      onRefreshGit={handleRefreshGit}
      onBrowserNavigationRequestHandled={handleBrowserNavigationRequestHandled}
      onBrowserUrlChange={handleBrowserUrlChange}
      onBrowserPageMetadataChange={handleBrowserPageMetadataChange}
      onSelectGitSource={setGitSelectedSourceId}
      mobileOverlay={options.mobileOverlay}
      mobileStacked={isWebRemoteControlShell}
    />
  );
  const sidePanePanel = renderSidePanePanel();
  // Fix reason: Draft previously maintained its own lightweight header, so the side pane, caption safe area and drag entry
  // forked from the Task Header. Desktop uniformly reuses WorkspaceHeader, with variant trimming task-specific content;
  // mobile remote control with no active task still does not render desktop chrome, keeping the replayable overlay boundary.
  // The automations and plugin-store main views used to be excluded here, which left those pages with no top bar
  // (no bezel, no window controls). Render the same auto-hiding WorkspaceHeader on every main view instead.
  const shouldRenderWorkspaceHeader = activeTaskId !== null || isDesktop;
  // Fix reason: if the ErrorBoundary resetKeys array is recreated on every render,
  // the React DevTools Components track keeps showing subtree props changes even when workspace/task have not changed.
  const workspaceOnlyResetKeys = useMemo(() => [workspaceKey], [workspaceKey]);
  const workspaceDraftResetKeys = useMemo(
    () => [workspaceKey, activeTaskId ?? "draft"],
    [workspaceKey, activeTaskId],
  );
  const workspaceSidebarVisibilityResetKeys = useMemo(
    () => [workspaceKey, isSidebarVisible],
    [workspaceKey, isSidebarVisible],
  );

  // Mobile home and desktop sidebar share the same project entry; Shell only receives the navigation-complete event.
  // The sidebar does not consume code preview; that callback changes with the session, and passing it would pierce unrelated lists through memo.
  const renderWorkspaceSidebar = (mobile?: {
    navigateToChat(): void;
    setSwitching(switching: boolean): void;
  }) => (
    <WorkspaceSidebar
      workspacePath={workspaceAbsPath}
      workspaceIdentity={workspaceIdentity}
      workspaceRemoteSessionId={workspaceRemoteSessionId}
      onOpenFileManager={
        mobile
          ? (target) => {
              handleOpenSidebarFiles(target);
              // Mobile Home mounts no side pane, so the file entry must also enter Chat.
              mobile.navigateToChat();
            }
          : handleOpenSidebarFiles
      }
      onSelectTask={handleSelectTaskInChat}
      onStartDraftInWorkspace={handleStartDraftInWorkspaceInChat}
      onOpenBrowserUrl={handleOpenBrowserUrl}
      fileTreeOpenRequest={fileTreeOpenRequest}
      onCreateTask={handleCreateTaskInChat}
      onCreateConversationTask={onCreateConversationTask ?? handleCreateTaskInChat}
      onCreateConversationTaskOnSource={onCreateConversationTaskOnSource}
      onOpenFolderFromWorkspaceMenu={onOpenFolderFromWorkspaceMenu}
      onOpenRemoteWorkspace={onOpenRemoteWorkspace}
      webRemoteControlWorkspaceSwitcher={webRemoteControlWorkspaceSwitcher}
      theme={theme}
      onConnectRemote={onConnectRemote}
      onSelectRemoteProject={onSelectRemoteProject}
      onCancelRemoteProject={onCancelRemoteProject}
      onReconnectRemoteWorkspace={onReconnectRemoteWorkspace}
      reconnectingRemoteWorkspaceKeys={reconnectingRemoteWorkspaceKeys}
      remoteWorkspaceRecoveryByWorkspaceKey={remoteWorkspaceRecoveryByWorkspaceKey}
      remoteWorkspaceErrorByWorkspaceKey={remoteWorkspaceErrorByWorkspaceKey}
      onLogout={onLogout}
      onLogin={onLogin}
      user={user}
      isDesktop={isDesktop}
      isWebRemoteControl={isWebRemoteControlShell}
      isMacDesktop={isMacDesktop}
      isWindowsDesktop={isWindowsDesktop}
      isSidebarVisible={isSidebarVisible}
      onToggleSidebar={handleToggleSidebar}
      toggleSidebarShortcutLabel={toggleSidebarShortcutLabel}
      canGoBack={canPrimaryNavigationBack}
      canGoForward={canTaskNavForward}
      onGoBack={primaryNavigationBack}
      onGoForward={handleTaskNavForward}
      goBackShortcutLabel={goBackShortcutLabel}
      goForwardShortcutLabel={goForwardShortcutLabel}
      onOpenCommandCenter={handleOpenCommandCenter}
      onOpenAutomations={handleOpenAutomations}
      automationsActive={workspaceMainView === "automations"}
      onOpenPluginStore={handleOpenPluginStore}
      pluginStoreActive={workspaceMainView === "plugin-store"}
      navPrimarySlot={navPrimarySlot}
      // Desktop has no mobile navigation action; an inline wrapper once let the right-side toggle pierce the sidebar memo, re-rendering every project.
      onWebRemoteTaskOpen={
        mobile
          ? (event) => {
              handleWebRemoteTaskOpen(event);
              // Cross-workspace navigation happens only after the target Root consumes the chat intent; the old conversation must not be shown early.
              if (!event.crossWorkspace) mobile.navigateToChat();
            }
          : handleWebRemoteTaskOpen
      }
      onWebRemoteTaskSwitchingChange={
        mobile
          ? (switching) => {
              handleWebRemoteTaskSwitchingChange(switching);
              mobile.setSwitching(switching);
            }
          : handleWebRemoteTaskSwitchingChange
      }
    />
  );

  // Breakpoint switching once unmounted the viewing Reporter, faking a leave-and-return and clearing the manual unread.
  // The same Shell holds viewing and mobile navigation, replacing only layout content; a real Home/background still revokes viewing immediately.
  const renderRemoteShell = (wideContent: ReactNode) =>
    webRemoteControlWorkspaceSwitcher ? (
      <WebRemoteControlMobileShell
        isMobileViewport={isWebRemoteControlMobileViewport}
        taskViewEnabled={
          isWorkspaceVisible && workspaceMainView === "chat" && !isWebRemoteControlTaskSwitching
        }
        activeTaskId={activeTaskId}
        activeWorkspaceIdentity={workspaceIdentity}
        activeWorkspacePath={workspaceAbsPath}
        initialNavigationIntent={initialWebRemoteControlMobileNavigationIntent}
        webRemoteControlTerminalTransportState={webRemoteControlTerminalTransportState}
        isSidePaneOpen={isSidePaneOpen}
        onCloseSidePane={isSidePaneOpen ? handleToggleSidePane : undefined}
        renderTaskHome={renderWorkspaceSidebar}
        switcher={webRemoteControlWorkspaceSwitcher}
        renderChatHeader={() =>
          shouldRenderWorkspaceHeader ? (
            <ScopedErrorBoundary
              scope="workspace-header"
              resetKeys={workspaceOnlyResetKeys}
              variant="compact"
              className="border-b"
            >
              <WorkspaceHeader
                variant={activeTaskId === null ? "draft" : "task"}
                draftDropTargetController={
                  activeTaskId === null ? draftHeaderDropTargetController : undefined
                }
                readOnlyReason={workspaceReadOnlyReason}
                workspaceAbsPath={workspaceAbsPath}
                remoteSessionId={workspaceRemoteSessionId}
                workspaceIdentity={workspaceIdentity}
                remoteTarget={workspaceRemoteTarget}
                localWorkspacePath={workspaceLocalPathForRemoteMcpSync}
                projectName={projectName}
                activeTaskTitle={activeTaskTitle}
                activeTaskChangeSummary={activeTaskChangeSummary}
                hasUpdateReady={hasUpdateStatusButton}
                activeTaskId={activeTaskId}
                user={user}
                activeTraceId={activeTraceId}
                activeSessionId={activeSessionId}
                activeTaskProvider={activeTaskProvider}
                resolvedActiveTaskMeta={resolvedActiveTaskMeta}
                sessionLogPath={taskSessionFile.path}
                nativeSessionLogProvider={taskNativeSessionLogFile.provider}
                nativeSessionLogPath={taskNativeSessionLogFile.path}
                nativeSessionLogExists={taskNativeSessionLogFile.exists}
                nativeSessionLogLoading={taskNativeSessionLogFile.loading}
                providerWorkspaceConfigPath={providerConfigFile.path}
                providerWorkspaceConfigExists={providerConfigFile.exists}
                providerWorkspaceConfigLoading={providerConfigFile.loading}
                workspaceHeaderState={workspaceShellSparkState}
                gitSummary={gitState.summary}
                gitDirtyFileCount={gitDirtyFileCount}
                isMacDesktop={isMacDesktop}
                isMacFullscreen={isMacFullscreen}
                isWindowsDesktop={isWindowsDesktop}
                isWebRemoteControl={isWebRemoteControlShell}
                windowsWindowControlsRightPaddingPx={windowsWindowControlsRightPaddingPx}
                isDesktop={isDesktop}
                simplifyForNarrowRemote
                isSidebarVisible={isSidebarVisible || compactLeftGroup}
                isTerminalOpen={isTerminalOpen}
                isSidePaneOpen={isSidePaneOpen}
                onRefreshGit={handleRefreshGit}
                onToggleTerminal={handleToggleTerminal}
                onToggleBrowser={handleToggleBrowser}
                onToggleSidePane={handleToggleSidePane}
                toggleSidePaneShortcutLabel={toggleSidePaneShortcutLabel}
                onReloadSession={handleReloadSession}
                reloadSessionDisabled={workspaceSessionActionDisabled}
                reloadSessionPending={reloadSessionPending}
                onCreateTask={handleCreateTaskInChat}
                onOpenWorkspace={onOpenWorkspace}
                allowOpenWorkspace={allowOpenWorkspace}
              />
            </ScopedErrorBoundary>
          ) : null
        }
        chatOverlay={workspaceMainView === "chat" ? renderChatFindDialog() : undefined}
        chatContent={
          workspaceMainView === "automations" && !isWebRemoteControlShell ? (
            <main
              id={AUTOMATIONS_TOAST_ANCHOR_ID}
              className="flex h-full min-h-0 flex-1 flex-col bg-background"
            >
              <AutomationsMainBreadcrumbFrame
                isDesktop={Boolean(isDesktop)}
                sectionLabel={intl.formatMessage({
                  id: "settings.automations.title",
                })}
                ariaLabel={intl.formatMessage({
                  id: "automations.breadcrumbLabel",
                })}
              >
                <div
                  // Fix reason: different Automations tabs have different content heights, and a scrollbar appearing/disappearing changes the
                  // available width of the mx-auto content column, making the whole page bounce left and right; a reserved stable slot keeps the centering baseline unchanged.
                  className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]"
                >
                  <ScopedErrorBoundary
                    scope="automations-main"
                    resetKeys={workspaceOnlyResetKeys}
                    variant="panel"
                    className="min-h-full"
                  >
                    <div className="mx-auto flex w-full max-w-5xl flex-col px-4 py-4 md:px-6 md:py-6">
                      <AutomationsSection
                        workspacePath={workspaceAbsPath}
                        workspaceIdentity={workspaceIdentity}
                        onCreateViaChat={handleCreateAutomationInChat}
                        onNavigateToLaunchedRun={handleNavigateToLaunchedRun}
                        onOpenWorkflowRun={handleOpenSavedWorkflowRun}
                        onOpenWorkflowArtifact={handleOpenSavedWorkflowArtifact}
                        openAutomationId={openAutomationId}
                        openAutomationTab={openAutomationTab}
                        onOpenAutomationConsumed={onOpenAutomationConsumed}
                        openWorkflow={openWorkflow}
                        onOpenWorkflowConsumed={onOpenWorkflowConsumed}
                        onOpenSession={({ sessionId, workspacePath, workspaceIdentity }) =>
                          handleSelectTaskInChat(workspacePath, sessionId, workspaceIdentity)
                        }
                      />
                    </div>
                  </ScopedErrorBoundary>
                </div>
              </AutomationsMainBreadcrumbFrame>
            </main>
          ) : workspaceMainView === "plugin-store" && !isWebRemoteControlShell ? (
            <main className="flex h-full min-h-0 flex-1 flex-col bg-background">
              <AutomationsMainBreadcrumbFrame
                isDesktop={Boolean(isDesktop)}
                sectionLabel={intl.formatMessage({
                  id: "workspace.openPluginsSettings",
                })}
                ariaLabel={intl.formatMessage({
                  id: "settings.breadcrumbLabel",
                })}
              >
                <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
                  <div className="mx-auto flex w-full max-w-4xl flex-col px-4 py-4 md:px-6 md:py-6">
                    <PluginStorePage
                      isDesktop={isDesktop}
                      isMacDesktop={isMacDesktop}
                      isWindowsDesktop={isWindowsDesktop}
                      isWebRemoteControl={isWebRemoteControlShell}
                      key={`plugin-store:${pluginStoreOpenVersion}`}
                      workspacePath={workspaceAbsPath}
                      workspaceIdentity={workspaceIdentity}
                      // Bug root cause: the standalone plugin page once bypassed the wrapper callback that switches back to the chat page, so although the task was created,
                      // the view stayed on the plugin details and users saw "try it now" and example Prompt clicks do nothing.
                      onCreateTask={handleCreateTaskInChat}
                      onOpenDraftUi={handleOpenDraftPluginUi}
                      sessionId={activeTaskId}
                      remoteSessionId={workspaceRemoteSessionId}
                    />
                  </div>
                </div>
              </AutomationsMainBreadcrumbFrame>
            </main>
          ) : (
            <div className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col">
              {/* Bugfix: the middle layer of the phone remote-control chat page must keep providing the flex height chain.
                A plain block with only h-full would break the flex-1 of ChatView, so the empty draft state would stick to the top and internal scrolling would be clipped by the outer layer. */}
              <ScopedErrorBoundary
                scope="workspace-chat"
                resetKeys={workspaceDraftResetKeys}
                variant="panel"
                className="h-full"
              >
                {/* Bugfix (2026-07-05, M3 acceptance): same as the desktop layout - bind to activeTaskId rather than the meta-derived
                  activeSessionId, to avoid a newly created v4 session staying in draft because the meta cache has not refreshed. */}
                {/* Root cause of the bug: the plan details feature wired the callback only to the desktop V4WorkspaceChatArea, so the phone card
                  showed the button but could not open the drawer; both ends must reuse the same renderer Side Pane entry. */}
                <V4ChatPane
                  allowEscapeStopOutsidePane={
                    isWorkspaceVisible && !isSidePaneOpen && !isSidePaneVisible
                  }
                  readOnly={Boolean(workspaceReadOnlyReason)}
                  readOnlyReason={workspaceReadOnlyReason}
                  workspacePath={workspaceAbsPath}
                  workspaceIdentity={workspaceIdentity}
                  isDesktop={isDesktop === true}
                  compactForRemoteControl={isWebRemoteControlShell}
                  sessionId={activeTaskId}
                  provider={activeTaskProvider ?? undefined}
                  onSessionCreated={handleV4SessionCreated}
                  onSessionDeleted={handleV4SessionDeleted}
                  draftComposerHeader={draftComposerHeader}
                  gitSummary={gitState.summary}
                  gitDirtyFileCount={gitDirtyFileCount}
                  gitWorktreeReviewSourceId={gitWorktreeReviewSourceId}
                  gitWorktreeChangeSummary={gitWorktreeChangeSummary}
                  activeTaskChangeSummary={activeTaskChangeSummary}
                  onRefreshGit={handleRefreshGit}
                  onOpenGitReview={handleOpenGitReview}
                  onOpenBrowserUrl={handleOpenBrowserUrl}
                  onOpenAutomationsMain={handleOpenAutomations}
                  onOpenCodeViewer={handleOpenCodeViewer}
                  onAutoOpenAssistantPptx={
                    isDesktop && !isWebRemoteControlShell ? handleAutoOpenAssistantPptx : undefined
                  }
                  onOpenFileLink={handleOpenMarkdownFileLink}
                  onOpenBackgroundBash={handleOpenBackgroundBash}
                  onOpenSubagentSession={handleOpenSubagentSession}
                  onOpenSubagentDirectory={handleOpenSubagentDirectory}
                  onSyncSubagentSessionTabs={handleSyncSubagentSessionTabs}
                  onOpenPlanDetail={handleOpenPlanDetail}
                  onOpenWorkflowRun={handleOpenWorkflowRun}
                  onOpenWorkflowArtifact={handleOpenWorkflowArtifact}
                  onOpenWorkflowRunDirectory={handleOpenWorkflowRunDirectory}
                  onOpenWorkflowActorSession={handleOpenWorkflowActorSession}
                  onOpenWorkflowWorkspace={handleOpenWorkflowWorkspace}
                  conversationFindQuery={conversationFindQuery}
                  conversationFindActiveIndex={conversationFindActiveIndex}
                  conversationFindNavigationRequestId={conversationFindNavigationRequestId}
                  onConversationFindMatchStateChange={onConversationFindMatchStateChange}
                  searchResultHighlightRequest={activeSearchResultHighlightRequest}
                  onSearchResultHighlightDone={onSearchResultHighlightDone}
                />
              </ScopedErrorBoundary>
            </div>
          )
        }
        sidePaneContent={renderSidePanePanel({ mobileOverlay: true })}
      >
        {wideContent}
      </WebRemoteControlMobileShell>
    ) : (
      wideContent
    );

  // One render function so the icon group can live either over the page (default) or INSIDE the floating sidebar panel
  // (merged top row): inside, it shares the sidebar's wrapper and its single slide transform, so icons and body move as one layer.
  const renderDesktopTopOverlay = () => (
    <ScopedErrorBoundary
      scope="desktop-top-overlay"
      resetKeys={workspaceSidebarVisibilityResetKeys}
      variant="silent"
    >
      <DesktopTopOverlay
        newTaskDisabledReason={workspaceReadOnlyReason}
        workspaceAbsPath={workspaceAbsPath}
        isMacDesktop={isMacDesktop}
        isMacFullscreen={isMacFullscreen}
        macWindowControlsLeftPaddingPx={macWindowControlsLeftPaddingPx}
        windowsWindowControlsRightPaddingPx={windowsWindowControlsRightPaddingPx}
        isWindowsDesktop={isWindowsDesktop}
        isDesktop={isDesktop}
        isSidebarVisible={isSidebarVisible}
        compactLeftGroup={compactLeftGroup}
        sidebarFloatingRevealed={isSidebarFloatingRevealed}
        sidebarAutoHide={sidebarAutoHideActive}
        onToggleSidebarAutoHide={onToggleSidebarAutoHide}
        onSidebarToggleHover={
          sidebarAutoHideActive && !isSidebarVisible ? handleSidebarStripEnter : undefined
        }
        onSidebarToggleHoverLeave={
          sidebarAutoHideActive && !isSidebarVisible ? handleSidebarTriggerLeave : undefined
        }
        updateReadyVersion={updateReadyVersion}
        updateState={updateState}
        toggleSidebarShortcutLabel={toggleSidebarShortcutLabel}
        newTaskShortcutLabel={newTaskShortcutLabel}
        goBackShortcutLabel={goBackShortcutLabel}
        goForwardShortcutLabel={goForwardShortcutLabel}
        canTaskNavBack={canPrimaryNavigationBack}
        canTaskNavForward={canTaskNavForward}
        canGoBack={canGoBack}
        canGoForward={canGoForward}
        showNewTaskButton={showTopOverlayNewTaskButton}
        appLogoUrl={appLogoUrl}
        platform={platform}
        onToggleSidebar={handleToggleSidebar}
        onCreateTask={handleCreateTaskInChat}
        onGoBack={primaryNavigationBack}
        onGoForward={handleTaskNavForward}
        hideTaskNavigationButtons={simplifyHeaderForNarrowRemote}
      />
    </ScopedErrorBoundary>
  );

  // v76: one render function so the header can live either inside the card (default) or ABOVE the card as the
  // frame bar (Windows auto-hide). boundaryClassName carries the bottom border only when the header sits inside
  // the card; in frame position a border line would cut the frame at the bar/card junction.
  const renderDesktopWorkspaceHeader = (boundaryClassName: string) =>
    shouldRenderWorkspaceHeader && !isFullView ? (
      <ScopedErrorBoundary
        scope="workspace-header"
        resetKeys={workspaceOnlyResetKeys}
        variant="compact"
        className={boundaryClassName}
      >
        <WorkspaceHeader
          reserveWindowControls={!isSidePaneVisible}
          dragSuppressed={sidebarAutoHideActive && !isSidebarVisible && sidebarHoverRevealed}
          variant={activeTaskId === null ? "draft" : "task"}
          draftDropTargetController={
            activeTaskId === null ? draftHeaderDropTargetController : undefined
          }
          readOnlyReason={workspaceReadOnlyReason}
          workspaceAbsPath={workspaceAbsPath}
          remoteSessionId={workspaceRemoteSessionId}
          workspaceIdentity={workspaceIdentity}
          remoteTarget={workspaceRemoteTarget}
          localWorkspacePath={workspaceLocalPathForRemoteMcpSync}
          projectName={projectName}
          activeTaskTitle={activeTaskTitle}
          activeTaskChangeSummary={activeTaskChangeSummary}
          hasUpdateReady={hasUpdateStatusButton}
          activeTaskId={activeTaskId}
          user={user}
          activeTraceId={activeTraceId}
          activeSessionId={activeSessionId}
          activeTaskProvider={activeTaskProvider}
          resolvedActiveTaskMeta={resolvedActiveTaskMeta}
          sessionLogPath={taskSessionFile.path}
          nativeSessionLogProvider={taskNativeSessionLogFile.provider}
          nativeSessionLogPath={taskNativeSessionLogFile.path}
          nativeSessionLogExists={taskNativeSessionLogFile.exists}
          nativeSessionLogLoading={taskNativeSessionLogFile.loading}
          providerWorkspaceConfigPath={providerConfigFile.path}
          providerWorkspaceConfigExists={providerConfigFile.exists}
          providerWorkspaceConfigLoading={providerConfigFile.loading}
          workspaceHeaderState={workspaceShellSparkState}
          gitSummary={gitState.summary}
          gitDirtyFileCount={gitDirtyFileCount}
          isMacDesktop={isMacDesktop}
          isMacFullscreen={isMacFullscreen}
          isWindowsDesktop={isWindowsDesktop}
          isWebRemoteControl={isWebRemoteControlShell}
          windowsWindowControlsRightPaddingPx={windowsWindowControlsRightPaddingPx}
          isDesktop={isDesktop}
          simplifyForNarrowRemote={simplifyHeaderForNarrowRemote}
          isSidebarVisible={isSidebarVisible || compactLeftGroup}
          isTerminalOpen={isTerminalOpen}
          isSidePaneOpen={isSidePaneOpen}
          onRefreshGit={handleRefreshGit}
          onToggleTerminal={handleToggleTerminal}
          onToggleBrowser={handleToggleBrowser}
          onToggleSidePane={handleToggleSidePane}
          toggleSidePaneShortcutLabel={toggleSidePaneShortcutLabel}
          onReloadSession={handleReloadSession}
          reloadSessionDisabled={workspaceSessionActionDisabled}
          reloadSessionPending={reloadSessionPending}
          onCreateTask={handleCreateTaskInChat}
          onOpenWorkspace={onOpenWorkspace}
          allowOpenWorkspace={allowOpenWorkspace}
        />
      </ScopedErrorBoundary>
    ) : null;

  const wideContent = (
    // The completion card's two shell-level landings (docs/dynamic-workflow/transcript-and-notifications.md "Saving the
    // run, and running it again"): the chip opens the hub page, and "run again" switches to the new session after launch. Only the desktop
    // branch is wrapped - the mobile remote-control shell does not offer the hub to begin with; there the chip is plain text.
    <SavedWorkflowHubProvider
      openWorkflow={handleOpenSavedWorkflowInHub}
      navigateToRun={handleNavigateToLaunchedRun}
    >
      <div
        ref={workspaceShellRef}
        data-workspace-shell="true"
        style={workspaceShellSplitStyle}
        className={cn(
          "relative flex h-full min-h-0 w-full overflow-hidden [anchor-scope:--sidebar-task-list-divider]",
          // v23: the frame colour. Gutters around the content card (8px each side) showed the plain page
          // background, the same colour as the card, so the frame and card edge were invisible in v22.
          isWindowsDesktop && "bg-[var(--spark-frame-color)]",
          // Fix reason: on native window resize, the outer react-resizable-panels wrote every frame
          // into the layout store, dragging sidebar tooltip/menu subtrees through repeated commits. Changed to a
          // CSS-variable-driven dedicated split: ordinary window resizes go through browser layout only and never trigger React state.
          isWebRemoteControlShell && "max-md:flex-col",
        )}
      >
        {sidebarAutoHideActive && !isSidebarVisible ? (
          // Zen-style hover zone: a thin invisible strip at the window's left edge.
          // Touching it slides the floating sidebar out; it never shifts content.
          // 12px, not 6px: the packaged Windows/Linux window is frameless, and Chromium
          // owns the first ~4-8px inside each edge as a non-client resize zone that never
          // delivers pointer events to the renderer. A 6px strip can sit entirely inside
          // that zone (dead hover); 12px keeps real client pixels reachable.
          <div
            aria-hidden="true"
            data-sidebar-autohide-strip="true"
            onPointerEnter={handleSidebarStripEnter}
            onPointerLeave={handleSidebarTriggerLeave}
            className="absolute left-0 top-0 bottom-0 z-30 w-3 bg-transparent"
          />
        ) : null}
        <div
          ref={workspaceSidebarPanelElementRef}
          data-panel=""
          data-workspace-sidebar-panel="true"
          data-spark-float={sidebarAutoHideActive && isWindowsDesktop ? "win" : undefined}
          data-spark-frame-sidebar={isWindowsDesktop ? "true" : undefined}
          id="sidebar"
          onPointerEnter={sidebarAutoHideActive ? cancelSidebarAutoHideHide : undefined}
          onPointerLeave={sidebarAutoHideActive ? scheduleSidebarAutoHideHide : undefined}
          className={cn(
            sidebarAutoHideActive
              ? cn(
                  "absolute left-0 top-0 bottom-0 z-40 [&]:data-[spark-float=win]:left-2 [&]:data-[spark-float=win]:top-2 [&]:data-[spark-float=win]:bottom-2 w-[var(--workspace-sidebar-width)] max-w-[50%] flex-none overflow-hidden transition-[transform,opacity] motion-reduce:transition-none",
                  // v35: the revealed sidebar is a separate floating page (Zen look): own surface, rounded corners, soft shadow.
                  isWindowsDesktop
                    ? "rounded-xl border border-[color-mix(in_oklab,var(--spark-sidebar-ink)_14%,transparent)] bg-[var(--spark-floating-sidebar-bg)]"
                    : "bg-sidebar",
                  isSidebarFloatingRevealed
                    ? // Zen reveal: translate 0.25s, ease-out curve with a slight overshoot (about 1.011) before settling; fades in with it.
                      cn(
                        "translate-x-0 opacity-100 duration-[250ms] ease-[cubic-bezier(0.22,1,0.36,1.03)]",
                        isWindowsDesktop
                          ? "shadow-[0_14px_44px_rgba(0,0,0,0.30),0_2px_10px_rgba(0,0,0,0.14)]"
                          : "shadow-2xl",
                      )
                    : // Zen hide: 0.15s ease. Fully off-screen and faded (v29: the collapsed sliver must not paint over the left frame gutter).
                      "pointer-events-none -translate-x-[calc(100%+12px)] opacity-0 duration-150 ease-[ease] !bg-transparent !border-transparent [&>aside]:invisible",
                )
              : cn(
                  "w-[var(--workspace-sidebar-panel-width)] max-w-[50%] flex-none overflow-hidden duration-200 ease-out transition-[width,opacity] data-[workspace-sidebar-resizing=true]:transition-opacity motion-reduce:transition-none",
                  // Bugfix: a performance optimization once removed the expand/collapse width transition, making the sidebar snap.
                  // The original animation is restored; dragging still follows the pointer directly, without turning pointer movement into a delayed size transition.
                  isWebRemoteControlShell &&
                    cn(
                      // Bugfix: Web remote control in a mobile browser still reused the desktop horizontal shell;
                      // a 264px sidebar + 320px content area exceeds the viewport width outright, leaving the page scrollable only horizontally.
                      // Here only the remote-control mode's small-screen breakpoint stacks the main layout vertically; desktop keeps the original split.
                      // Interaction fix: remote-control mobile now controls the top height via a button dragging WorkspaceHeader's bottom border;
                      // a CSS variable syncs the height here, avoiding unmounting navigation content or interrupting task list state while dragging.
                      renderWebRemoteNavigationPanel
                        ? "max-md:!h-[var(--web-remote-navigation-height)] max-md:!min-h-0 max-md:!w-full max-md:!max-w-none max-md:!flex-none max-md:!basis-auto max-md:border-b max-md:border-border max-md:bg-sidebar"
                        : "max-md:!h-0 max-md:!min-h-0 max-md:!w-full max-md:!max-w-none max-md:!flex-none max-md:!basis-0 max-md:!border-b-0",
                    ),
                  isSidebarPanelVisible ? "opacity-100" : "pointer-events-none opacity-0",
                ),
          )}
        >
          {compactLeftGroup ? renderDesktopTopOverlay() : null}
          {/* Bugfix: when the remote-control top navigation is collapsed, the component stays mounted, so the whole sidebar does not reload after expanding. */}
          <aside
            id={isWebRemoteControlShell ? "web-remote-control-navigation-panel" : undefined}
            ref={sidebarContainerRef}
            className={cn(
              "h-full overflow-hidden select-none",
              isWebRemoteControlShell && "max-md:min-h-0 max-md:flex-1",
              !renderWebRemoteNavigationPanel && "max-md:hidden",
            )}
            aria-hidden={
              sidebarAutoHideActive
                ? !isSidebarFloatingRevealed
                : !isSidebarPanelVisible || !renderWebRemoteNavigationPanel
            }
          >
            <ScopedErrorBoundary
              scope="workspace-sidebar"
              resetKeys={workspaceOnlyResetKeys}
              variant="panel"
              className="h-full"
            >
              <V4SplitPaneEntryProvider
                enabled={!isWebRemoteControlShell && !isWebRemoteControlMobileViewport}
                openBeside={handleOpenSessionBeside}
              >
                <WorkflowRunOpenProvider onOpenRun={handleOpenSidebarWorkflowRun}>
                  {renderWorkspaceSidebar()}
                </WorkflowRunOpenProvider>
              </V4SplitPaneEntryProvider>
            </ScopedErrorBoundary>
          </aside>
        </div>

        {!sidebarAutoHideActive && isSidebarPanelVisible && renderWebRemoteNavigationPanel ? (
          <div
            role="separator"
            tabIndex={0}
            aria-controls="sidebar"
            aria-label={workspaceSidebarResizeLabel}
            aria-orientation="vertical"
            aria-valuemin={WORKSPACE_SIDEBAR_MIN_WIDTH_PX}
            aria-valuenow={Math.round(workspaceSidebarPanelWidthPx)}
            data-testid="resizable-handle"
            onKeyDown={handleWorkspaceSidebarResizeKeyDown}
            onPointerCancel={(event) => finishWorkspaceSidebarResize(event, true)}
            onPointerDown={handleWorkspaceSidebarResizeStart}
            onPointerMove={handleWorkspaceSidebarResizeMove}
            onPointerUp={(event) => finishWorkspaceSidebarResize(event)}
            className={cn(
              "group/handle relative z-10 flex h-full w-1 shrink-0 touch-none cursor-ew-resize items-center justify-center bg-transparent outline-none [app-region:no-drag] focus:outline-none focus-visible:ring-0",
              "after:pointer-events-none after:absolute after:rounded-full after:bg-foreground-subtlest/50 platform-mac-desktop:after:bg-resize-handle platform-windows-desktop:after:bg-resize-handle platform-linux-desktop:after:bg-resize-handle after:opacity-0 after:transition-opacity after:content-[''] after:inset-y-[var(--workspace-panel-radius)] after:w-0.5",
              "hover:after:opacity-100 data-[separator=hover]:after:opacity-100 data-[separator=active]:after:opacity-100 focus-visible:after:opacity-100 [[data-workspace-sidebar-resizing=true]_&]:after:opacity-100",
              hasDesktopPanelInset && "after:inset-y-[var(--workspace-resize-handle-inset)]",
              isWebRemoteControlShell && "max-md:hidden",
            )}
          />
        ) : null}
        {isSidebarPanelVisible && renderWebRemoteNavigationPanel ? (
          // Reason: the sidebar's overflow clips the horizontal line's end; the extended decoration sits in the shared layout container without changing the drag hit area.
          <span
            aria-hidden="true"
            data-sidebar-divider-extension="true"
            className={cn(
              "pointer-events-none absolute h-px w-1 bg-border/50 [left:anchor(--sidebar-task-list-divider_right,-4px)] [top:anchor(--sidebar-task-list-divider_top,-1px)]",
              isWebRemoteControlShell && "max-md:hidden",
            )}
          />
        ) : null}
        {/* Right main workspace: header above, below it the conversation + terminal on the left, and the shared browser/code-viewer slot on the right */}
        <div
          data-panel=""
          id="content"
          className={cn(
            "flex min-w-[320px] flex-1 flex-col",
            // Auto-hide leaves the docked sidebar out of the flex flow, so the left
            // outer gap would collapse and the content card would sit flush against the
            // window edge. Give the card the same left inset the other sides already
            // have (Zen floating-card look); the floating sidebar overlays the gap.
            hasDesktopPanelInset
              ? sidebarAutoHideActive
                ? isWindowsDesktop
                  ? "px-2 pb-2"
                  : "px-1 pb-1"
                : isWindowsDesktop
                  ? "pr-2 pb-2"
                  : "pr-1 pb-1"
              : "p-0",
            isWebRemoteControlShell &&
              "max-md:!w-full max-md:!min-w-0 max-md:!flex-1 max-md:!basis-0",
          )}
        >
          {
            hasDesktopPanelInset && (
              <div
                data-top-spacer-region={topSpacerNoDrag ? "no-drag" : "drag"}
                // v12: with the auto-hide top bar this grey strip must NOT be a window-drag region. Electron
                // swallows every pointer event over a drag region, so the top bar never saw the pointer on the grey
                // bezel and only reacted at the very window edge. No-drag lets the 32px trigger zone work here too.
                className={cn("w-full", topBarAutoHideActive && (isWindowsDesktop ? "bg-[var(--spark-frame-color)]" : "bg-background-win-alt"), topSpacerNoDrag ? "[app-region:no-drag]" : "[app-region:drag]", topBarAutoHideActive ? "h-0" : isWindowsDesktop ? "h-2" : "h-1")}
              />
            ) /* Fix the issue where the macOS top window control buttons were covered by the header and unclickable */
          }
          {/* v76: on Windows the auto-hide bar is a region of the frame background above the card; the card's own rounded top corners sit against the frame colour below it. */}
          {windowsFrameTopBar ? renderDesktopWorkspaceHeader("") : null}
          <ResizablePanelGroup
            layoutId="workspace-body-layout"
            panelIds={WORKSPACE_BODY_PANEL_IDS}
            className={cn(
              "min-h-0 flex-1",
              isWebRemoteControlShell && "max-md:!flex-col",
              // Full view: the panel frame fills the whole row with Group as positioning container, and conversation content is fixed-positioned by its host.
              // Fix reason: CSS once flexed the conversation column to 0, but react-resizable-panels takes the sum of panel offsetWidths
              // as the group size; expanding a panel from collapsed, both were 0, resize produced NaN, and the panel stayed collapsed forever.
              // Here the library-managed flex is untouched, and the saved panel share is not written either.
              isFullView && "relative",
            )}
          >
            <ResizablePanel
              id="conversation-column"
              // The conversation column yields to browser and preview: bounded by a width that still fits the input box, not locked to a window proportion (11-11 user feedback: 35% would not drag)
              minSize={isWebRemoteControlShell ? "0px" : "360px"}
              defaultSize={isSidePaneVisible ? "52%" : undefined}
              className={
                isWebRemoteControlShell
                  ? "max-md:!w-full max-md:!min-w-0 max-md:!flex-1 max-md:!basis-0"
                  : undefined
              }
            >
              <SidePaneFullViewConversationHost
                mode={fullViewMode}
                floating={activeFullView?.floating ?? "collapsed"}
                anchor={floatingAnchor}
                slotElement={fullViewSlotElement}
                onFloatingChange={handleFullViewFloatingChange}
                onAnchorChange={handleFloatingAnchorChange}
                onOpenConversation={handleOpenFullViewConversation}
              >
                <ResizablePanelGroup
                  orientation="vertical"
                  layoutId="workspace-conversation-column-layout"
                  panelIds={WORKSPACE_CONVERSATION_PANEL_IDS}
                  className="h-full min-h-0"
                >
                  <ResizablePanel
                    id="conversation"
                    elementRef={conversationPanelElementRef}
                    minSize="35%"
                  >
                    <section
                      data-workspace-conversation-frame="true"
                      className={cn(
                        "relative flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background",
                        isSidePaneVisible
                          ? "rounded-[var(--workspace-panel-radius)] border border-border"
                          : resolveWorkspaceShellWindowChromeClass({
                              isMacDesktop,
                              isWindowsDesktop,
                              isLinuxDesktop,
                              macOSMajorVersion: desktopWindowChromeState?.macOSMajorVersion,
                              isWindowsMaximized: desktopWindowChromeState?.isMaximized ?? false,
                              supportsNativeRoundedCorners:
                                desktopWindowChromeState?.supportsNativeRoundedCorners ?? null,
                            }),
                        isTerminalVisible && "rounded-b-[var(--workspace-panel-radius)] border-b",
                        "border-[0.5px]",
                        // Spark Zen bezel: no visible card border on Windows; the frame colour and shadow draw the edge.
                        isWindowsDesktop && "border-transparent",
                        !isFullView && (isWindowsDesktop ? "shadow-[0_2px_14px_rgba(0,0,0,0.45)]" : "shadow-xs"),
                        isWebRemoteControlShell &&
                          "max-md:rounded-none max-md:border-x-0 max-md:border-b-0",
                        // In full view the panel frame or floating frame carries border and rounding; the conversation frame no longer stacks another layer.
                        isFullView && "rounded-none border-0",
                      )}
                    >
                      {!windowsFrameTopBar ? renderDesktopWorkspaceHeader("border-b") : null}
                      {isWebRemoteControlShell ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="icon-md"
                          data-web-remote-navigation-resize-handle="true"
                          className={cn(
                            "absolute left-1/2 z-30 hidden -translate-x-1/2 -translate-y-1/2 touch-none cursor-ns-resize border-border bg-surface text-foreground-subtle shadow-sm hover:bg-surface-hover hover:text-foreground max-md:inline-flex [app-region:no-drag]",
                            shouldRenderWorkspaceHeader ? "top-12" : "top-0",
                            isWebRemoteControlNavigationDragging &&
                              "border-border-hover bg-surface-hover text-foreground",
                          )}
                          aria-expanded={!isWebRemoteControlNavigationCollapsed}
                          aria-controls="web-remote-control-navigation-panel"
                          aria-label={intl.formatMessage({
                            id: isWebRemoteControlNavigationCollapsed
                              ? "webRemoteControl.expandNavigation"
                              : "webRemoteControl.collapseNavigation",
                          })}
                          onPointerDown={handleWebRemoteNavigationResizeStart}
                          onPointerMove={handleWebRemoteNavigationResizeMove}
                          onPointerUp={(event) => {
                            finishWebRemoteNavigationResize(event);
                          }}
                          onPointerCancel={(event) => {
                            finishWebRemoteNavigationResize(event, true);
                          }}
                          onClick={handleWebRemoteNavigationHandleClick}
                        >
                          <GripHorizontal className="size-4" />
                        </Button>
                      ) : null}
                      <div className="min-h-0 flex-1 overflow-hidden">
                        {workspaceMainView === "automations" && !isWebRemoteControlShell ? (
                          <main
                            id={AUTOMATIONS_TOAST_ANCHOR_ID}
                            className="flex h-full min-h-0 flex-1 flex-col bg-background"
                          >
                            <AutomationsMainBreadcrumbFrame
                              isDesktop={Boolean(isDesktop)}
                              sectionLabel={intl.formatMessage({
                                id: "settings.automations.title",
                              })}
                              ariaLabel={intl.formatMessage({
                                id: "automations.breadcrumbLabel",
                              })}
                            >
                              <div
                                // Fix reason: different Automations tabs have different content heights, and a scrollbar appearing/disappearing changes the
                                // available width of the mx-auto content column, making the whole page bounce left and right; a reserved stable slot keeps the centering baseline unchanged.
                                className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]"
                              >
                                <ScopedErrorBoundary
                                  scope="automations-main"
                                  resetKeys={workspaceOnlyResetKeys}
                                  variant="panel"
                                  className="min-h-full"
                                >
                                  <div className="mx-auto flex w-full max-w-5xl flex-col px-4 py-4 md:px-6 md:py-6">
                                    <AutomationsSection
                                      workspacePath={workspaceAbsPath}
                                      workspaceIdentity={workspaceIdentity}
                                      onCreateViaChat={handleCreateAutomationInChat}
                                      onNavigateToLaunchedRun={handleNavigateToLaunchedRun}
                                      onOpenWorkflowRun={handleOpenSavedWorkflowRun}
                                      onOpenWorkflowArtifact={handleOpenSavedWorkflowArtifact}
                                      openAutomationId={openAutomationId}
                                      openAutomationTab={openAutomationTab}
                                      onOpenAutomationConsumed={onOpenAutomationConsumed}
                                      openWorkflow={openWorkflow}
                                      onOpenWorkflowConsumed={onOpenWorkflowConsumed}
                                      onOpenSession={({
                                        sessionId,
                                        workspacePath,
                                        workspaceIdentity,
                                      }) =>
                                        handleSelectTaskInChat(
                                          workspacePath,
                                          sessionId,
                                          workspaceIdentity,
                                        )
                                      }
                                    />
                                  </div>
                                </ScopedErrorBoundary>
                              </div>
                            </AutomationsMainBreadcrumbFrame>
                          </main>
                        ) : workspaceMainView === "plugin-store" && !isWebRemoteControlShell ? (
                          <main className="flex h-full min-h-0 flex-1 flex-col bg-background">
                            <AutomationsMainBreadcrumbFrame
                              isDesktop={Boolean(isDesktop)}
                              sectionLabel={intl.formatMessage({
                                id: "workspace.openPluginsSettings",
                              })}
                              ariaLabel={intl.formatMessage({
                                id: "settings.breadcrumbLabel",
                              })}
                            >
                              <div className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
                                <div className="mx-auto flex w-full max-w-4xl flex-col px-4 py-4 md:px-6 md:py-6">
                                  <PluginStorePage
                                    isDesktop={isDesktop}
                                    isMacDesktop={isMacDesktop}
                                    isWindowsDesktop={isWindowsDesktop}
                                    isWebRemoteControl={isWebRemoteControlShell}
                                    key={`plugin-store:${pluginStoreOpenVersion}`}
                                    workspacePath={workspaceAbsPath}
                                    workspaceIdentity={workspaceIdentity}
                                    onCreateTask={handleCreateTaskInChat}
                                    onOpenDraftUi={handleOpenDraftPluginUi}
                                    sessionId={activeTaskId}
                                    remoteSessionId={workspaceRemoteSessionId}
                                  />
                                </div>
                              </div>
                            </AutomationsMainBreadcrumbFrame>
                          </main>
                        ) : (
                          <main className="relative flex h-full min-h-0 flex-1 flex-col overflow-hidden">
                            {renderChatFindDialog()}
                            <ScopedErrorBoundary
                              scope="workspace-chat"
                              resetKeys={workspaceDraftResetKeys}
                              variant="panel"
                              className="h-full"
                            >
                              {/* Bugfix (2026-07-05, M3 acceptance): the pane binding must use the original selection state activeTaskId,
                                  not the meta-derived activeSessionId - a session just created by v4 createSession
                                  is not in taskListCache/the optimistic cache, and meta resolving to null would leave the pane
                                  stuck in draft forever. Under v4 semantics sessionId ≡ taskId, and meta serves only the Header display.
                                  M5⑤: the desktop main area is upgraded to a split-screen host (Layout/Focus two layers); the primary pane
                                  binding semantics and the testid contract (paneId=workspace-main) are unchanged. */}
                              {handoffCreation ? (
                                <div className="absolute inset-0 z-10 flex flex-col bg-background">
                                  <ManagedWorktreeCreationView creation={handoffCreation} />
                                </div>
                              ) : null}
                              {viewedCreation ? (
                                <ManagedWorktreeCreationView creation={viewedCreation} />
                              ) : (
                                <V4WorkspaceChatArea
                                  allowEscapeStopOutsidePane={
                                    isWorkspaceVisible && !isSidePaneOpen && !isSidePaneVisible
                                  }
                                  readOnly={Boolean(workspaceReadOnlyReason)}
                                  readOnlyReason={workspaceReadOnlyReason}
                                  foregroundEnabled={isWorkspaceVisible}
                                  workspacePath={workspaceAbsPath}
                                  workspaceIdentity={workspaceIdentity}
                                  isDesktop={isDesktop === true}
                                  remoteSessionId={workspaceRemoteSessionId}
                                  compactForRemoteControl={isWebRemoteControlShell}
                                  sessionId={activeTaskId}
                                  activeSelectionSideChatSessionId={
                                    activeSelectionSideChatSessionId
                                  }
                                  provider={activeTaskProvider ?? undefined}
                                  onSessionCreated={handleV4SessionCreated}
                                  onSessionDeleted={handleV4SessionDeleted}
                                  draftComposerHeader={draftComposerHeader}
                                  onPrimaryDraftDropTargetControllerChange={
                                    registerDraftHeaderDropTarget
                                  }
                                  gitSummary={gitState.summary}
                                  gitDirtyFileCount={gitDirtyFileCount}
                                  activeTaskChangeSummary={activeTaskChangeSummary}
                                  gitWorktreeReviewSourceId={gitWorktreeReviewSourceId}
                                  gitWorktreeChangeSummary={gitWorktreeChangeSummary}
                                  onRefreshGit={handleRefreshGit}
                                  onOpenGitReview={handleOpenGitReview}
                                  onPaneActiveSessionChange={handlePaneActiveSessionChange}
                                  onOpenBrowserUrl={handleOpenBrowserUrl}
                                  onOpenAutomationsMain={handleOpenAutomations}
                                  onOpenCodeViewer={handleOpenCodeViewer}
                                  onAutoOpenAssistantPptx={
                                    isDesktop && !isWebRemoteControlShell
                                      ? handleAutoOpenAssistantPptx
                                      : undefined
                                  }
                                  onOpenBackgroundBash={handleOpenBackgroundBash}
                                  onOpenSubagentSession={handleOpenSubagentSession}
                                  onOpenSubagentDirectory={handleOpenSubagentDirectory}
                                  onSyncSubagentSessionTabs={handleSyncSubagentSessionTabs}
                                  onOpenSelectionSideChat={handleOpenSelectionSideChat}
                                  onOpenPlanDetail={handleOpenPlanDetail}
                                  onOpenWorkflowRun={handleOpenWorkflowRun}
                                  onOpenWorkflowArtifact={handleOpenWorkflowArtifact}
                                  onOpenWorkflowRunDirectory={handleOpenWorkflowRunDirectory}
                                  onOpenWorkflowActorSession={handleOpenWorkflowActorSession}
                                  onOpenWorkflowWorkspace={handleOpenWorkflowWorkspace}
                                  onOpenFileLink={handleOpenMarkdownFileLink}
                                  conversationFindQuery={conversationFindQuery}
                                  conversationFindActiveIndex={conversationFindActiveIndex}
                                  conversationFindNavigationRequestId={
                                    conversationFindNavigationRequestId
                                  }
                                  onConversationFindMatchStateChange={
                                    onConversationFindMatchStateChange
                                  }
                                  searchResultHighlightRequest={activeSearchResultHighlightRequest}
                                  onSearchResultHighlightDone={onSearchResultHighlightDone}
                                />
                              )}
                            </ScopedErrorBoundary>
                          </main>
                        )}
                      </div>
                    </section>
                  </ResizablePanel>
                  {isWebRemoteControlShell ||
                  (workspaceMainView !== "automations" && workspaceMainView !== "plugin-store") ? (
                    <AnimatedTerminalPanel
                      frameClassName={cn(
                        isSidePaneVisible
                          ? "rounded-[var(--workspace-panel-radius)] border border-border"
                          : resolveWorkspaceShellWindowChromeClass({
                              isMacDesktop,
                              isWindowsDesktop,
                              isLinuxDesktop,
                              macOSMajorVersion: desktopWindowChromeState?.macOSMajorVersion,
                              isWindowsMaximized: desktopWindowChromeState?.isMaximized ?? false,
                              supportsNativeRoundedCorners:
                                desktopWindowChromeState?.supportsNativeRoundedCorners ?? null,
                            }),
                        "rounded-t-[var(--workspace-panel-radius)] border-t",
                      )}
                      services={services}
                      workspaceAbsPath={workspaceAbsPath}
                      workspaceIdentity={workspaceIdentity}
                      openWorkspaceKeys={openWorkspaceKeys}
                      isVisible={isTerminalVisible}
                      isWindowsDesktop={isWindowsDesktop}
                      panelRef={terminalPanelRef}
                      panelElementRef={terminalPanelElementRef}
                      onClose={() => setIsTerminalOpen(false)}
                      onOpenBrowserUrl={handleOpenBrowserUrl}
                    />
                  ) : null}
                </ResizablePanelGroup>
              </SidePaneFullViewConversationHost>
            </ResizablePanel>
            {/* Bugfix: the Browser Guest Host must be decoupled from main view routing, to avoid unmounting the Guest when automations/plugin
                    switch; during a screenshot request the upper layer temporarily expands the real panel to host a composable WebContents. */}
            {sidePanePanel}
          </ResizablePanelGroup>
        </div>
        {compactLeftGroup ? null : renderDesktopTopOverlay()}

        {isWebRemoteControlShell && isWebRemoteControlTaskSwitching ? (
          <div
            className="absolute inset-0 z-40 flex items-center justify-center bg-background/72 backdrop-blur-[1px]"
            aria-live="polite"
            aria-busy="true"
          >
            <div className="flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-ui-base text-foreground-subtle shadow-sm">
              <LoaderCircle className="size-4 animate-spin" />
              {/* Bugfix: when clicking a task across workspaces the old page unmounts quickly, and before there was no unified placeholder before unmounting, so visually it looked like "white screen first, then render".
                  A global loading overlay is added here to give stable feedback during the switch. */}
              {intl.formatMessage({ id: "common.loading" })}
            </div>
          </div>
        ) : null}
      </div>
    </SavedWorkflowHubProvider>
  );
  return (
    <SidebarWorkspaceContext.Provider
      value={{
        onOpenGit: () => handleOpenGitReview(),
        readOnlyReason: workspaceReadOnlyReason,
        workspaceAbsPath,
        workspaceIdentity,
        remoteTarget: workspaceRemoteTarget,
      }}
    >
      <GlanceHost />
      <DesktopWindowFrame
        title={`Spark / ${getPathLeaf(workspaceAbsPath)}`}
        showHeader
        isDesktop={isDesktop}
        isMacDesktop={isMacDesktop}
        isWindowsDesktop={isWindowsDesktop}
        headerTestId={TID_APP_HEADER}
      >
        {isWebRemoteControlShell ? renderRemoteShell(wideContent) : wideContent}
      </DesktopWindowFrame>
    </SidebarWorkspaceContext.Provider>
  );
});
