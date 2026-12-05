import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SparkProvider } from "@spark/shared";
import { logger } from "@/logger.js";
import { shouldEnableWorkspaceRpc } from "@/lib/workspaceRpcAvailability.js";
import { useSparkTaskService } from "@/hooks/useSparkTaskService.js";
import { useRemoteWorkspaceSessionStore } from "@/store/remoteWorkspaceSessionStore.js";
import { useResolvedRemoteWorkspaceSessionId } from "@/hooks/useResolvedRemoteWorkspaceSessionId.js";
import type { ISparkTaskService } from "@spark/services";

interface WorkspaceProviderConfigFileState {
  path: string | null;
  exists: boolean;
  loading: boolean;
  error: string | null;
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message || error.name || String(error);
  }

  if (typeof error === "object" && error !== null && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message.length > 0) {
      return message;
    }
  }

  return String(error);
}

const INITIAL_STATE: WorkspaceProviderConfigFileState = {
  path: null,
  exists: false,
  loading: true,
  error: null,
};

type WorkspaceProviderConfigServiceScope = "workspace" | "base";

export function resolveWorkspaceProviderConfigSparkService(params: {
  configuredServiceScope: WorkspaceProviderConfigServiceScope;
  workspaceSparkService: ISparkTaskService;
  baseSparkService: ISparkTaskService | null;
  remoteSessionId: string | null;
}): ISparkTaskService | null {
  if (params.configuredServiceScope === "workspace") {
    return params.workspaceSparkService;
  }

  if (params.baseSparkService) {
    return params.baseSparkService;
  }

  // Bugfix: under a remote workspace, if it mistakenly falls back to workspaceSparkService,
  // "Go to config" reads a remote absolute path (such as /root/...) that the local machine cannot open correctly.
  // Here, in a remote session, baseSparkService is strictly required: wait until it is ready instead of risking the wrong fallback.
  if (params.remoteSessionId) {
    return null;
  }

  return params.workspaceSparkService;
}

/**
 * Reads the main config file path of the current workspace + provider.
 *
 * The path rule is always obtained through sparkTaskService, so the UI layer never assembles provider config paths itself.
 */
export function useWorkspaceProviderConfigFile(
  workspacePath: string,
  provider: SparkProvider,
  preferredRemoteSessionId?: string | null,
  workspaceIdentity?: string,
  options?: {
    serviceScope?: "workspace" | "base";
    enabled?: boolean;
  },
) {
  const workspaceSparkService = useSparkTaskService(
    workspacePath,
    preferredRemoteSessionId,
    workspaceIdentity,
  );
  const configuredServiceScope = options?.serviceScope ?? "workspace";
  const enabled = options?.enabled ?? true;
  const remoteSessionId = useResolvedRemoteWorkspaceSessionId(
    workspacePath,
    preferredRemoteSessionId,
    workspaceIdentity,
  );
  const baseSparkService = useRemoteWorkspaceSessionStore(
    (state) => state.baseServices?.sparkTaskService ?? null,
  );
  const workspaceRpcEnabled = shouldEnableWorkspaceRpc({
    workspaceIdentity,
    remoteSessionId,
  });
  const sparkTaskService = resolveWorkspaceProviderConfigSparkService({
    configuredServiceScope,
    workspaceSparkService,
    baseSparkService,
    remoteSessionId,
  });
  const zcodeServiceScope =
    configuredServiceScope === "base"
      ? "base"
      : remoteSessionId && workspaceSparkService !== baseSparkService
        ? "remote"
        : "base";
  const [state, setState] =
    useState<WorkspaceProviderConfigFileState>(INITIAL_STATE);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const requestVersionRef = useRef(0);

  const refresh = useCallback(() => {
    setRefreshVersion((current) => current + 1);
  }, []);

  useEffect(() => {
    let disposed = false;

    if (!workspacePath || !enabled || !workspaceRpcEnabled) {
      requestVersionRef.current += 1;
      // Bugfix: when restoring a disconnected remote workspace, the provider config path read must not hit the disconnected proxy
      // before the remote session is bound, otherwise SPARK_REMOTE_WORKSPACE_DISCONNECTED gets recorded as a config read failure.
      setState({
        path: null,
        exists: false,
        loading: false,
        error: null,
      });
      return () => {
        disposed = true;
      };
    }

    if (!sparkTaskService) {
      requestVersionRef.current += 1;
      setState({
        path: null,
        exists: false,
        loading: true,
        error: null,
      });
      return () => {
        disposed = true;
      };
    }

    const requestVersion = requestVersionRef.current + 1;
    requestVersionRef.current = requestVersion;

    // Bugfix: if the old path were kept across a provider switch, the user could click the previous provider's config file before the new request returns.
    // Here path/exists are cleared immediately when the request is issued, and requestVersion accepts only the latest response, so no stale result is written back.
    setState({
      path: null,
      exists: false,
      loading: true,
      error: null,
    });

    logger.info(
      `[useWorkspaceProviderConfigFile] Started reading the provider config path workspace=${workspacePath} provider=${provider} scope=${zcodeServiceScope} session=${remoteSessionId ?? "none"}`,
    );

    void sparkTaskService
      .getWorkspaceProviderConfigFile({
        workspacePath,
        ...(workspaceIdentity ? { workspaceIdentity } : {}),
        provider,
      })
      .then((result) => {
        if (disposed || requestVersionRef.current !== requestVersion) {
          return;
        }

        logger.info(
          `[useWorkspaceProviderConfigFile] Read the provider config path workspace=${workspacePath} provider=${provider} scope=${zcodeServiceScope} session=${remoteSessionId ?? "none"} exists=${result.exists} path=${result.path}`,
        );

        setState({
          path: result.path,
          exists: result.exists,
          loading: false,
          error: null,
        });
      })
      .catch((error: unknown) => {
        if (disposed || requestVersionRef.current !== requestVersion) {
          return;
        }

        const message = getErrorMessage(error);
        logger.warn("[useWorkspaceProviderConfigFile] Failed to read the provider config path", {
          workspacePath,
          provider,
          scope: zcodeServiceScope,
          remoteSessionId,
          error: message,
        });
        setState({
          path: null,
          exists: false,
          loading: false,
          error: message,
        });
      });

    return () => {
      disposed = true;
    };
  }, [
    sparkTaskService,
    zcodeServiceScope,
    enabled,
    provider,
    refreshVersion,
    remoteSessionId,
    workspaceIdentity,
    workspacePath,
    workspaceRpcEnabled,
  ]);

  // Bugfix: the provider config state keeps being passed through as Shell/Header/Menu props.
  // When the fields have not changed, reuse the returned object, so an unrelated parent rerender does not make downstream memo components misjudge the config state as changed.
  return useMemo(
    () => ({
      ...state,
      refresh,
    }),
    [refresh, state],
  );
}
