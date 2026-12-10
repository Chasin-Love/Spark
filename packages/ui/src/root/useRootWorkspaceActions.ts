import { stageV4ComposerDraftAttachments } from "@/v4/composer/composerDraftWorkspaceTransfer.js";
import { readProjectSidebarView } from "@/project-sidebar/index.js";
/* eslint-disable max-lines -- The Root workspace action hook centrally orchestrates the project, remote and conversation entries; during the merge period the action boundary is kept intact, to be split by domain later. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  DesktopCommandIds,
  remoteHostIdFromWorkspaceIdentity,
  type AppSettings,
  type IPlatformService,
  type UserInfo,
  type SparkTaskClientMode,
} from "@spark/shared";
import type { IServiceAccessor } from "@spark/services";
import type {
  CreateTaskOptions,
  CreateTaskRequest,
  RemoteConnectionOpenPreference,
} from "@/app-shell/types.js";
import { useConfirmDialog } from "@/hooks/useConfirmDialog.js";
import { reportAppTelemetryEvent } from "@/lib/appTelemetry.js";
import { resolveLogoutProviderFamilyDomain } from "@/lib/providerFamilyDomainSettings.js";
import { isRendererReloadNavigation } from "@/lib/rendererNavigation.js";
import { parseWslUncWorkspacePath } from "@/lib/wslUncWorkspace.js";
import { logger } from "@/logger.js";
import { toast } from "@/components/ui/toast.js";
import { ensureTaskNavigationWorkspace } from "@/app-shell/taskNavigationWorkspace.js";
import { useComposerClientNamespace } from "@/hooks/useServices.js";
import {
  resolveComposerScope,
  ensurePendingTaskDraft,
  bindPendingTaskDraft,
  rememberComposerWorkspaceScope,
  readComposerWorkspaceScope,
} from "@/v4/composer/composerDraftStore.js";
import { openFolderFromWorkspaceEntry } from "@/root/openWorkspaceFolderEntry.js";
import { useConversationWorkspaceActions } from "@/root/useConversationWorkspaceActions.js";
import { useSparkSessionStore } from "@/store/sparkSessionStore.js";
import { notifyTaskNavigationCommitted } from "@/store/sparkSessionStoreNavigation.js";
import { type TabStore, type TabStoreState } from "@/store/tabStore.js";
import type { RootProps } from "@/root/types.js";
import {
  hadPersistedPaneLayoutAtModuleLoad,
  INITIAL_PANE_LAYOUT,
  usePaneLayoutStore,
} from "@/v4/paneLayoutStore.js";
import { resolveWorkbenchNewTaskTarget } from "@/conversation-workspace-target/workbenchTarget.js";
import type { WorkbenchNewTaskTarget } from "@/conversation-workspace-target/workbenchTarget.js";
import { useWorkbenchGroupStore } from "@/v4/workbenchGroupStore.js";
import {
  persistV4ComposerDraft,
  readV4ComposerDraft,
  V4_DRAFT_SCOPE_ROOT,
} from "@/v4/composer/composerDraftStore.js";

/** New-task landing point: a missing identity is always normalized to null, for read-only validation, focus/addTab to consume uniformly. */
export interface NewTaskTargetResolution {
  workspacePath: string;
  workspaceIdentity: string | null;
}

/**
 * Resolve the new-task landing point: when the request explicitly carries targetWorkspace (starting a saved workflow across projects) it is used directly, and the workbench focus is no longer asked;
 * otherwise lazily fall back to resolveWorkbenchNewTaskTarget. A missing identity is normalized to null.
 */
export function resolveNewTaskTargetFromRequest(
  request: CreateTaskRequest | undefined,
  resolveFallback: () => WorkbenchNewTaskTarget | null,
): NewTaskTargetResolution | null {
  const targetWorkspace =
    typeof request === "string" || !request ? undefined : request.targetWorkspace;
  if (targetWorkspace) {
    return {
      workspacePath: targetWorkspace.workspacePath,
      workspaceIdentity: targetWorkspace.workspaceIdentity ?? null,
    };
  }
  const fallback = resolveFallback();
  if (!fallback) {
    return null;
  }
  return {
    workspacePath: fallback.workspacePath,
    workspaceIdentity: fallback.workspaceIdentity ?? null,
  };
}

export function useRootWorkspaceActions({
  intl,
  platform,
  services,
  tabStoreApi,
  addTab,
  activeWorkspacePath,
  activeWorkspaceIdentity,
  supportsSettings,
  isDesktop = false,
  allowOpenWorkspace,
  preferDirectoryBrowser,
  openDirectoryBrowser,
  refreshProviderState,
  updateAppSettings,
  setOAuthError,
  setUser,
  onProviderFamilyDomainClearedAfterLogout,
  setLogoutRelaunchPending,
  userId,
  onOpenRemoteConnection,
  openRemoteProjectWorkspace,
  openMobileProjectDraft,
  workbenchGroupClientMode = "desktop-continuous",
}: {
  intl: ReturnType<typeof import("@/i18n/IntlProvider.js").useSparkIntl>["intl"];
  platform: IPlatformService;
  services: IServiceAccessor;
  tabStoreApi: TabStore;
  addTab: TabStoreState["addTab"];
  activeWorkspacePath: string | null;
  activeWorkspaceIdentity: string | null;
  supportsSettings: boolean;
  isDesktop?: boolean;
  allowOpenWorkspace: NonNullable<RootProps["allowOpenWorkspace"]>;
  preferDirectoryBrowser: boolean;
  openDirectoryBrowser?: () => void;
  refreshProviderState: () => Promise<void>;
  updateAppSettings: (patch: Partial<AppSettings>) => Promise<void>;
  setOAuthError: (error: string | null) => void;
  setUser: (user: UserInfo | null) => void;
  onProviderFamilyDomainClearedAfterLogout?: () => void;
  /** The blocking state from before the desktop exit flow shows the login entry until the App restarts; when true, Root renders only the startup screen. */
  setLogoutRelaunchPending: (pending: boolean) => void;
  userId?: string;
  onOpenRemoteConnection?: (preference?: RemoteConnectionOpenPreference) => void;
  openRemoteProjectWorkspace?: (target: {
    hostId: string;
    workspacePath: string;
    workspaceIdentity?: string;
    expectedMembershipId?: string;
    projectId: string | null;
    isCurrent?: () => boolean;
  }) => Promise<void>;
  openMobileProjectDraft?: (request: CreateTaskOptions) => Promise<void>;
  workbenchGroupClientMode?: SparkTaskClientMode;
}) {
  const navigationSequence = useRef(0);
  const [workspaceActionError, setWorkspaceActionError] = useState<string | null>(null);
  const requestConfirmation = useConfirmDialog();
  // Root's remote assembly depends on the actions returned by this hook, and the function reference changes every round; it is used only for click execution,
  // and must not destabilize the whole new-creation entry. Like task navigation, it reads the latest committed implementation and freezes the implementation for this operation.
  const remoteProjectOpener = useRef(openRemoteProjectWorkspace);
  useLayoutEffect(() => {
    remoteProjectOpener.current = openRemoteProjectWorkspace;
  });

  useEffect(() => {
    useWorkbenchGroupStore.getState().configureClientMode(workbenchGroupClientMode);
    if (workbenchGroupClientMode === "desktop-continuous" && !isRendererReloadNavigation()) {
      // group/pane are renderer-local persisted UI state. If an app cold start activates
      // them directly, a history session would be shown even with activeTaskId=null, violating the startup draft semantics.
      // A renderer reload keeps the restore eligibility, for resuming the stream when refreshing during output.
      const workbenchState = useWorkbenchGroupStore.getState();
      const activeGroup = workbenchState.activeGroupId
        ? workbenchState.groups[workbenchState.activeGroupId]
        : null;
      const activeGroupWasRestored = Boolean(
        activeGroup &&
        [activeGroup.primaryBinding, ...Object.values(activeGroup.panes)].some(
          (binding) => binding.restoredUnvalidated,
        ),
      );
      if (activeGroupWasRestored) {
        workbenchState.deactivateActiveGroup();
      }
      if (hadPersistedPaneLayoutAtModuleLoad()) {
        usePaneLayoutStore.getState().resetToPrimaryPane();
      }
    }
  }, [workbenchGroupClientMode]);

  const composerClientNamespace = useComposerClientNamespace();
  const startDraftInWorkspace = useCallback(
    (workspacePath: string, workspaceIdentity?: string, options?: CreateTaskOptions) => {
      const projectId =
        options?.projectId !== undefined
          ? options.projectId
          : (readComposerWorkspaceScope(workspacePath, workspaceIdentity, composerClientNamespace)
              ?.projectId ?? null);
      const scope = resolveComposerScope(projectId, workspaceIdentity, composerClientNamespace);
      const savedDraft = readV4ComposerDraft(
        workspacePath,
        workspaceIdentity,
        V4_DRAFT_SCOPE_ROOT,
        scope,
      );
      const taskGroupId =
        options?.taskGroupId !== undefined
          ? options.taskGroupId
          : (savedDraft?.taskGroupId ?? null);
      rememberComposerWorkspaceScope(workspacePath, workspaceIdentity, scope);
      if (options?.draftId) bindPendingTaskDraft(scope, options.draftId, workspacePath);
      persistV4ComposerDraft(
        workspacePath,
        workspaceIdentity,
        V4_DRAFT_SCOPE_ROOT,
        {
          text: "",
          ...(options?.initialComposerDraft?.draft ?? savedDraft),
          projectId,
          taskGroupId,
        },
        scope,
      );
      if (workbenchGroupClientMode === "desktop-continuous") {
        useWorkbenchGroupStore.getState().deactivateActiveGroup();
        usePaneLayoutStore.getState().resetToPrimaryPane();
      }
      useSparkSessionStore
        .getState()
        .startDraft(workspacePath, options?.provider, workspaceIdentity, {
          projectId,
          taskGroupId,
        });
      if (options?.initialComposerDraft) {
        stageV4ComposerDraftAttachments(
          workspacePath,
          workspaceIdentity,
          useSparkSessionStore.getState().getWorkspaceState(workspacePath, workspaceIdentity)
            .draftFocusVersion,
          options.initialComposerDraft,
        );
      }
      // The project draft is initialized only by the Root that receives the directory; the trailing space of a mention is part of the edited content.
      const initialPrompt = options?.initialPrompt;
      if (initialPrompt?.trim()) {
        const mention = options?.initialPromptMention;
        persistV4ComposerDraft(
          workspacePath,
          workspaceIdentity,
          V4_DRAFT_SCOPE_ROOT,
          {
            text: initialPrompt,
            projectId,
            taskGroupId,
            ...(mention ? { mention } : {}),
          },
          scope,
        );
        useSparkSessionStore
          .getState()
          .requestComposerTextInsert(workspacePath, initialPrompt, workspaceIdentity, mention);
      }
    },
    [workbenchGroupClientMode, composerClientNamespace],
  );

  const startNewTaskFromActiveWorkspace = useCallback(
    async (source: string, request?: CreateTaskRequest) => {
      const openRemoteProjectWorkspace = remoteProjectOpener.current;
      const sequence = ++navigationSequence.current;
      const originTab = tabStoreApi.getState().activeTabId;
      const originWorkspace = activeWorkspacePath
        ? useSparkSessionStore
            .getState()
            .getWorkspaceState(activeWorkspacePath, activeWorkspaceIdentity ?? undefined)
        : null;
      const isCurrent = () =>
        (typeof request !== "object" || request.isCurrent?.() !== false) &&
        sequence === navigationSequence.current &&
        tabStoreApi.getState().activeTabId === originTab &&
        (!activeWorkspacePath ||
          (() => {
            const state = useSparkSessionStore
              .getState()
              .getWorkspaceState(activeWorkspacePath, activeWorkspaceIdentity ?? undefined);
            return (
              state.activeTaskId === originWorkspace?.activeTaskId &&
              state.draftFocusVersion === originWorkspace?.draftFocusVersion
            );
          })());
      try {
        // Capture the active task/draft before the first await; the shortcut and the sidebar new-creation share the same organizing intent.
        const requestOptions = typeof request === "string" ? { provider: request } : { ...request };
        if (
          requestOptions.taskGroupId === undefined &&
          requestOptions.projectId === undefined &&
          readProjectSidebarView() === "grouped" &&
          activeWorkspacePath
        ) {
          const taskId = originWorkspace?.activeTaskId;
          const draftGroupId = originWorkspace?.draftTaskGroupId;
          const structure = taskId ? await services.taskGroupService?.read() : undefined;
          if (!isCurrent()) return;
          requestOptions.taskGroupId = taskId
            ? (structure?.members.find(
                (member) =>
                  member.taskId === taskId &&
                  member.workspaceKey === (activeWorkspaceIdentity?.trim() || activeWorkspacePath),
              )?.groupId ?? null)
            : (draftGroupId ?? null);
        }
        request = requestOptions;
        let projectId =
          typeof request === "string"
            ? undefined
            : (request?.projectId ?? request?.targetWorkspace?.projectId);
        let hostId =
          typeof request === "string"
            ? undefined
            : (request?.hostId ?? request?.targetWorkspace?.hostId);
        const hasExplicitProject =
          typeof request === "object" &&
          request !== null &&
          ("projectId" in request || Boolean(request.targetWorkspace?.projectId));
        const newTaskTarget = resolveNewTaskTargetFromRequest(request, () =>
          resolveWorkbenchNewTaskTarget({
            activeWorkspacePath,
            activeWorkspaceIdentity,
            activeGroup: useWorkbenchGroupStore.getState().activeGroupId
              ? (useWorkbenchGroupStore.getState().groups[
                  useWorkbenchGroupStore.getState().activeGroupId!
                ] ?? null)
              : null,
            paneLayout: usePaneLayoutStore.getState(),
          }),
        );
        if (!hasExplicitProject && newTaskTarget) {
          // Reason: inheriting only a remote project would let the local shortcut fall into unclassified. Read the ownership by the task's full identity, and never guess the project from cwd.
          if (newTaskTarget.workspaceIdentity) {
            hostId =
              remoteHostIdFromWorkspaceIdentity(newTaskTarget.workspaceIdentity) ?? undefined;
            if (!hostId) throw new Error("project.host-identity-required");
          }
          const workspace = useSparkSessionStore
            .getState()
            .getWorkspaceState(
              newTaskTarget.workspacePath,
              newTaskTarget.workspaceIdentity ?? undefined,
            );
          const tree = workspace.activeTaskId
            ? await services.projectService?.readTree(hostId ? { hostId } : undefined)
            : undefined;
          if (workspace.activeTaskId && !tree) throw new Error("project.service-unavailable");
          projectId = workspace.activeTaskId
            ? (tree?.tasks.find(
                (task) =>
                  task.taskId === workspace.activeTaskId &&
                  (task.workspaceIdentity?.trim() || task.workspacePath) ===
                    (newTaskTarget.workspaceIdentity?.trim() || newTaskTarget.workspacePath),
              )?.projectId ?? undefined)
            : (workspace.draftProjectId ?? undefined);
          if (projectId && (!hostId || hostId === "local")) {
            // Soft delete keeps the historical project_id; inheriting it directly into a new task would report not-found and stay on the old page.
            // Inherit only a valid project on the same Host, and re-validate the draft too; a read failure still reports an error, and does not pretend the project was deleted.
            const projects = tree?.projects ?? (await services.projectService?.readProjects());
            if (!projects) throw new Error("project.service-unavailable");
            if (
              !projects.some(
                (project) =>
                  project.id === projectId && project.hostId === "local" && !project.deleted,
              )
            ) {
              logger.debug("[Root] The new task does not inherit the deleted local project", { projectId });
              projectId = undefined;
            }
          }
          if (hostId && hostId !== "local" && !projectId)
            throw new Error("project.remote-project-required");
        }
        if (!isCurrent()) return;
        if (workbenchGroupClientMode === "web-remote-replayable") {
          if (!openMobileProjectDraft) throw new Error("project.remote-navigation-unavailable");
          // Ownership is resolved first at the shared entry, and the directory is still prepared only by the bridge owner; the old Root does not write the handed-over draft.
          await openMobileProjectDraft({
            ...requestOptions,
            ...(projectId ? { projectId } : {}),
            ...(hostId ? { hostId } : {}),
          });
          return;
        }
        if (!services.projectService) throw new Error("project.service-unavailable");
        const pendingDraft =
          !projectId && (!hostId || hostId === "local")
            ? ensurePendingTaskDraft(resolveComposerScope(null, undefined, composerClientNamespace))
            : null;
        const target = await services.projectService.prepareSession({
          ...(projectId ? { projectId } : {}),
          ...(hostId ? { hostId } : {}),
          // In worktree mode the Host creates a managed worktree and returns the cwd inside it; the unclassified draft directory is not reused.
          ...(typeof request === "object" && request.worktree && projectId
            ? { worktree: request.worktree }
            : {}),
          // An explicit local and an omitted Host are the same entry, and must not miss the pending-send identity and create another directory.
          ...(pendingDraft
            ? { draftId: pendingDraft.draftId, reuseDraft: Boolean(pendingDraft.workspacePath) }
            : {}),
        });
        if (!isCurrent()) return;
        if (hostId && hostId !== "local") {
          if (!target.workspaceIdentity || !openRemoteProjectWorkspace)
            throw new Error("project.remote-navigation-unavailable");
          await openRemoteProjectWorkspace({
            ...target,
            hostId,
            isCurrent,
            ...(typeof request === "object" && request.remoteProjectMembershipId
              ? { expectedMembershipId: request.remoteProjectMembershipId }
              : {}),
          });
        }
        // Navigation is committed only after the directory is prepared successfully; on failure the current session and split view are kept.
        if (!hostId || hostId === "local")
          addTab(target.workspacePath, {
            workspacePurpose: target.projectId ? "project" : "conversation",
            ...(target.workspaceIdentity ? { workspaceIdentity: target.workspaceIdentity } : {}),
          });
        startDraftInWorkspace(target.workspacePath, target.workspaceIdentity, {
          ...(typeof request === "string" ? { provider: request } : request),
          ...(pendingDraft ? { draftId: pendingDraft.draftId } : {}),
          projectId: target.projectId,
        });
        if (typeof request === "object") request.onComplete?.();
        setWorkspaceActionError(null);
        logger.info(`[Root] ${source}`, {
          workspacePath: target.workspacePath,
          projectId: target.projectId,
        });
      } catch (error) {
        if (!isCurrent()) return;
        logger.error("[Root] Failed to prepare the new task", error);
        if (typeof request === "object" && request.onError) request.onError(error);
        else {
          // Reason: the original error state was shown by nobody, so after the directory was moved the top new-creation and the shortcut only failed silently.
          // Give feedback at the action exit that is still valid; a caller with onError remains responsible for displaying it, to avoid a duplicate prompt.
          // The phone bridge returns an ordinary error object, so instanceof Error must not be used and drop the message.
          const message =
            error &&
            typeof error === "object" &&
            "message" in error &&
            typeof error.message === "string"
              ? error.message
              : String(error);
          toast(
            message === "project.primaryRootMissing" || message === "project.primaryRootUnavailable"
              ? intl.formatMessage({ id: message })
              : message,
          );
        }
      }
    },
    [
      services.projectService,
      intl,
      composerClientNamespace,
      activeWorkspacePath,
      activeWorkspaceIdentity,
      tabStoreApi,
      addTab,
      openMobileProjectDraft,
      workbenchGroupClientMode,
      startDraftInWorkspace,
    ],
  );

  const {
    handleSelectConversationWorkspace,
    handleResolveConversationWorkspace,
    handleEnsureConversationWorkspace,
    handleCreateConversationTask,
  } = useConversationWorkspaceActions({
    services,
    addTab,
    createTask: startNewTaskFromActiveWorkspace,
    setWorkspaceActionError,
  });

  const handleLogout = useCallback(async () => {
    let runningAgentSessionCount: number | null = null;
    try {
      const sessionActivity = await platform.getDesktopSessionActivity?.();
      runningAgentSessionCount =
        typeof sessionActivity?.runningAgentSessionCount === "number"
          ? sessionActivity.runningAgentSessionCount
          : null;
    } catch (error) {
      logger.warn("[Root] Failed to query the number of running desktop sessions, using the conservative sign-out text", { error });
    }

    const confirmed = await requestConfirmation({
      title: intl.formatMessage({ id: "logout.confirm.title" }),
      description:
        runningAgentSessionCount !== null && runningAgentSessionCount > 0
          ? intl.formatMessage(
              { id: "logout.confirm.descriptionWithRunningSessions" },
              { count: String(runningAgentSessionCount) },
            )
          : intl.formatMessage({ id: "logout.confirm.descriptionDefault" }),
      confirmLabel: intl.formatMessage({ id: "logout.confirm.ok" }),
      cancelLabel: intl.formatMessage({ id: "logout.confirm.cancel" }),
    });
    if (!confirmed) {
      return;
    }

    // Bug cause: telemetry is an auxiliary chain; waiting on network retry would delay logout, and in the old implementation with no timeout would even
    // block the main flow forever. Here only the event is scheduled, and the Main side is responsible for bounded retry and the exit drain.
    void reportAppTelemetryEvent(
      platform,
      {
        elementName: "app_user_logout",
        eventRegion: "app_profile",
        eventType: "ck",
        eventExtraDetail: {},
        userId,
      },
      "Root",
    );
    const settingsBeforeLogout = await services.settingService.get();
    const nextProviderFamilyDomain = resolveLogoutProviderFamilyDomain({
      currentDomain: settingsBeforeLogout.providerFamilyDomain,
    });
    await services.oauthService.logout();
    await updateAppSettings({
      providerFamilyDomain: (nextProviderFamilyDomain ?? "") as AppSettings["providerFamilyDomain"],
      providerFamilyDomainUpdatedAt: Date.now(),
      providerFamilyDomainMigrated: true,
    });
    // Bug cause: the OAuth flow is kept only in the current Host's memory. The old flow opened the login page below, called setUser(null) and then exposed the
    // login entry, and RelaunchApp ran only about 1.5 seconds later; a login started in this window was lost when the Host exited, and after the browser
    // authorization completed the new process could only report "OAuth state mismatch or expired". The desktop enters exiting before the login entry appears
    // blocking state until the App restarts. The blocking state unmounts the workspace, so it is not entered at confirmation time: when an earlier step fails the original UI is kept,
    // without losing UI state that exists only in memory. On Web RelaunchApp is a no-op, so after logout the login entry is shown directly, without entering the blocking state.
    if (isDesktop) setLogoutRelaunchPending(true);
    try {
      if (!nextProviderFamilyDomain) {
        onProviderFamilyDomainClearedAfterLogout?.();
      }
      // The ZAI/BigModel provider has been restored to the App login mirror.
      // The derived Coding/Start keys are cleaned up uniformly by the host hook of OAuth logout, and Root is only responsible for refreshing the display state.
      setOAuthError(null);
      setUser(null);
      // After logout refresh the Account Source and Registry, to avoid continuing to show the Provider state from before logout.
      await refreshProviderState();
      // The Coding Plan official-site webview uses an independent persistent partition, which App logout must clean up in sync.
      await platform.executeDesktopCommand(DesktopCommandIds.ClearCodingPlanWebviewStorage);
      await platform.executeDesktopCommand(DesktopCommandIds.RelaunchApp);
    } catch (error) {
      // If any step before the restart fails, no restart happens anymore; the blocking state must be lifted, otherwise the UI stays on the startup screen.
      // At this point the user has already been cleared, and after lifting it the login entry is shown, consistent with the UI after a failure before the fix.
      setLogoutRelaunchPending(false);
      throw error;
    }
  }, [
    intl,
    isDesktop,
    requestConfirmation,
    refreshProviderState,
    onProviderFamilyDomainClearedAfterLogout,
    platform,
    services.oauthService,
    services.modelSelectionService,
    services.settingService,
    setLogoutRelaunchPending,
    setOAuthError,
    setUser,
    updateAppSettings,
    userId,
  ]);

  const handleSelectProject = useCallback(
    async (path: string, activateOtherWindow = true) => {
      logger.info("[Root] handleSelectProject called with path:", path);
      const sequence = ++navigationSequence.current;
      const origin = tabStoreApi.getState();
      const readOriginDraft = () =>
        origin.activeWorkspacePath
          ? useSparkSessionStore
              .getState()
              .getWorkspaceState(
                origin.activeWorkspacePath,
                origin.activeWorkspaceIdentity ?? undefined,
              )
          : undefined;
      const originDraft = readOriginDraft();
      const isCurrent = () => {
        const current = readOriginDraft();
        return (
          sequence === navigationSequence.current &&
          tabStoreApi.getState().activeTabId === origin.activeTabId &&
          current?.activeTaskId === originDraft?.activeTaskId &&
          current?.draftFocusVersion === originDraft?.draftFocusVersion
        );
      };
      try {
        const wslUncWorkspace = parseWslUncWorkspacePath(path);
        if (wslUncWorkspace && onOpenRemoteConnection) {
          const shouldOpenWslConnection = await requestConfirmation({
            title: intl.formatMessage({ id: "workspace.wslUncPrompt.title" }),
            description: intl.formatMessage(
              { id: "workspace.wslUncPrompt.description" },
              {
                path,
              },
            ),
            confirmLabel: intl.formatMessage({ id: "workspace.wslUncPrompt.openWsl" }),
            cancelLabel: intl.formatMessage({ id: "workspace.wslUncPrompt.continuePath" }),
          });
          if (shouldOpenWslConnection) {
            logger.info("[Root] The user chose to open the UNC workspace through a WSL remote connection", {
              distro: wslUncWorkspace.distro,
              path,
            });
            onOpenRemoteConnection({
              preferredKind: "wsl",
              preferredWslDistro: wslUncWorkspace.distro,
            });
            return;
          }
        }

        if (!isCurrent()) return;
        // After the project model migration, addTab alone no longer grants project ownership. The desktop directory entry must first have the
        // Host atomically reuse/create the project and then initialize the draft, and cannot keep the old draft ownership of that directory.
        let projectId: string | undefined;
        if (isDesktop) {
          if (!services.projectService) throw new Error("project.service-unavailable");
          projectId = (
            await services.projectService.saveProject({ roots: [path], reuseExistingRoot: true })
          ).id;
        }
        if (!isCurrent()) return;
        // Desktop: check whether another window has already opened this directory, and if so activate the corresponding tab of that window
        const result = activateOtherWindow
          ? await platform.activateOrSetWorkspace(path)
          : { activated: false };
        if (!isCurrent()) return;
        if (result.activated) {
          logger.info("[Root] The folder is already open in another window, activated that window's tab, skipping the duplicate open");
          return;
        }

        // Add a tab (if it is already open in this window, activate it)
        addTab(path);
        // Opening a workspace is a workspace-only intent, not "continue the last session".
        // Even when an existing tab is hit, that workspace's activeTaskId must be cleared and it must return to a single-pane draft.
        startDraftInWorkspace(path, undefined, projectId ? { projectId } : undefined);
        setWorkspaceActionError(null);
        logger.info("[Root] Opened the folder", { path, projectId });
      } catch (err) {
        if (!isCurrent()) return;
        logger.error("[Root] handleSelectProject error:", err);
        setWorkspaceActionError(err instanceof Error ? err.message : String(err));
      }
    },
    [
      addTab,
      intl,
      onOpenRemoteConnection,
      platform,
      requestConfirmation,
      services.projectService,
      isDesktop,
      startDraftInWorkspace,
      tabStoreApi,
    ],
  );

  const handleOpenWorkspace = useCallback(() => {
    if (!allowOpenWorkspace) {
      // Web remote control currently only guarantees "entering a workspace already opened on the desktop".
      // Previously "open workspace" was still allowed here, and the user would be taken to the open-workspace intermediate page,
      // but the later new-workspace/new-conversation chain was not completed in Web remote control mode, so it looked as if the page was stuck forever.
      // The entry is blocked directly here, to avoid taking the user into a half-supported state.
      logger.info("[Root] This mode does not support opening other workspaces, request ignored");
      return;
    }
    setWorkspaceActionError(null);

    if (preferDirectoryBrowser) {
      void openFolderFromWorkspaceEntry({
        preferDirectoryBrowser,
        openDirectoryBrowser,
        selectDirectory: () => platform.selectDirectory(),
        onSelectProject: (path) => {
          void handleSelectProject(path);
        },
      });
      return;
    }

    // The open-workspace intermediate page as a "new tab page" would take over the whole page at the startup empty state, Cmd/Ctrl+O
    // and menu open-workspace. Now open workspace is kept only as an action: locally it directly pops up the system directory picker first,
    // and no longer enters the intermediate page; shells that do not support the system directory picker rely on the startup fallback to create the default workspace.
    if (!supportsSettings) {
      void handleEnsureConversationWorkspace().catch((error) => {
        logger.error("[Root] Failed to create the conversation workspace", { error });
      });
      return;
    }

    void openFolderFromWorkspaceEntry({
      selectDirectory: () => platform.selectDirectory(),
      onSelectProject: (path) => {
        void handleSelectProject(path);
      },
    });
  }, [
    allowOpenWorkspace,
    handleEnsureConversationWorkspace,
    handleSelectProject,
    openDirectoryBrowser,
    platform,
    preferDirectoryBrowser,
    supportsSettings,
  ]);

  const handleOpenFolderFromWorkspaceMenu = useCallback(() => {
    if (!allowOpenWorkspace) {
      logger.info("[Root] This mode does not support opening a folder from the empty-state menu, request ignored");
      return;
    }

    // The Open folder in the empty-state workspace menu needs to reuse the root-level open-workspace action.
    // So the same entry function is called here, injecting only Root's selectDirectory and the project selection callback.
    if (preferDirectoryBrowser) {
      void openFolderFromWorkspaceEntry({
        preferDirectoryBrowser,
        openDirectoryBrowser,
        selectDirectory: () => platform.selectDirectory(),
        onSelectProject: (path) => {
          void handleSelectProject(path);
        },
      });
      return;
    }

    if (!supportsSettings) {
      void handleEnsureConversationWorkspace().catch((error) => {
        logger.error("[Root] Failed to create the conversation workspace from the empty-state menu", { error });
      });
      return;
    }

    void openFolderFromWorkspaceEntry({
      selectDirectory: () => platform.selectDirectory(),
      onSelectProject: (path) => {
        void handleSelectProject(path);
      },
    });
  }, [
    allowOpenWorkspace,
    handleEnsureConversationWorkspace,
    handleSelectProject,
    openDirectoryBrowser,
    platform,
    preferDirectoryBrowser,
    supportsSettings,
  ]);

  const handleCreateTask = useCallback(
    (request?: CreateTaskRequest) => {
      return startNewTaskFromActiveWorkspace("sidebar new task", request);
    },
    [startNewTaskFromActiveWorkspace],
  );

  const handleBackFromSettings = useCallback(() => {
    if (!activeWorkspacePath) {
      return;
    }

    // When the settings page returns to a recent workspace, activation cannot go by path alone.
    // The same path may have different remote identities, and dropping activeWorkspaceIdentity would switch a remote workspace to the path-only bucket.
    const activated = tabStoreApi
      .getState()
      .activateTabByPath(
        activeWorkspacePath,
        activeWorkspaceIdentity ? { workspaceIdentity: activeWorkspaceIdentity } : undefined,
      );
    const taskId = useSparkSessionStore
      .getState()
      .getWorkspaceState(activeWorkspacePath, activeWorkspaceIdentity ?? undefined).activeTaskId;
    if (activated && taskId) {
      notifyTaskNavigationCommitted({
        workspacePath: activeWorkspacePath,
        workspaceIdentity: activeWorkspaceIdentity ?? undefined,
        taskId,
      });
    }
  }, [activeWorkspaceIdentity, activeWorkspacePath, tabStoreApi]);

  // The settings page (share management) jumps to a given conversation: it shares workspace resolution with the automation "Open conversation",
  // and when the remote tab is not open it fails closed, never forging a remote tab from an identity.
  const handleOpenTaskFromSettings = useCallback(
    (target: { workspacePath: string; workspaceIdentity?: string; taskId: string }) => {
      const workspaceResult = ensureTaskNavigationWorkspace({
        workspacePath: target.workspacePath,
        workspaceIdentity: target.workspaceIdentity,
        activateTabByPath: (workspacePath, options) =>
          tabStoreApi.getState().activateTabByPath(workspacePath, options),
        addLocalWorkspaceTab: (workspacePath) => addTab(workspacePath),
      });
      if (!workspaceResult.accepted) {
        logger.warn("[Root] open task from settings rejected", {
          reason: workspaceResult.reason,
        });
        toast(intl.formatMessage({ id: "automations.runs.openSessionFailed" }));
        return;
      }
      useSparkSessionStore
        .getState()
        .setActiveTaskId(target.workspacePath, target.taskId, target.workspaceIdentity);
      notifyTaskNavigationCommitted(target);
    },
    [addTab, intl, tabStoreApi],
  );

  return {
    workspaceActionError,
    setWorkspaceActionError,
    startDraftInWorkspace,
    startNewTaskFromActiveWorkspace,
    handleLogout,
    handleSelectProject,
    handleSelectConversationWorkspace,
    handleResolveConversationWorkspace,
    handleEnsureConversationWorkspace,
    handleCreateConversationTask,
    handleOpenWorkspace,
    handleOpenFolderFromWorkspaceMenu,
    handleCreateTask,
    handleBackFromSettings,
    handleOpenTaskFromSettings,
  };
}
