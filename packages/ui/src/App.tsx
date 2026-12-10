import { VENDOR_UI_ENABLED } from "@/vendorUiSwitch.js";
import { GitStatusRepositoryContext } from "@/hooks/useGitRepository.js";
import { PluginUiWorkspaceProvider } from "@/plugin-ui/index.js";
/* eslint-disable max-lines -- App currently centrally orchestrates workspace-level state, navigation, Git-derived data and shell wiring; the new side-pane memory bridging has been extracted, and the remaining split needs its own refactor along shell boundaries. */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { resolveWorkspaceKey, type GitChangeSourceId, type WorkspacePurpose } from "@spark/shared";
import { useSparkStore } from "@/store/StoreProvider.js";
import { getVisibleTaskMetas, useSparkSessionStore } from "@/store/sparkSessionStore.js";
import { useTaskQueryCacheStore } from "@/store/taskQueryCacheStore.js";
import { useAppPanels } from "@/hooks/useAppPanels.js";
import { useGitAutoRefresh } from "@/hooks/useGitAutoRefresh.js";
import { useGitRepository } from "@/hooks/useGitRepository.js";
import { useAppKeyboard } from "@/hooks/useAppKeyboard.js";
import { useSidePaneFullView } from "@/side-pane-full-view/index.js";
import { usePlatform } from "@/hooks/usePlatform.js";
import { useWorkspaceProviderConfigFile } from "@/hooks/useWorkspaceProviderConfigFile.js";
import { useWorkspaceActiveTaskState } from "@/hooks/useWorkspaceActiveTaskState.js";
import { useEnsureWorkspaceMcpLoaded } from "@/hooks/useEnsureWorkspaceMcpLoaded.js";
import { useTabStore, useTabStoreApi } from "@/store/TabStoreProvider.js";
import { isWorkspaceReadOnly, isWorkspaceTab } from "@/store/tabStore.js";
import type { TaskChatMessage as TestChatMessage } from "@/lib/taskChatMessageTypes.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { useIsOfficeMode } from "@/hooks/useInterfaceMode.js";
import { getPathLeaf } from "@/lib/path.js";
import {
  addPluginStoreOpenListener,
  type PluginStoreOpenTarget,
} from "@/lib/pluginStoreNavigation.js";
import { resolveWorkspaceSwitchDraftProvider } from "@/lib/workspaceDraftProvider.js";
import { useTestActions } from "@/test-actions.js";
import type { TestActions } from "@/test-actions.js";
import { useShortcutCommandLabel } from "@/shortcuts/useShortcutBindings.js";
import type { TaskFindDialogProps } from "@/quickpick/TaskFindDialog.js";
import {
  changeTaskFindSelection,
  createTaskFindNavigationState,
  navigateTaskFindSelection,
} from "@/quickpick/taskFindNavigationState.js";
import { createQuickPickCommands } from "@/quickpick/quickPickCommands.js";
import {
  ExtensionViewsProvider,
  useReloadExtensions,
  type StartExtensionDraft,
} from "@/extension-slots/index.js";
import { CommandCenterDialog } from "@/command-center/CommandCenterDialog.js";
import { FeedbackHost } from "@/feedback/FeedbackHost.js";
import { useFeedbackStore } from "@/feedback/feedbackStore.js";
import {
  resolveQuickPickConversationNavigation,
  selectQuickPickConversationTaskIds,
} from "@/lib/quickPickConversationNavigation.js";
import {
  setPendingSettingsPluginIntent,
  setPendingSettingsSection,
  type SettingsSectionId,
} from "@/lib/settingsNavigation.js";
import { runWorkspaceVisibleCommand } from "@/lib/workspaceVisibleCommand.js";
import { SPARK_PRODUCT_DOCS_URL } from "@/lib/productDocs.js";
import appLogoUrl from "@/assets/spark/spark-logo.png";
import { resolveTheme } from "@/useTheme.js";
import { WorkspaceShellLayout } from "@/app-shell/WorkspaceShellLayout.js";
import { useAppChromeState } from "@/app-shell/useAppChromeState.js";
import { useWorkspaceSessionReload } from "@/app-shell/useWorkspaceSessionReload.js";
import { useWorkspaceShellLifecycle } from "@/app-shell/useWorkspaceShellLifecycle.js";
import { useWorkspaceShellSparkState } from "@/app-shell/useWorkspaceShellSparkState.js";
import { useWorkspaceMainViewSettingsExit } from "@/app-shell/useWorkspaceMainViewSettingsExit.js";
import {
  useWorkspaceTaskNavigation,
  type AutomationsNavigationTarget,
} from "@/app-shell/useWorkspaceTaskNavigation.js";
import { useTaskSidePaneMemoryBridge } from "@/app-shell/useTaskSidePaneMemoryBridge.js";
import { resolveAppWorkspaceRpcTarget } from "@/app-shell/workspaceRpcTarget.js";
import { useWorkspaceServicesResolution } from "@/hooks/useWorkspaceServices.js";
import { useWorkspaceTerminalTaskNotifications } from "@/hooks/useTaskNotifications.js";
import { useMarketingTaskCompletionRefresh } from "@/components/marketing-touch/useMarketingTaskCompletionRefresh.js";
import { useOffPeakTaskNotifications } from "@/hooks/useOffPeakTaskNotifications.js";
import type { AppProps, WorkspaceMainView } from "@/app-shell/types.js";
import type {
  ChatSearchResultHighlightRequest,
  ConversationFindMatchState,
} from "@/v4/legacyChatViewTypes.js";
import { getActiveSidePaneTab } from "@/lib/workspaceSidePane.js";
import { logger } from "@/logger.js";
import { taskListE2EActions } from "@/lib/taskListE2EActions.js";
import {
  CLOSE_ACTIVE_CONTEXT_REQUEST_EVENT,
  getCloseActiveContextSidePaneTab,
} from "@/lib/closeActiveContext.js";
import { usePaneLayoutStore } from "@/v4/paneLayoutStore.js";
import { useWorkbenchGroupStore } from "@/v4/workbenchGroupStore.js";
import type { SavedWorkflowHubTarget } from "@/v4/savedWorkflowHubContext.js";
import type { SavedWorkflowsOpenTarget } from "@/settings/saved-workflows/SavedWorkflowsSection.js";
import type { AssistantPreviewCardsAutoOpenRequest } from "@/lib/assistantPreviewCards.js";
import { startMemoryDiagnosticsLogger } from "@/lib/memoryDiagnostics.js";
import {
  adoptDraftTaskSidePaneFullView,
  buildTaskSidePaneMemoryKey,
} from "@/lib/taskSidePaneMemory.js";

const EMPTY_REMOTE_WORKSPACE_RECOVERY_BY_WORKSPACE_KEY: NonNullable<
  AppProps["remoteWorkspaceRecoveryByWorkspaceKey"]
> = {};
const EMPTY_REMOTE_CONNECTION_LOGS: NonNullable<AppProps["remoteConnectionLogs"]> = [];

export function App({
  services,
  baseFeedbackService,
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

  remoteConnectionLogs = EMPTY_REMOTE_CONNECTION_LOGS,
  onCreateTask,
  onCreateConversationTask,
  onCreateConversationTaskOnSource,
  onResolveConversationWorkspace,
  onOpenWorkspace,
  onOpenFolderFromWorkspaceMenu,
  onOpenRemoteWorkspace,
  remoteConnectionInProgress = false,
  onReturnToWorkspace,
  allowOpenWorkspace = true,
  webRemoteControlWorkspaceSwitcher,
  initialSidebarFileTreeOpen,
  initialWebRemoteControlMobileNavigationIntent,
  webRemoteControlTerminalTransportState,
  allowRemoteWorkspace = true,
  workspaceAbsPath,
  workspaceRemoteSessionId,
  workspaceIdentity: explicitWorkspaceIdentity,
  isWorkspaceVisible = true,
  isDesktop,
  isMacDesktop,
  isWindowsDesktop,
  supportsEmbeddedBrowser: explicitSupportsEmbeddedBrowser,
}: AppProps) {
  // Display labels uniformly come from the effective-shortcut table (tooltips update in sync after the user rebinds keys), no longer hardcoded key combos.
  const toggleSidebarShortcutLabel = useShortcutCommandLabel("toggleSidebar");
  const newTaskShortcutLabel = useShortcutCommandLabel("newTask");
  const goBackShortcutLabel = useShortcutCommandLabel("navigateBack");
  const goForwardShortcutLabel = useShortcutCommandLabel("navigateForward");
  const toggleTerminalShortcutLabel = useShortcutCommandLabel("toggleTerminal");
  const toggleSidePaneShortcutLabel = useShortcutCommandLabel("toggleSidePane");
  const toggleSidePaneFullViewShortcutLabel = useShortcutCommandLabel("toggleSidePaneFullView");
  const openWorkspaceShortcutLabel = useShortcutCommandLabel("openWorkspace");
  const isLinuxDesktop = Boolean(isDesktop && !isMacDesktop && !isWindowsDesktop);
  const supportsEmbeddedBrowser = explicitSupportsEmbeddedBrowser ?? Boolean(isDesktop);
  const { intl, locale, setLocale } = useSparkIntl();
  const isOfficeMode = useIsOfficeMode();
  const platform = usePlatform();
  // Command center "Reload extensions": appears only when the desktop local Host provides the extension facade.
  const reloadExtensions = useReloadExtensions();
  // In-process-memory local diagnostic log: one 60s sampler per window,
  // written to the desktop main log after gating; a no-op on Web without a log bridge. The same reading also sends heap to main's
  // renderer_main resource event over the preload bridge, likewise a no-op without the bridge.
  const reportRendererHeapSample = platform.reportRendererHeapSample;
  useEffect(() => {
    const memoryDiagnosticsLogger = startMemoryDiagnosticsLogger({
      reportHeapSample: reportRendererHeapSample,
    });
    return () => memoryDiagnosticsLogger.stop();
  }, [reportRendererHeapSample]);
  const activeWorkspaceRpcTarget = useTabStore(
    useShallow((state) => {
      if (!state.activeTabId) {
        return {
          workspaceIdentity: undefined,
          remoteSessionId: undefined,
          remoteTarget: undefined,
        };
      }

      const activeTab = state.tabs.find((tab) => tab.id === state.activeTabId);
      if (
        !activeTab ||
        !isWorkspaceTab(activeTab) ||
        activeTab.workspacePath !== workspaceAbsPath
      ) {
        return {
          workspaceIdentity: undefined,
          remoteSessionId: undefined,
          remoteTarget: undefined,
        };
      }

      return {
        workspaceIdentity: activeTab.workspaceIdentity,
        remoteSessionId: activeTab.remoteSessionId,
        remoteTarget: activeTab.remoteTarget,
      };
    }),
  );
  const workspaceRpcTarget = resolveAppWorkspaceRpcTarget({
    activeTarget: activeWorkspaceRpcTarget,
    explicitWorkspaceIdentity,
    explicitRemoteSessionId: workspaceRemoteSessionId,
  });
  // When a Settings tab covers the workspace, the active tab is not a workspace tab.
  // Here Root's workspaceIdentity must back it up, or a remote disconnected state would warm up /home/... as a local base workspace.
  const workspaceIdentity = workspaceRpcTarget.workspaceIdentity;
  const { rpcReady: workspaceRpcReady } = useWorkspaceServicesResolution(
    workspaceAbsPath,
    workspaceRpcTarget.remoteSessionId,
    workspaceIdentity,
    workspaceRpcTarget.remoteTarget,
  );
  const workspaceReadOnly = useTabStore((state) =>
    isWorkspaceReadOnly(state, workspaceAbsPath, workspaceIdentity),
  );
  const workspaceReadOnlyReason = workspaceReadOnly
    ? intl.formatMessage({ id: "workspaceSidebar.unavailableLocalDirectory" })
    : undefined;
  const { workspaceShellSparkState, reloadSessionDisabled } = useWorkspaceShellSparkState(
    workspaceAbsPath,
    workspaceIdentity,
  );
  const activeTaskId = workspaceShellSparkState.activeTaskId;
  const sidePaneOwnerId = activeTaskId;
  const draftFocusVersion = workspaceShellSparkState.draftFocusVersion;
  const {
    isTerminalOpen,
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
    handleOpenCodeViewer,
    handleOpenCodeViewers,
    handleOpenBrowserUrl,
    handleToggleBrowser,
    handleOpenBrowserTab,
    handleOpenBrowserPermissionSettings,
    handleToggleGit,
    handleOpenGit,
    handleOpenWhiteboard,
    handleOpenDeveloperTools,
    handleOpenExtensionView,
    handleOpenExtensionLogs,
    handleOpenFileManager,
    handleNavigateFileManager,
    handleCodeViewerFocusRequestApplied,
    handleOpenPluginMarket,
    handleOpenTerminalTab,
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
    handleOpenNewSidePaneTab,
    handleReorderSidePaneTab,
    handleCloseSidePaneTab,
    handleCloseOtherSidePaneTabs,
    handleCloseAllSidePaneTabs,
    handleReopenClosedSidePaneTab,
    handleBrowserNavigationRequestHandled,
    handleBrowserPageMetadataChange,
    markSidePaneDraftPromotion,
  } = useAppPanels({
    workspaceAbsPath,
    workspaceIdentity,
    workspaceRemoteSessionId,
    activeTaskId,
    sidePaneOwnerId,
    isDesktop,
    isWorkspaceVisible,
    supportsEmbeddedBrowser,
    platform,
    defaultWhiteboardNamePrefix: intl.formatMessage({
      id: "whiteboard.defaultName",
    }),
  });
  const workspaceKey = workspaceIdentity?.trim() || workspaceAbsPath;
  const notificationEnabled = useSparkStore((s) => s.notificationEnabled);
  useMarketingTaskCompletionRefresh({
    workspacePath: workspaceAbsPath,
    ...(workspaceIdentity ? { workspaceIdentity } : {}),
    ...(workspaceRemoteSessionId ? { endpointKey: workspaceRemoteSessionId } : {}),
    rpcReady: workspaceRpcReady,
  });
  useWorkspaceTerminalTaskNotifications({
    workspacePath: workspaceAbsPath,
    ...(workspaceIdentity ? { workspaceIdentity } : {}),
    ...(workspaceRemoteSessionId ? { endpointKey: workspaceRemoteSessionId } : {}),
    enabled: notificationEnabled,
    rpcReady: workspaceRpcReady,
    platform,
    formatMessage: intl.formatMessage,
  });
  // Off-peak task terminal/awaiting-confirmation notifications: desktop local chain only; the main process dedupes multi-window repeats by status:taskId.
  useOffPeakTaskNotifications({
    offPeakTaskService: services.offPeakTaskService,
    platform,
    enabled: Boolean(notificationEnabled && isDesktop),
    formatMessage: intl.formatMessage,
  });
  const lastHandledDraftSidePaneCloseRef = useRef({
    workspaceKey,
    draftFocusVersion,
  });

  useEffect(() => {
    const previous = lastHandledDraftSidePaneCloseRef.current;
    if (previous.workspaceKey !== workspaceKey) {
      lastHandledDraftSidePaneCloseRef.current = {
        workspaceKey,
        draftFocusVersion,
      };
      return;
    }

    if (previous.draftFocusVersion === draftFocusVersion) {
      return;
    }

    lastHandledDraftSidePaneCloseRef.current = {
      workspaceKey,
      draftFocusVersion,
    };
    if (draftFocusVersion === 0) {
      return;
    }

    // A new task only switches activeTaskId to draft; it does not trigger the side pane's workspace-level memory switch.
    // So startDraft's incrementing version uniformly collapses the right panel, covering the button, menu, shortcut and remote-control entries.
    const sidePaneTabCount = sidePaneState?.tabs.length ?? 0;
    if (!isSidePaneCollapsed) {
      logger.info(
        `[App] Collapse the right panel when a new task is created workspace=${workspaceAbsPath} tabs=${sidePaneTabCount}`,
      );
    }
    // The scope effect may update expanded state in the same round; this render's old value must not skip the new draft's collapse.
    setIsSidePaneCollapsed(true);
  }, [
    draftFocusVersion,
    isSidePaneCollapsed,
    setIsSidePaneCollapsed,
    sidePaneState,
    workspaceAbsPath,
    workspaceKey,
  ]);
  const [testMessages, setTestMessages] = useState<TestChatMessage[] | null>(null);
  const [isQuickPickOpen, setIsQuickPickOpen] = useState(false);
  const [isTaskFindOpen, setIsTaskFindOpen] = useState(false);
  const [taskFindFocusRequestId, setTaskFindFocusRequestId] = useState(0);
  const [conversationFindState, setConversationFindState] = useState(createTaskFindNavigationState);
  const [conversationFindMatchCount, setConversationFindMatchCount] = useState(0);
  const searchResultHighlightRequestIdRef = useRef(0);
  const [searchResultHighlightRequest, setSearchResultHighlightRequest] =
    useState<ChatSearchResultHighlightRequest | null>(null);
  const [fileChangeFindState, setFileChangeFindState] = useState(createTaskFindNavigationState);
  const [fileChangeFindMatchCount, setFileChangeFindMatchCount] = useState(0);
  const [canOpenCommunityFromQuickPick, setCanOpenCommunityFromQuickPick] = useState(false);
  const [gitSelectedSourceId, setGitSelectedSourceId] = useState<GitChangeSourceId>("unstaged");
  const [gitRefreshVersion, setGitRefreshVersion] = useState(0);
  const { browserRestoreUrls, handleBrowserUrlChange } = useTaskSidePaneMemoryBridge({
    activeTaskId,
    gitSelectedSourceId,
    setGitSelectedSourceId,
    workspaceAbsPath,
    workspaceIdentity,
  });
  const theme = useSparkStore((s) => s.theme);
  const setTheme = useSparkStore((s) => s.setTheme);
  const {
    isMacFullscreen,
    desktopWindowChromeState,
    macWindowControlsLeftPaddingPx,
    windowsWindowControlsRightPaddingPx,
    updateReadyVersion,
    updateState,
    sidebarContainerRef,
  } = useAppChromeState({
    isDesktop,
    isMacDesktop,
    isWindowsDesktop,
    platform,
    workspaceAbsPath,
  });
  const tabStoreApi = useTabStoreApi();
  const tabs = useTabStore((s) => s.tabs);
  const addTab = useTabStore((s) => s.addTab);
  const activateTabByPath = useTabStore((s) => s.activateTabByPath);

  const {
    resolvedActiveTaskMeta,
    activeTraceId,
    activeSessionId,
    activeTaskProvider,
    workspaceHeaderProvider,
    activeTaskChangeSummary,
    activeTaskTitle,
    taskNativeSessionLogFile,
    taskSessionFile,
  } = useWorkspaceActiveTaskState({
    workspaceAbsPath,
    activeTaskId,
    workspaceRemoteSessionId,
    workspaceIdentity,
    selectedProvider: workspaceShellSparkState.selectedProvider,
    intl,
  });
  const providerConfigFile = useWorkspaceProviderConfigFile(
    workspaceAbsPath,
    workspaceHeaderProvider,
    workspaceRemoteSessionId,
    workspaceIdentity,
  );
  const workspaceTabs = useMemo(
    () =>
      tabs.filter(isWorkspaceTab).map((tab) => ({
        workspacePath: tab.workspacePath,
        label: tab.label,
        remoteSessionId: tab.remoteSessionId,
        remoteTarget: tab.remoteTarget,
        workspaceIdentity: tab.workspaceIdentity,
        workspacePurpose: tab.workspacePurpose,
        localWorkspacePath: tab.localWorkspacePath,
        availability: tab.availability,
      })),
    [tabs],
  );
  const commandCenterWorkspaceTabs = useMemo(() => tabs.filter(isWorkspaceTab), [tabs]);
  const activeSidePaneTab = useMemo(() => getActiveSidePaneTab(sidePaneState), [sidePaneState]);
  const isBrowserOpen = activeSidePaneTab?.type === "browser";
  const isGitOpen = activeSidePaneTab?.type === "git";
  const hasGitTab = sidePaneState?.tabs.some((tab) => tab.type === "git") ?? false;
  const handleRefreshGit = useCallback(() => {
    setGitRefreshVersion((value) => value + 1);
  }, []);
  const openSettingsTab = useTabStore((state) => state.openSettingsTab);
  // A worktree task's cwd is not the workspace directory; Git status must read the task's own cwd (docs/git/worktree.md section 3.7).
  const activeTaskCwd =
    (resolvedActiveTaskMeta?.taskId === activeTaskId ? resolvedActiveTaskMeta?.cwd : undefined) ??
    workspaceAbsPath;
  const gitState = useGitRepository({
    workspacePath: activeTaskCwd,
    activeTaskId,
    includeExtendedData: hasGitTab,
    // Key logic: real Git re-pulls only on workspace change, Git pane open, or an explicit user refresh.
    // Task switches / last-turn summary changes only update local derived data, no longer running Git commands along the way.
    refreshToken: gitRefreshVersion,
    remoteSessionId: workspaceRpcTarget.remoteSessionId ?? null,
    remoteTarget: workspaceRpcTarget.remoteTarget,
    workspaceIdentity,
  });
  useGitAutoRefresh({
    workspacePath: activeTaskCwd,
    workspaceIdentity,
    remoteSessionId: workspaceRpcTarget.remoteSessionId ?? null,
    gitSummary: gitState.summary,
    gitSummaryWorkspaceKey: gitState.workspaceKey,
    enabled: isWorkspaceVisible,
    onRefreshGit: handleRefreshGit,
  });
  const activeGitSourceId =
    gitState.sourceOptions.find((option) => option.id === gitSelectedSourceId)?.id ??
    gitState.sourceOptions[0]?.id ??
    "unstaged";
  const gitChangeSummaryBySourceId = useMemo(() => {
    // Key business logic: the workspace header and the Git pane both depend on the same per-source statistics,
    // so each source's +/- is summed into a stable mapping here first, avoiding display inconsistencies from different spots each recomputing.
    return Object.fromEntries(
      gitState.sourceOptions.map((option) => {
        const dataset = gitState.datasets[option.id] ?? gitState.datasets.unstaged;
        const summary = dataset.sections
          .flatMap((section) => section.changes)
          .reduce(
            (result, change) => {
              result.added += change.added;
              result.removed += change.removed;
              return result;
            },
            { added: 0, removed: 0 },
          );
        return [option.id, summary];
      }),
    ) as Record<GitChangeSourceId, { added: number; removed: number }>;
  }, [gitState.datasets, gitState.sourceOptions]);
  const gitWorktreeChangeSummary = useMemo(() => {
    const unstaged = gitChangeSummaryBySourceId.unstaged ?? {
      added: 0,
      removed: 0,
    };
    const staged = gitChangeSummaryBySourceId.staged ?? {
      added: 0,
      removed: 0,
    };
    return {
      added: unstaged.added + staged.added,
      removed: unstaged.removed + staged.removed,
    };
  }, [gitChangeSummaryBySourceId]);
  const gitWorktreeReviewSourceId = useMemo<GitChangeSourceId | null>(() => {
    const unstaged = gitChangeSummaryBySourceId.unstaged ?? {
      added: 0,
      removed: 0,
    };
    const staged = gitChangeSummaryBySourceId.staged ?? {
      added: 0,
      removed: 0,
    };
    if (unstaged.added + unstaged.removed > 0) {
      return "unstaged";
    }
    if (staged.added + staged.removed > 0) {
      return "staged";
    }
    return null;
  }, [gitChangeSummaryBySourceId]);
  const handleOpenGitReview = useCallback(
    (sourceId?: GitChangeSourceId) => {
      if (workspaceReadOnlyReason) {
        return;
      }
      if (sourceId) {
        setGitSelectedSourceId(sourceId);
      }
      handleOpenGit();
    },
    [handleOpenGit, workspaceReadOnlyReason],
  );
  const isSidePaneOpen = !isSidePaneCollapsed;
  useEffect(() => {
    const handleCloseActiveContextRequest = (event: Event) => {
      const activeTab = getCloseActiveContextSidePaneTab({
        isWorkspaceVisible,
        isSidePaneCollapsed,
        sidePaneState,
      });
      if (!activeTab) {
        return;
      }

      // The desktop menu's Cmd/Ctrl+W reaches the main process first.
      // Here the request is intercepted at the visible workspace layer, ensuring that with the right side pane open, the active tab is closed,
      // instead of letting the Root fallback keep closing the whole window.
      event.preventDefault();
      handleCloseSidePaneTab(activeTab.id);
    };

    window.addEventListener(CLOSE_ACTIVE_CONTEXT_REQUEST_EVENT, handleCloseActiveContextRequest);
    return () => {
      window.removeEventListener(
        CLOSE_ACTIVE_CONTEXT_REQUEST_EVENT,
        handleCloseActiveContextRequest,
      );
    };
  }, [handleCloseSidePaneTab, isSidePaneCollapsed, isWorkspaceVisible, sidePaneState]);
  const handleToggleSidePane = useCallback(() => {
    // Interaction note: toggle panel only changes the right container's visibility; it implicitly creates or switches no tab.
    // With no tab it used to auto-open content by the diff/browser fallback, so a user only wanting the side pane
    // got a new Browser or Review. Empty content now uniformly goes to the Open tab empty state.
    handleToggleSidePaneCollapse();
  }, [handleToggleSidePaneCollapse]);
  // The Side Pane full view is desktop-only (docs/ui/side-pane-full-view.md).
  const supportsSidePaneFullView = Boolean(isDesktop) && !webRemoteControlWorkspaceSwitcher;
  const sidePaneFullView = useSidePaneFullView({
    workspacePath: workspaceAbsPath,
    workspaceIdentity,
    ownerId: sidePaneOwnerId,
    isSidePaneOpen,
    enabled: supportsSidePaneFullView,
  });
  // First send from a draft: panel tabs opened in the draft go to the new task together with the full-view shape, and after sending it stays in the original floating window / full view
  const handleSidePaneDraftPromotion = useCallback(
    (sessionId: string) => {
      markSidePaneDraftPromotion(sessionId);
      adoptDraftTaskSidePaneFullView(
        buildTaskSidePaneMemoryKey({
          workspacePath: workspaceAbsPath,
          workspaceIdentity,
          taskId: null,
        }),
        sessionId,
      );
    },
    [markSidePaneDraftPromotion, workspaceAbsPath, workspaceIdentity],
  );
  const handleToggleSidePaneFullView = useCallback(() => {
    // With the panel closed, the shortcut opens the panel first, then enters full view; the record is written first and takes effect once the panel expands.
    if (!sidePaneFullView.fullView && !isSidePaneOpen) {
      handleToggleSidePaneCollapse();
      sidePaneFullView.enter();
      return;
    }
    sidePaneFullView.toggle();
  }, [handleToggleSidePaneCollapse, isSidePaneOpen, sidePaneFullView]);
  const runVisibleWorkspaceCommand = useCallback(
    (run: () => void) => {
      runWorkspaceVisibleCommand({
        isWorkspaceVisible,
        onReturnToWorkspace,
        run,
      });
    },
    [isWorkspaceVisible, onReturnToWorkspace],
  );
  const handleCreateTaskIfWritable = useCallback(
    (request?: Parameters<typeof onCreateTask>[0]) => {
      if (!workspaceReadOnlyReason) {
        onCreateTask(request);
      }
    },
    [onCreateTask, workspaceReadOnlyReason],
  );
  const handleToggleTerminalIfWritable = useCallback(() => {
    if (!workspaceReadOnlyReason) {
      handleToggleTerminal();
    }
  }, [handleToggleTerminal, workspaceReadOnlyReason]);
  const handleOpenTerminalTabIfWritable = useCallback(() => {
    if (!workspaceReadOnlyReason) {
      handleOpenTerminalTab();
    }
  }, [handleOpenTerminalTab, workspaceReadOnlyReason]);
  const handleOpenGitIfWritable = useCallback(() => {
    if (!workspaceReadOnlyReason) {
      handleOpenGit();
    }
  }, [handleOpenGit, workspaceReadOnlyReason]);
  const handleToggleGitIfWritable = useCallback(() => {
    if (!workspaceReadOnlyReason) {
      handleToggleGit();
    }
  }, [handleToggleGit, workspaceReadOnlyReason]);
  const handleOpenCodeViewerIfWritable = useCallback(
    (...args: Parameters<typeof handleOpenCodeViewer>) => {
      if (!workspaceReadOnlyReason) {
        handleOpenCodeViewer(...args);
      }
    },
    [handleOpenCodeViewer, workspaceReadOnlyReason],
  );
  const handleAutoOpenAssistantPptx = useCallback(
    (request: AssistantPreviewCardsAutoOpenRequest) => {
      if (!isDesktop || webRemoteControlWorkspaceSwitcher || workspaceReadOnlyReason) {
        return;
      }
      handleOpenCodeViewers(request.sources);
    },
    [handleOpenCodeViewers, isDesktop, webRemoteControlWorkspaceSwitcher, workspaceReadOnlyReason],
  );
  const projectName = getPathLeaf(workspaceAbsPath);
  const handleOpenTaskFind = useCallback(() => {
    // Cmd/Ctrl+F means "find in conversation" and used to wrongly reuse Cmd/Ctrl+P's file search entry,
    // sending users to open-file when clicking Find in quick pick or pressing the shortcut. Here it splits into independent state, leaving the file search chain unaffected.
    runVisibleWorkspaceCommand(() => {
      setTaskFindFocusRequestId((requestId) => requestId + 1);
      setIsTaskFindOpen(true);
    });
  }, [runVisibleWorkspaceCommand]);
  const handleTaskFindOpenChange = useCallback((open: boolean) => {
    setIsTaskFindOpen(open);
    if (!open) {
      setConversationFindState((state) => changeTaskFindSelection(state, "", -1));
      setConversationFindMatchCount(0);
      setFileChangeFindState((state) => changeTaskFindSelection(state, "", -1));
      setFileChangeFindMatchCount(0);
    }
  }, []);
  const handleConversationFindChange = useCallback((query: string, activeIndex: number) => {
    setConversationFindState((state) => changeTaskFindSelection(state, query, activeIndex));
  }, []);
  const handleConversationFindNavigate = useCallback((query: string, activeIndex: number) => {
    // With a single hit, up/down/Enter all return to the same index; the independent version ensures repeated navigation still triggers scrolling.
    setConversationFindState((state) => navigateTaskFindSelection(state, query, activeIndex));
  }, []);
  const handleConversationFindMatchStateChange = useCallback(
    (state: ConversationFindMatchState) => {
      setConversationFindMatchCount(state.matchCount);
      if (state.activeIndex !== undefined) {
        setConversationFindState((current) => {
          const activeIndex = state.activeIndex ?? -1;
          // The message index repeatedly reports the same hits as streaming frames arrive; passive reports carry no navigation intent and must not move the whole App.
          return current.activeIndex === activeIndex
            ? current
            : changeTaskFindSelection(current, current.query, activeIndex);
        });
      }
    },
    [],
  );
  const handleSearchResultHighlightRequest = useCallback(
    (request: Omit<ChatSearchResultHighlightRequest, "requestId">) => {
      searchResultHighlightRequestIdRef.current += 1;
      setSearchResultHighlightRequest({
        ...request,
        requestId: searchResultHighlightRequestIdRef.current,
      });
    },
    [],
  );
  const handleSearchResultHighlightDone = useCallback((requestId: number) => {
    setSearchResultHighlightRequest((current) =>
      current?.requestId === requestId ? null : current,
    );
  }, []);
  const handleFileChangeFindChange = useCallback((query: string, activeIndex: number) => {
    setFileChangeFindState((state) => changeTaskFindSelection(state, query, activeIndex));
  }, []);
  const handleFileChangeFindNavigate = useCallback((query: string, activeIndex: number) => {
    // The file-change scope may also have only one hit; repeated navigation must re-expand and focus the same spot.
    setFileChangeFindState((state) => navigateTaskFindSelection(state, query, activeIndex));
  }, []);
  const handleOpenQuickPick = useCallback(() => {
    setIsQuickPickOpen((open) => !open);
  }, []);
  const openFeedbackSubmit = useFeedbackStore((state) => state.openSubmit);
  const openFeedbackTickets = useFeedbackStore((state) => state.openTickets);
  const isLoggedIn = Boolean(user);
  const handleOpenFeedback = useCallback(() => {
    // Spark: feedback goes to the vendor; off together with the other vendor extras.
    if (!VENDOR_UI_ENABLED) return;
    void platform.openFeedback();
  }, [platform]);

  useEffect(() => {
    // The built-in feedback center merged the "Submit feedback / My feedback" tabs,
    // and the old OpenTicketsPanel IPC stays compatible (opening the list directly); a future separate entry can reuse it.
    const disposeFeedbackDialog = platform.onOpenFeedbackDialog?.(() => {
      openFeedbackSubmit();
    });
    const disposeTicketsPanel = platform.onOpenTicketsPanel?.(() => {
      openFeedbackTickets();
    });
    return () => {
      disposeFeedbackDialog?.();
      disposeTicketsPanel?.();
    };
  }, [openFeedbackSubmit, openFeedbackTickets, platform]);
  const handleOpenCommunity = useCallback(() => platform.openCommunity(), [platform]);
  const handleOpenProductDocs = useCallback(() => {
    if (SPARK_PRODUCT_DOCS_URL) platform.openExternal(SPARK_PRODUCT_DOCS_URL);
  }, [platform]);
  const themeTarget = resolveTheme(theme) === "dark" ? "light" : "dark";
  const handleSwitchTheme = useCallback(() => {
    setTheme(themeTarget);
  }, [setTheme, themeTarget]);
  const handleOpenSettingsSection = useCallback(
    (section: SettingsSectionId) => {
      setPendingSettingsSection(section);
      openSettingsTab();
    },
    [openSettingsTab],
  );
  const { reloadSessionPending, handleReloadSession } = useWorkspaceSessionReload({
    intl,
    services,
    workspaceAbsPath,
    reloadSessionDisabled,
  });
  const handleStartDraftInWorkspace = useCallback(
    (
      targetWorkspacePath: string,
      targetWorkspaceIdentity?: string,
      targetWorkspacePurpose?: WorkspacePurpose,
      createSource?: import("@spark/shared").SessionCreateSource,
    ) => {
      const store = useSparkSessionStore.getState();
      // The first new-completion tab classification used to rebuild the sidebar callback; read the sole tab owner at click time, avoiding dependence on the whole list.
      const { tabs: currentTabs } = tabStoreApi.getState();
      const resolvedTargetWorkspaceIdentity =
        targetWorkspaceIdentity ??
        currentTabs.filter(isWorkspaceTab).find((tab) => tab.workspacePath === targetWorkspacePath)
          ?.workspaceIdentity;
      if (
        isWorkspaceReadOnly(
          { tabs: currentTabs },
          targetWorkspacePath,
          resolvedTargetWorkspaceIdentity,
        )
      ) {
        return;
      }
      const targetSelectedProvider = resolveWorkspaceSwitchDraftProvider({
        currentSelectedProvider: workspaceShellSparkState.selectedProvider,
        targetWorkspacePath,
        targetWorkspaceIdentity: resolvedTargetWorkspaceIdentity,
        workspaces: store.workspaces,
      });

      // The workspace selector in the empty state expresses "start work in this project",
      // and if the target workspace already remembers its own Agent, switching over should keep that choice;
      // only on first entry, before any workspace UI state exists, does it inherit the Agent being viewed in the current empty state.
      // Otherwise switching projects back and forth would overwrite the Agent the target project just used, looking like "always resetting to default".
      // Also, fixed entries like Home are not guaranteed to exist in the tab list; activateTabByPath used to fail silently,
      // looking like "clicked, nothing happened". Here the target workspace is ensured open first, then the current empty state's provider is passed to startDraft,
      // so a workspace entered for the first time also keeps the current context.
      const targetTabOptions =
        resolvedTargetWorkspaceIdentity || targetWorkspacePurpose
          ? {
              ...(resolvedTargetWorkspaceIdentity
                ? { workspaceIdentity: resolvedTargetWorkspaceIdentity }
                : {}),
              ...(targetWorkspacePurpose ? { workspacePurpose: targetWorkspacePurpose } : {}),
            }
          : undefined;
      if (targetWorkspacePurpose) {
        // purpose is classification metadata; merge it even when the tab already exists, avoiding a first unbind-from-project defaulting to project.
        addTab(targetWorkspacePath, targetTabOptions);
      } else if (
        !activateTabByPath(
          targetWorkspacePath,
          resolvedTargetWorkspaceIdentity
            ? { workspaceIdentity: resolvedTargetWorkspaceIdentity }
            : undefined,
        )
      ) {
        addTab(targetWorkspacePath, targetTabOptions);
      }
      if (!webRemoteControlWorkspaceSwitcher) {
        // Fix reason: the workspace row's "new conversation" used to activateTab + startDraft directly in a leaf component,
        // without exiting the restart-restored workbench group/pane. The group primary binding could consequently still cover the draft.
        // All explicit desktop new entries uniformly return to the single primary pane first; phone /remote does not consume this local layout.
        useWorkbenchGroupStore.getState().deactivateActiveGroup();
        usePaneLayoutStore.getState().resetToPrimaryPane();
      }
      store.startDraft(
        targetWorkspacePath,
        targetSelectedProvider,
        resolvedTargetWorkspaceIdentity,
        { createSource: createSource ?? "project" },
      );
    },
    [
      activateTabByPath,
      addTab,
      tabStoreApi,
      workspaceShellSparkState.selectedProvider,
      webRemoteControlWorkspaceSwitcher,
    ],
  );

  useWorkspaceShellLifecycle({
    workspaceAbsPath,
    workspaceIdentity,
    services,
    setBrowserNavigationRequest,
    setTestMessages,
  });

  useEnsureWorkspaceMcpLoaded(workspaceAbsPath, workspaceIdentity, workspaceRpcReady);

  const testActions = useMemo<TestActions>(
    () => ({
      ...taskListE2EActions,
      sendBotMessage: (message) => services.botsService.handleInboundMessage(message),
      submitBotGroupInput: (params) => {
        const submit = services.sparkTaskService.submitBotGroupInput;
        if (!submit) throw new Error("Task material admission unavailable");
        return submit.call(services.sparkTaskService, params);
      },
      getTheme: () => theme,
      setTheme,
      getLocale: () => locale,
      setLocale,
      setChatMessages: (messages) => {
        setTestMessages([...messages]);
      },
      getChatMessageCount: () => testMessages?.length ?? 0,
      getPluginsOverview: (params) => services.sparkAgentService.getPluginsOverview(params),
      addPluginMarketplace: (params) => services.sparkAgentService.addPluginMarketplace(params),
      updatePluginMarketplace: (params) =>
        services.sparkAgentService.updatePluginMarketplace(params),
      installPlugin: (params) => services.sparkAgentService.installPlugin(params),
      listPlugins: (params) => services.sparkAgentService.listPlugins(params),
      getPluginReferenceCatalog: (params) =>
        services.sparkAgentService.getPluginReferenceCatalog(params),
    }),
    [
      locale,
      services.botsService,
      services.sparkTaskService,
      services.sparkAgentService,
      setLocale,
      theme,
      setTheme,
      testMessages,
    ],
  );
  useTestActions(testActions);
  const [workspaceMainView, setWorkspaceMainView] = useState<WorkspaceMainView>("chat");
  const [openAutomationId, setOpenAutomationId] = useState<string | null>(null);
  const [openAutomationTab, setOpenAutomationTab] = useState<NonNullable<
    AutomationsNavigationTarget["automationTab"]
  > | null>(null);
  const [pluginStoreOpenVersion, setPluginStoreOpenVersion] = useState(0);
  const handleNavigateToTaskMain = useCallback(() => {
    setWorkspaceMainView("chat");
  }, []);
  // Capability workbench.startDraft (docs/plugins/extension-host.md section 18.1 H2): the same new-task path as the plugin market's "Try it",
  // prefill only, never sent. Return to the workspace and conversation main view first (same as Shell's handleCreateTaskInChat), or the new draft is invisible.
  // The read-only judgment matches handleCreateTaskInChat: with no workspace specified, look at the current one; specified, Root judges by the target.
  const handleStartExtensionDraft = useCallback<StartExtensionDraft>(
    ({ text, workspace }) => {
      if (!workspace && workspaceReadOnlyReason) return false;
      runVisibleWorkspaceCommand(() => {
        handleNavigateToTaskMain();
        onCreateTask({ initialPrompt: text, ...(workspace ? { targetWorkspace: workspace } : {}) });
      });
      return true;
    },
    [handleNavigateToTaskMain, onCreateTask, runVisibleWorkspaceCommand, workspaceReadOnlyReason],
  );
  const { preserveNextSettingsExit } = useWorkspaceMainViewSettingsExit({
    isWorkspaceVisible,
    workspaceMainView,
    onExitSettings: handleNavigateToTaskMain,
  });
  const handleNavigateToAutomationsMain = useCallback((target: AutomationsNavigationTarget) => {
    setOpenAutomationId(target.automationId ?? null);
    setOpenAutomationTab(target.automationTab ?? null);
    setWorkspaceMainView("automations");
  }, []);
  const handleNavigateToPluginStoreMain = useCallback(() => {
    setPluginStoreOpenVersion((version) => version + 1);
    preserveNextSettingsExit();
    setWorkspaceMainView("plugin-store");
  }, [preserveNextSettingsExit]);
  const handleOpenAutomationConsumed = useCallback(() => {
    setOpenAutomationId(null);
    setOpenAutomationTab(null);
  }, []);
  // The hub deep link (a "Saved" chip -> that workflow's detail page): cleared by its callback after the hub positions.
  const [openWorkflow, setOpenWorkflow] = useState<SavedWorkflowsOpenTarget | null>(null);
  const handleOpenWorkflowConsumed = useCallback(() => setOpenWorkflow(null), []);
  const {
    handleSelectTask,
    handleOpenAutomations,
    handleOpenPluginStore,
    handleTaskNavBack,
    handleTaskNavForward,
    canGoBack,
    canGoForward,
    canTaskNavBack,
    canTaskNavForward,
  } = useWorkspaceTaskNavigation({
    intl,
    workspaceAbsPath,
    workspaceIdentity,
    isWebRemoteControl: Boolean(webRemoteControlWorkspaceSwitcher),
    activateTabByPath,
    onNavigateToTask: handleNavigateToTaskMain,
    onNavigateToAutomations: handleNavigateToAutomationsMain,
    onNavigateToPluginStore: handleNavigateToPluginStoreMain,
  });
  // The landing spot of the completion card's "Saved" chip (docs/dynamic-workflow/transcript-and-notifications.md "Saving the
  // run, and running it again"): the same navigation as the "Automations" entry (into history, switch to main view), landing on the "Workflows"
  // tab, then the deep link positions the hub on that page. Project profiles find the group by workspaceKey; global profiles need only the name.
  const handleOpenSavedWorkflowInHub = useCallback(
    (target: SavedWorkflowHubTarget) => {
      setOpenWorkflow(
        target.scope === "global"
          ? { scope: "global", name: target.name }
          : {
              scope: "project",
              name: target.name,
              workspaceKey: resolveWorkspaceKey({
                workspacePath: target.workspacePath,
                ...(target.workspaceIdentity
                  ? { workspaceIdentity: target.workspaceIdentity }
                  : {}),
              }),
            },
      );
      handleOpenAutomations(undefined, "workflow");
    },
    [handleOpenAutomations],
  );
  const handleOpenPluginStoreForScope = useCallback(
    (_target: PluginStoreOpenTarget = {}) => {
      // The management scope is held by the in-market view; reopening only resets market navigation.
      if (workspaceMainView === "plugin-store") {
        setPluginStoreOpenVersion((version) => version + 1);
        return;
      }
      handleOpenPluginStore();
    },
    [handleOpenPluginStore, workspaceMainView],
  );
  useEffect(
    () => addPluginStoreOpenListener(handleOpenPluginStoreForScope),
    [handleOpenPluginStoreForScope],
  );
  const handleSelectAdjacentConversation = useCallback(
    (direction: "previous" | "next") => {
      runVisibleWorkspaceCommand(() => {
        const sessionState = useSparkSessionStore.getState();
        const workspaceState = sessionState.getWorkspaceState(workspaceAbsPath, workspaceIdentity);
        const fallbackTaskIds = getVisibleTaskMetas(workspaceState).map((task) => task.taskId);
        const taskQueryCacheState = useTaskQueryCacheStore.getState();
        // Performance fix: task meta writes to the query cache at high frequency during restore and streaming events.
        // Previous/next conversation needs the latest snapshot only on shortcut trigger; the App must not subscribe to the whole cache and drag shell re-renders along.
        const quickPickConversationNavigation = resolveQuickPickConversationNavigation({
          taskIds: selectQuickPickConversationTaskIds({
            workspacePath: workspaceAbsPath,
            workspaceIdentity,
            resultsByQueryKey: taskQueryCacheState.resultsByQueryKey,
            taskMetaByEntityKey: taskQueryCacheState.taskMetaByEntityKey,
            fallbackTaskIds,
          }),
          activeTaskId,
        });
        const targetTaskId =
          direction === "previous"
            ? quickPickConversationNavigation.previousTaskId
            : quickPickConversationNavigation.nextTaskId;
        if (!targetTaskId) {
          return;
        }

        handleSelectTask(workspaceAbsPath, targetTaskId, workspaceIdentity);
      });
    },
    [
      activeTaskId,
      handleSelectTask,
      runVisibleWorkspaceCommand,
      workspaceAbsPath,
      workspaceIdentity,
    ],
  );
  const handleSelectPreviousConversation = useCallback(() => {
    handleSelectAdjacentConversation("previous");
  }, [handleSelectAdjacentConversation]);
  const handleSelectNextConversation = useCallback(() => {
    handleSelectAdjacentConversation("next");
  }, [handleSelectAdjacentConversation]);
  const handlePrimaryNavigationBack =
    workspaceMainView === "plugin-store" ? handleNavigateToTaskMain : handleTaskNavBack;
  const canPrimaryNavigationBack = workspaceMainView === "plugin-store" || canTaskNavBack;
  const shellPanelIds = useMemo(() => ["sidebar", "content"], []);

  useAppKeyboard({
    openCommandCenter: handleOpenQuickPick,
    // Open the settings page: shares tabStore.openSettingsTab with the settings entry button; default Cmd+,/Ctrl+, (system convention)
    openSettings: openSettingsTab,
    findInTask: handleOpenTaskFind,
    toggleSidebar: () => runVisibleWorkspaceCommand(handleToggleSidebar),
    switchTheme: handleSwitchTheme,
    toggleTerminal: () => runVisibleWorkspaceCommand(handleToggleTerminalIfWritable),
    // Option+Cmd+B shares one toggle entry with the header's rightmost button,
    // avoiding shortcut/button behavior drift; the empty panel's display uniformly goes to the Open tab empty state.
    toggleSidePane: () => runVisibleWorkspaceCommand(handleToggleSidePane),
    toggleSidePaneFullView: supportsSidePaneFullView
      ? () => runVisibleWorkspaceCommand(handleToggleSidePaneFullView)
      : null,
    previousConversation: handleSelectPreviousConversation,
    nextConversation: handleSelectNextConversation,
    navigateBack: canPrimaryNavigationBack
      ? () => runVisibleWorkspaceCommand(handlePrimaryNavigationBack)
      : null,
    navigateForward: canTaskNavForward
      ? () => runVisibleWorkspaceCommand(handleTaskNavForward)
      : null,
  });

  useEffect(() => {
    let disposed = false;

    void platform.canOpenCommunity(locale).then(
      (visible) => {
        if (!disposed) {
          setCanOpenCommunityFromQuickPick(visible);
        }
      },
      () => {
        if (!disposed) {
          setCanOpenCommunityFromQuickPick(false);
        }
      },
    );

    return () => {
      disposed = true;
    };
  }, [locale, platform]);

  const quickPickCommands = useMemo(
    () =>
      createQuickPickCommands({
        supportsTerminal: !isOfficeMode,
        supportsReview: !isOfficeMode,
        allowOpenWorkspace,
        canOpenCommunity: canOpenCommunityFromQuickPick,
        isSidebarVisible,
        isSidebarAutoHide,
        supportsEmbeddedBrowser,
        // quick pick commands care only about the login-state boolean.
        // Depending on the full user object would rebuild the whole command/run closure group whenever the auth store returns an equivalent new reference.
        isLoggedIn,
        themeTarget,
        shortcuts: {
          newTask: newTaskShortcutLabel,
          openWorkspace: openWorkspaceShortcutLabel,
          toggleSidebar: toggleSidebarShortcutLabel,
          toggleTerminal: toggleTerminalShortcutLabel,
        },
        handlers: {
          createTask: () => runVisibleWorkspaceCommand(() => handleCreateTaskIfWritable()),
          openWorkspace: () => runVisibleWorkspaceCommand(onOpenWorkspace),
          openSettings: openSettingsTab,
          openSkillsSettings: () => {
            setPendingSettingsPluginIntent("skills");
            openSettingsTab();
          },
          openMcpSettings: () => {
            setPendingSettingsPluginIntent("mcps");
            openSettingsTab();
          },
          switchTheme: handleSwitchTheme,
          openFeedback: handleOpenFeedback,
          openCommunity: handleOpenCommunity,
          openProductDocs: handleOpenProductDocs,
          login: onLogin,
          logout: onLogout,
          toggleSidebar: () => runVisibleWorkspaceCommand(handleToggleSidebar),
          toggleSidebarAutoHide: () =>
            runVisibleWorkspaceCommand(handleToggleSidebarAutoHide),
          toggleTerminal: () => runVisibleWorkspaceCommand(handleToggleTerminalIfWritable),
          togglePreview: () => runVisibleWorkspaceCommand(handleToggleBrowser),
          openTerminalTab: () => runVisibleWorkspaceCommand(handleOpenTerminalTabIfWritable),
          openBrowserTab: () => runVisibleWorkspaceCommand(handleOpenBrowserTab),
          openReviewTab: () => runVisibleWorkspaceCommand(handleOpenGitIfWritable),
          // "Open extension logs" shares its condition with "Reload extensions": an extension facade exists (docs/plugins/extension-host.md section 16.8).
          ...(reloadExtensions
            ? {
                reloadExtensions,
                openExtensionLogs: () => runVisibleWorkspaceCommand(handleOpenExtensionLogs),
              }
            : {}),
        },
      }),
    [
      reloadExtensions,
      handleOpenExtensionLogs,
      allowOpenWorkspace,
      isOfficeMode,
      canOpenCommunityFromQuickPick,
      handleOpenCommunity,
      handleOpenFeedback,
      handleOpenProductDocs,
      handleOpenSettingsSection,
      handleSwitchTheme,
      handleOpenBrowserTab,
      handleOpenGitIfWritable,
      handleOpenTerminalTabIfWritable,
      handleToggleBrowser,
      handleToggleSidebar,
      handleToggleSidebarAutoHide,
      handleToggleTerminalIfWritable,
      isLoggedIn,
      isSidebarVisible,
      isSidebarAutoHide,
      newTaskShortcutLabel,
      handleCreateTaskIfWritable,
      onLogin,
      onLogout,
      onOpenWorkspace,
      runVisibleWorkspaceCommand,
      openSettingsTab,
      openWorkspaceShortcutLabel,
      supportsEmbeddedBrowser,
      toggleSidebarShortcutLabel,
      toggleTerminalShortcutLabel,
      themeTarget,
    ],
  );
  const taskFindDialogProps = useMemo<TaskFindDialogProps>(
    () => ({
      open: isTaskFindOpen,
      focusRequestId: taskFindFocusRequestId,
      isMacDesktop,
      isWindowsDesktop,
      isLinuxDesktop,
      conversationMatchCount: conversationFindMatchCount,
      conversationMatchIndex: conversationFindState.activeIndex,
      fileChangeMatchCount: fileChangeFindMatchCount,
      fileChangeMatchIndex: fileChangeFindState.activeIndex,
      onOpenChange: handleTaskFindOpenChange,
      onConversationFindChange: handleConversationFindChange,
      onConversationFindNavigate: handleConversationFindNavigate,
      onFileChangeFindChange: handleFileChangeFindChange,
      onFileChangeFindNavigate: handleFileChangeFindNavigate,
      onOpenFileChanges: handleOpenGitIfWritable,
    }),
    [
      conversationFindMatchCount,
      conversationFindState.activeIndex,
      fileChangeFindMatchCount,
      fileChangeFindState.activeIndex,
      handleConversationFindChange,
      handleConversationFindNavigate,
      handleFileChangeFindChange,
      handleFileChangeFindNavigate,
      handleOpenGitIfWritable,
      handleTaskFindOpenChange,
      isLinuxDesktop,
      isMacDesktop,
      isTaskFindOpen,
      isWindowsDesktop,
      taskFindFocusRequestId,
    ],
  );

  const gitNavigationRequest = useRef(0);
  const gitNavigationScope = useRef({ key: "" });
  const gitNavigationKey = JSON.stringify([
    activeTaskCwd,
    workspaceIdentity,
    activeTaskId,
    isWorkspaceVisible,
  ]);
  // Use the bound identity, not the path value: A -> B -> A must also not accept the first A's late result.
  if (gitNavigationScope.current.key !== gitNavigationKey)
    gitNavigationScope.current = { key: gitNavigationKey };
  useEffect(
    () => () => {
      gitNavigationRequest.current += 1;
    },
    [],
  );
  const openStatusGitChange = useCallback(
    (path: string, source: "unstaged" | "staged") => {
      const scope = gitNavigationScope.current;
      const request = ++gitNavigationRequest.current;
      void services.gitService
        .getDiff({ workspacePath: activeTaskCwd, path, sourceId: source })
        .then((diff) => {
          // A late Diff after a workspace switch must not open into the new workspace.
          if (gitNavigationScope.current !== scope || gitNavigationRequest.current !== request)
            return;
          if (diff.patch)
            handleOpenCodeViewerIfWritable({
              type: "patch",
              title: path.split(/[\\/]/).pop() || path,
              path,
              patch: diff.patch,
              workspacePath: activeTaskCwd,
              workspaceIdentity,
            });
          else handleOpenGitReview(source);
        })
        .catch((error) => {
          logger.warn("[composer-status] Failed to read the file diff", { error });
          if (gitNavigationScope.current === scope && gitNavigationRequest.current === request)
            handleOpenGitReview(source);
        });
    },
    [
      activeTaskCwd,
      workspaceIdentity,
      services.gitService,
      handleOpenCodeViewerIfWritable,
      handleOpenGitReview,
    ],
  );
  const statusGitRepository = useMemo(
    () => ({ workspacePath: activeTaskCwd, state: gitState, openChange: openStatusGitChange }),
    [activeTaskCwd, gitState, openStatusGitChange],
  );

  return (
    <GitStatusRepositoryContext.Provider value={statusGitRepository}>
      <CommandCenterDialog
        open={isQuickPickOpen}
        commands={quickPickCommands}
        workspaceAbsPath={workspaceAbsPath}
        workspaceIdentity={workspaceIdentity}
        activeTaskId={activeTaskId}
        activeTaskChangeSummary={activeTaskChangeSummary}
        workspaceTabs={commandCenterWorkspaceTabs}
        onOpenChange={setIsQuickPickOpen}
        onSelectTask={handleSelectTask}
        onSearchResultHighlightRequest={handleSearchResultHighlightRequest}
        onOpenCodeViewer={handleOpenCodeViewerIfWritable}
      />
      {/* Bugfix: feedback is an app-level capability and must always go through the local base host; while an SSH session is connecting or disconnected,
          workspace-scoped services would switch to a disconnected proxy, and feedback submission must not fail along with the remote session. */}
      <FeedbackHost feedbackService={baseFeedbackService} platform={platform} />
      <PluginUiWorkspaceProvider onOpenSidePane={handleOpenPluginUi}>
        {/* Entry point for opening extension view tabs: the start page entry and the capability views.open (docs/plugins/extension-host.md §8). */}
        <ExtensionViewsProvider
          onOpenTab={handleOpenExtensionView}
          onOpenLogs={handleOpenExtensionLogs}
          onStartDraft={handleStartExtensionDraft}
        >
          <WorkspaceShellLayout
            services={services}
            workspaceReadOnlyReason={workspaceReadOnlyReason}
            workspaceMainView={workspaceMainView}
            pluginStoreOpenVersion={pluginStoreOpenVersion}
            openAutomationId={openAutomationId}
            openAutomationTab={openAutomationTab}
            openWorkflow={openWorkflow}
            onOpenWorkflowConsumed={handleOpenWorkflowConsumed}
            onOpenSavedWorkflowInHub={handleOpenSavedWorkflowInHub}
            onWorkspaceMainViewChange={setWorkspaceMainView}
            onOpenAutomationConsumed={handleOpenAutomationConsumed}
            handleOpenAutomations={handleOpenAutomations}
            handleOpenPluginStore={handleOpenPluginStoreForScope}
            onConnectRemote={onConnectRemote}
            onSelectRemoteProject={onSelectRemoteProject}
            onCancelRemoteProject={onCancelRemoteProject}
            onReconnectRemoteWorkspace={onReconnectRemoteWorkspace}
            onLogout={onLogout}
            onLogin={onLogin}
            user={user}
            reconnectingRemoteWorkspaceKeys={reconnectingRemoteWorkspaceKeys}
            remoteWorkspaceErrorByWorkspaceKey={remoteWorkspaceErrorByWorkspaceKey}
            remoteWorkspaceRecoveryByWorkspaceKey={remoteWorkspaceRecoveryByWorkspaceKey}
            remoteConnectionLogs={remoteConnectionLogs}
            onCreateTask={handleCreateTaskIfWritable}
            onCreateConversationTask={onCreateConversationTask}
            onCreateConversationTaskOnSource={onCreateConversationTaskOnSource}
            onResolveConversationWorkspace={onResolveConversationWorkspace}
            onOpenWorkspace={onOpenWorkspace}
            onOpenFolderFromWorkspaceMenu={onOpenFolderFromWorkspaceMenu}
            onOpenRemoteWorkspace={onOpenRemoteWorkspace}
            remoteConnectionInProgress={remoteConnectionInProgress}
            allowOpenWorkspace={allowOpenWorkspace}
            webRemoteControlWorkspaceSwitcher={webRemoteControlWorkspaceSwitcher}
            initialSidebarFileTreeOpen={initialSidebarFileTreeOpen}
            initialWebRemoteControlMobileNavigationIntent={
              initialWebRemoteControlMobileNavigationIntent
            }
            webRemoteControlTerminalTransportState={webRemoteControlTerminalTransportState}
            allowRemoteWorkspace={allowRemoteWorkspace}
            workspaceAbsPath={workspaceAbsPath}
            workspaceRemoteSessionId={workspaceRemoteSessionId}
            workspaceIdentity={workspaceIdentity}
            isWorkspaceVisible={isWorkspaceVisible}
            isDesktop={isDesktop}
            isMacDesktop={isMacDesktop}
            isWindowsDesktop={isWindowsDesktop}
            workspaceShellSparkState={workspaceShellSparkState}
            theme={theme}
            isMacFullscreen={isMacFullscreen}
            desktopWindowChromeState={desktopWindowChromeState}
            macWindowControlsLeftPaddingPx={macWindowControlsLeftPaddingPx}
            windowsWindowControlsRightPaddingPx={windowsWindowControlsRightPaddingPx}
            updateReadyVersion={updateReadyVersion}
            updateState={updateState}
            sidebarContainerRef={sidebarContainerRef}
            toggleSidebarShortcutLabel={toggleSidebarShortcutLabel}
            newTaskShortcutLabel={newTaskShortcutLabel}
            goBackShortcutLabel={goBackShortcutLabel}
            goForwardShortcutLabel={goForwardShortcutLabel}
            toggleSidePaneShortcutLabel={toggleSidePaneShortcutLabel}
            toggleSidePaneFullViewShortcutLabel={toggleSidePaneFullViewShortcutLabel}
            canGoBack={canGoBack}
            canGoForward={canGoForward}
            canTaskNavBack={canTaskNavBack}
            canTaskNavForward={canTaskNavForward}
            isTerminalOpen={isTerminalOpen}
            isSidebarVisible={isSidebarVisible}
            sidebarAutoHide={isSidebarAutoHide}
            onToggleSidebarAutoHide={handleToggleSidebarAutoHide}
            isBrowserOpen={isBrowserOpen}
            supportsEmbeddedBrowser={supportsEmbeddedBrowser}
            isGitOpen={isGitOpen}
            isSidePaneOpen={isSidePaneOpen}
            sidePaneFullView={supportsSidePaneFullView ? sidePaneFullView : undefined}
            sidePaneState={sidePaneState}
            recentClosedSidePaneTabs={recentClosedSidePaneTabs}
            shellPanelIds={shellPanelIds}
            projectName={projectName}
            workspaceTabs={workspaceTabs}
            activeTaskId={activeTaskId}
            sidePaneOwnerId={sidePaneOwnerId}
            handleSidePaneDraftPromotion={handleSidePaneDraftPromotion}
            activeTraceId={activeTraceId}
            activeSessionId={activeSessionId}
            activeTaskProvider={activeTaskProvider}
            resolvedActiveTaskMeta={resolvedActiveTaskMeta}
            activeTaskTitle={activeTaskTitle}
            activeTaskChangeSummary={activeTaskChangeSummary}
            gitWorktreeReviewSourceId={gitWorktreeReviewSourceId}
            gitWorktreeChangeSummary={gitWorktreeChangeSummary}
            activeGitSourceId={activeGitSourceId}
            gitState={gitState}
            browserNavigationRequest={browserNavigationRequest}
            browserRestoreUrls={browserRestoreUrls}
            providerConfigFile={providerConfigFile}
            taskNativeSessionLogFile={taskNativeSessionLogFile}
            taskSessionFile={taskSessionFile}
            conversationFindActiveIndex={conversationFindState.activeIndex}
            conversationFindNavigationRequestId={conversationFindState.navigationRequestId}
            conversationFindQuery={conversationFindState.query}
            onConversationFindMatchStateChange={handleConversationFindMatchStateChange}
            searchResultHighlightRequest={searchResultHighlightRequest}
            onSearchResultHighlightDone={handleSearchResultHighlightDone}
            fileChangeFindActiveIndex={fileChangeFindState.activeIndex}
            fileChangeFindNavigationRequestId={fileChangeFindState.navigationRequestId}
            fileChangeFindQuery={fileChangeFindState.query}
            onFileChangeFindMatchCountChange={setFileChangeFindMatchCount}
            appLogoUrl={appLogoUrl}
            platform={platform}
            reloadSessionDisabled={reloadSessionDisabled}
            reloadSessionPending={reloadSessionPending}
            handleReloadSession={handleReloadSession}
            handleSelectTask={handleSelectTask}
            handleTaskNavBack={handleTaskNavBack}
            handleTaskNavForward={handleTaskNavForward}
            handleStartDraftInWorkspace={handleStartDraftInWorkspace}
            handleOpenCommandCenter={handleOpenQuickPick}
            handleRefreshGit={handleRefreshGit}
            handleOpenGitReview={handleOpenGitReview}
            handleBrowserUrlChange={handleBrowserUrlChange}
            handleBrowserPageMetadataChange={handleBrowserPageMetadataChange}
            handleToggleSidebar={handleToggleSidebar}
            handleToggleTerminal={handleToggleTerminalIfWritable}
            handleToggleBrowser={handleToggleBrowser}
            handleOpenBrowserTab={handleOpenBrowserTab}
            handleOpenBrowserPermissionSettings={handleOpenBrowserPermissionSettings}
            handleOpenWhiteboard={handleOpenWhiteboard}
            handleOpenDeveloperTools={handleOpenDeveloperTools}
            handleOpenFileManager={handleOpenFileManager}
            handleNavigateFileManager={handleNavigateFileManager}
            handleCodeViewerFocusRequestApplied={handleCodeViewerFocusRequestApplied}
            handleOpenPluginMarket={handleOpenPluginMarket}
            handleOpenTerminalTab={handleOpenTerminalTabIfWritable}
            handleToggleGit={handleToggleGitIfWritable}
            handleToggleSidePane={handleToggleSidePane}
            handleOpenBrowserUrl={handleOpenBrowserUrl}
            handleOpenCodeViewer={handleOpenCodeViewerIfWritable}
            handleAutoOpenAssistantPptx={handleAutoOpenAssistantPptx}
            handleOpenSubagentSession={handleOpenSubagentSession}
            handleOpenBackgroundBash={handleOpenBackgroundBash}
            handleOpenSubagentDirectory={handleOpenSubagentDirectory}
            handleSyncSubagentSessionTabs={handleSyncSubagentSessionTabs}
            handleOpenSelectionSideChat={handleOpenSelectionSideChat}
            handleOpenPlanDetail={handleOpenPlanDetail}
            handleOpenWorkflowRun={handleOpenWorkflowRun}
            handleOpenWorkflowRunDirectory={handleOpenWorkflowRunDirectory}
            handleOpenWorkflowActorSession={handleOpenWorkflowActorSession}
            handleOpenWorkflowWorkspace={handleOpenWorkflowWorkspace}
            handleOpenWorkflowArtifact={handleOpenWorkflowArtifact}
            handleCloseCodeViewer={handleCloseCodeViewer}
            handleCloseGit={handleCloseGit}
            handleActivateSidePaneTab={handleActivateSidePaneTab}
            handleOpenNewSidePaneTab={handleOpenNewSidePaneTab}
            handleReorderSidePaneTab={handleReorderSidePaneTab}
            handleCloseSidePaneTab={handleCloseSidePaneTab}
            handleCloseOtherSidePaneTabs={handleCloseOtherSidePaneTabs}
            handleCloseAllSidePaneTabs={handleCloseAllSidePaneTabs}
            handleReopenClosedSidePaneTab={handleReopenClosedSidePaneTab}
            handleBrowserNavigationRequestHandled={handleBrowserNavigationRequestHandled}
            setIsTerminalOpen={setIsTerminalOpen}
            setGitSelectedSourceId={setGitSelectedSourceId}
            // taskFindDialogProps is an object prop; creating it inline would let the shell see a new reference every round during streaming refresh.
            taskFindDialogProps={taskFindDialogProps}
          />
        </ExtensionViewsProvider>
      </PluginUiWorkspaceProvider>
    </GitStatusRepositoryContext.Provider>
  );
}
