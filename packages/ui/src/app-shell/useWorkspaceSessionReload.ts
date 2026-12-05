import { useWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { useCallback, useRef, useState } from "react";
import type { IServiceAccessor } from "@spark/services";
import type { SparkProvider } from "@spark/shared";
import { toast } from "@/components/ui/toast.js";
import {
  buildWorkspaceSessionReloadDraftError,
  shouldDebounceWorkspaceSessionReload,
} from "@/lib/workspaceSessionReloadPlan.js";
import { resolveWorkspaceModelConfigSyncScope } from "@/lib/modelConfigSync.js";
import { prepareWorkspaceWithSparkSessionService } from "@/hooks/useWorkspacePrepare.js";
import { logger } from "@/logger.js";
import { useSparkSessionStore } from "@/store/sparkSessionStore.js";
import { useTabStore } from "@/store/TabStoreProvider.js";
import { isWorkspaceTab } from "@/store/tabStore.js";

export function useWorkspaceSessionReload({
  intl,
  services,
  workspaceAbsPath,
  reloadSessionDisabled,
}: {
  intl: { formatMessage: (descriptor: { id: string }) => string };
  services: IServiceAccessor;
  workspaceAbsPath: string;
  reloadSessionDisabled: boolean;
}) {
  const [reloadSessionPending, setReloadSessionPending] = useState(false);
  const workspaceIdentity = useTabStore((state) => {
    if (!state.activeTabId) {
      return undefined;
    }

    const activeTab = state.tabs.find((tab) => tab.id === state.activeTabId);
    if (!activeTab || !isWorkspaceTab(activeTab) || activeTab.workspacePath !== workspaceAbsPath) {
      return undefined;
    }

    return activeTab.workspaceIdentity;
  });
  const lastReloadSessionTriggeredAtRef = useRef<number | null>(null);

  const handleReloadSession = useCallback(
    async (options?: { resumeTaskId?: string | null; provider?: SparkProvider | null }) => {
      if (reloadSessionDisabled || reloadSessionPending) {
        return;
      }

      const now = Date.now();
      if (shouldDebounceWorkspaceSessionReload(lastReloadSessionTriggeredAtRef.current, now)) {
        // Both Header and the error bar can trigger reload, producing concurrent rebuilds from quick double-clicks.
        // A time-window debounce at the entry keeps concurrent calls from racing restartWorkspaceProcess on the same provider-workspace.
        logger.info(`[App] Ignoring a duplicate workspace session rebuild request workspace=${workspaceAbsPath}`);
        return;
      }
      lastReloadSessionTriggeredAtRef.current = now;
      setReloadSessionPending(true);

      const sparkSessionStore = useSparkSessionStore.getState();
      const latestWorkspaceState = sparkSessionStore.getWorkspaceState(
        workspaceAbsPath,
        workspaceIdentity,
      );
      const actionScope = resolveWorkspaceModelConfigSyncScope(latestWorkspaceState);
      const provider: SparkProvider = options?.provider ?? actionScope.provider;
      const resumeTaskId =
        options?.resumeTaskId?.trim() || latestWorkspaceState.activeTaskId || undefined;
      const shouldPrepareWorkspace = !resumeTaskId;

      // Reload session previously only called the service-layer rebuild flow, without syncing workspaceInit state to the UI store.
      // In draft state, later preparation flows would keep reading the old state, and the user would misjudge the rebuild as ineffective.
      // Here initializing/ready/failed is written explicitly, keeping the rebuild state consistent with the session flow.
      sparkSessionStore.setWorkspaceInitState(
        workspaceAbsPath,
        "initializing",
        null,
        workspaceIdentity,
      );
      if (shouldPrepareWorkspace) {
        sparkSessionStore.setConfigOptionsStatus(workspaceAbsPath, "loading", workspaceIdentity);
        // After clicking reload in draft state, if the old error is not cleared the input area keeps showing the previous failure notice,
        // and the user would misjudge this rebuild as failed too. Here the draft error is cleared as the new rebuild round starts.
        sparkSessionStore.setDraftError(workspaceAbsPath, null, workspaceIdentity);
        sparkSessionStore.setTaskState(workspaceAbsPath, "idle", null, workspaceIdentity);
      }

      try {
        await services.sparkTaskService.restartWorkspaceProcess({
          workspacePath: workspaceAbsPath,
          ...(workspaceIdentity ? { workspaceIdentity } : {}),
          provider,
          resumeTaskId,
        });

        if (shouldPrepareWorkspace) {
          const prepareResult = await prepareWorkspaceWithSparkSessionService({
            workspacePath: workspaceAbsPath,
            workspaceIdentity,
            provider,
            sparkSessionService: services.sparkSessionService,
          });

          const latestAfterPrepare = sparkSessionStore.getWorkspaceState(
            workspaceAbsPath,
            workspaceIdentity,
          );
          if (latestAfterPrepare.selectedProvider === provider) {
            const latestAfterResolve = sparkSessionStore.getWorkspaceState(
              workspaceAbsPath,
              workspaceIdentity,
            );
            if (latestAfterResolve.selectedProvider === provider) {
              sparkSessionStore.setConfigOptions(
                workspaceAbsPath,
                prepareResult.configOptions ?? [],
                workspaceIdentity,
              );
              sparkSessionStore.setConfigOptionsStatus(
                workspaceAbsPath,
                "ready",
                workspaceIdentity,
              );
              sparkSessionStore.setSlashCommands(
                workspaceAbsPath,
                prepareResult.slashCommands ?? [],
                workspaceIdentity,
              );
              sparkSessionStore.setDraftError(workspaceAbsPath, null, workspaceIdentity);
            }
          }
        }

        sparkSessionStore.setWorkspaceInitAttempts(workspaceAbsPath, 0, workspaceIdentity);
        sparkSessionStore.setWorkspaceInitState(workspaceAbsPath, "ready", null, workspaceIdentity);

        logger.info(
          `[App] Workspace session rebuild finished workspace=${workspaceAbsPath} provider=${provider} resumeTaskId=${resumeTaskId ?? "<none>"}`,
        );
        toast(intl.formatMessage({ id: "appHeader.reloadSessionSuccess" }));
      } catch (error) {
        const reloadDraftError = buildWorkspaceSessionReloadDraftError(error, {
          workspacePath: workspaceAbsPath,
          provider,
        });
        const message = reloadDraftError.message;
        logger.warn(
          `[App] Workspace session rebuild failed workspace=${workspaceAbsPath} provider=${provider}`,
          {
            resumeTaskId: resumeTaskId ?? null,
            message,
          },
        );
        sparkSessionStore.setWorkspaceInitState(
          workspaceAbsPath,
          "failed",
          message,
          workspaceIdentity,
        );
        if (shouldPrepareWorkspace) {
          sparkSessionStore.setConfigOptionsStatus(workspaceAbsPath, "error", workspaceIdentity);
          // In draft state the old error is cleared before reload; if draftError is not backfilled after a failure,
          // the chat area has only a toast and the user sees no retryable detailed error. Here the standardized error is uniformly backfilled into the input area.
          sparkSessionStore.setDraftError(workspaceAbsPath, reloadDraftError, workspaceIdentity);
        }
        toast(intl.formatMessage({ id: "appHeader.reloadSessionFailed" }));
      } finally {
        setReloadSessionPending(false);
      }
    },
    [
      intl,
      reloadSessionDisabled,
      reloadSessionPending,
      services.sparkTaskService,
      services.sparkSessionService,
      workspaceAbsPath,
      workspaceIdentity,
    ],
  );

  return {
    reloadSessionPending,
    handleReloadSession,
  };
}

/** The two UI entries only submit intent; operation merge and lifecycle facts are managed by the CLI. */
export function useSessionRuntimeRestart(
  workspacePath: string,
  sessionId: string | null | undefined,
  remoteSessionId?: string | null,
  workspaceIdentity?: string,
) {
  const services = useWorkspaceServices(
    workspacePath,
    remoteSessionId ?? undefined,
    workspaceIdentity,
  );
  const { intl } = useSparkIntl();
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const key = `${workspaceIdentity || workspacePath}\0${sessionId ?? ""}`;
  const flight = useRef<{ key: string; promise: Promise<boolean> } | null>(null);
  const restart = useCallback((): Promise<boolean> => {
    if (!sessionId) return Promise.resolve(false);
    if (flight.current?.key === key) return flight.current.promise;
    setPendingKey(key);
    const request = services.sparkAgentService
      .restartSessionRuntime({
        workspacePath,
        sessionId,
        ...(workspaceIdentity ? { workspaceIdentity } : {}),
      })
      .then(
        () => true,
        (error: unknown) => {
          logger.warn("[session-lifecycle] Failed to restart the task", { sessionId, error });
          toast(
            intl.formatMessage({
              id:
                error instanceof Error &&
                error.message.includes("fault.sessionLifecycle.unsupported")
                  ? "taskList.restartUnsupported"
                  : "taskList.restartFailed",
            }),
          );
          return false;
        },
      )
      .finally(() => {
        if (flight.current?.promise === request) {
          flight.current = null;
          setPendingKey(null);
        }
      });
    flight.current = { key, promise: request };
    return request;
  }, [key, services.sparkAgentService, workspacePath, workspaceIdentity, sessionId, intl]);
  return { restart, pending: pendingKey === key };
}
