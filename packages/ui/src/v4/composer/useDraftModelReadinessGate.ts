import { useCallback, useEffect, useMemo, useState } from "react";
import { isSparkAgentProvider, SPARK_AGENT_PROVIDER, type SparkProvider } from "@spark/shared";
import type { IModelSelectionService, ModelSelectionView } from "@spark/services";
import {
  buildModelConfigMissingUiError,
  type ModelConfigMissingUiError,
} from "@/lib/chatPrepareError.js";
import { logger } from "@/logger.js";

type DraftModelReadinessStatus = "checking" | "ready" | "missing" | "check-failed";

interface DraftModelReadinessState {
  scope: object;
  status: DraftModelReadinessStatus;
  dismissed: boolean;
}

export interface DraftModelReadinessGate {
  /** Entering workspace prepare/prewarm is allowed only when readiness is confirmed or the check itself is unavailable. */
  agentStartupAllowed: boolean;
  error: ModelConfigMissingUiError | null;
  dismissError(): void;
  /** The authoritative recheck of first-send admission; false means keep the composer and return blocked. */
  ensureReadyForSend(): Promise<boolean>;
  /** When the Host gate is hit in a race after the UI recheck, project the same error back onto the draft banner. */
  markProviderNotReady(): void;
}

export function resolveModelSelectionReadinessStatus(
  view: ModelSelectionView,
): Extract<DraftModelReadinessStatus, "ready" | "missing"> {
  return view.providers.some((provider) => provider.models.length > 0) ? "ready" : "missing";
}

/**
 * Provider/model admission of a V4 draft.
 *
 * The V4 migration deleted the renderer readiness gate of the old useWorkspacePrepare; the first send of a draft
 * registers a pending command first, and then the Host rejects it with provider_not_ready. That deterministic rejection was later
 * misjudged as unknown by the recovery ledger. The UI front gate is restored here; the Host gate keeps handling process-level race fallback.
 */
export function useDraftModelReadinessGate(params: {
  workspacePath: string;
  workspaceIdentity?: string;
  provider?: SparkProvider;
  sessionId: string | null;
  modelSelectionService: Pick<IModelSelectionService, "getView" | "onDidChange">;
}): DraftModelReadinessGate {
  const { workspacePath, workspaceIdentity, provider, sessionId, modelSelectionService } = params;
  const workspaceKey = workspaceIdentity?.trim() || workspacePath;
  const displayProvider = provider ?? SPARK_AGENT_PROVIDER;
  const enabled = sessionId === null && isSparkAgentProvider(displayProvider);
  const gateKey = `${workspaceKey}\u0000${displayProvider}`;
  const scope = useMemo(() => ({ gateKey }), [enabled, gateKey, modelSelectionService]);
  const [state, setState] = useState<DraftModelReadinessState>(() => ({
    scope,
    status: enabled ? "checking" : "ready",
    dismissed: false,
  }));
  // The first frame of entering a new draft cannot reuse the formal session's ready, otherwise prewarm is created first and the effect then changes to checking,
  // which would immediately reclaim the in-flight creation. The check result belongs only to this lifecycle, and an old recheck also must not overwrite a new draft.
  const effectiveState: DraftModelReadinessState =
    state.scope === scope
      ? state
      : { scope, status: enabled ? "checking" : "ready", dismissed: false };
  if (state.scope !== scope) setState(effectiveState);

  const commitStatus = useCallback(
    (status: DraftModelReadinessStatus, options: { revealMissing?: boolean } = {}) => {
      setState((current) =>
        current.scope !== scope
          ? current
          : {
              scope,
              status,
              dismissed:
                status === "missing"
                  ? options.revealMissing
                    ? false
                    : current.status === "missing"
                      ? current.dismissed
                      : false
                  : false,
            },
      );
    },
    [scope],
  );

  useEffect(() => {
    if (!enabled) {
      commitStatus("ready");
      return;
    }

    commitStatus("checking");
    let disposed = false;
    let registryEventVersion = 0;
    const applyStatus = (status: DraftModelReadinessStatus) => {
      if (disposed) return;
      commitStatus(status);
    };
    const subscription = modelSelectionService.onDidChange((view) => {
      registryEventVersion += 1;
      applyStatus(resolveModelSelectionReadinessStatus(view));
    });
    const initialReadVersion = registryEventVersion;
    void modelSelectionService
      .getView()
      .then((view) => {
        // When a read initiated before the change event returns after it, the event snapshot is updated; an old read is forbidden from overwriting the new state.
        if (registryEventVersion !== initialReadVersion) return;
        applyStatus(resolveModelSelectionReadinessStatus(view));
      })
      .catch((error) => {
        handleReadinessFailure(error);
      });

    function handleReadinessFailure(error: unknown) {
      if (disposed) return;
      // A registry read exception does not equal "really no model". Keep the Host gate as the fallback, to avoid showing a transient failure of the
      // app-global service wrongly as a user configuration problem.
      commitStatus("check-failed");
      logger.warn("[v4-draft-readiness] The provider registry check failed, falling back to the Host gate", {
        error: error instanceof Error ? error.message : String(error),
        workspaceKey,
      });
    }

    return () => {
      disposed = true;
      subscription?.dispose();
    };
  }, [commitStatus, enabled, modelSelectionService, workspaceKey]);

  const markProviderNotReady = useCallback(() => {
    commitStatus("missing", { revealMissing: true });
  }, [commitStatus]);

  const ensureReadyForSend = useCallback(async (): Promise<boolean> => {
    if (!enabled) return true;
    try {
      const view = await modelSelectionService.getView();
      const status = resolveModelSelectionReadinessStatus(view);
      commitStatus(status, { revealMissing: status === "missing" });
      if (status === "missing") {
        logger.info("[v4-draft-readiness] No usable provider/model, the draft first send is rejected at UI admission", {
          providerCount: view.providers.length,
          revision: view.revision,
          workspaceKey,
        });
        return false;
      }
      return true;
    } catch (error) {
      // Consistent with the mount check: a failed registry read does not pose as "no model", and the Host start gate keeps deciding.
      commitStatus("check-failed");
      logger.warn("[v4-draft-readiness] The provider registry recheck at first send failed, falling back to the Host gate", {
        error: error instanceof Error ? error.message : String(error),
        workspaceKey,
      });
      return true;
    }
  }, [commitStatus, enabled, modelSelectionService, workspaceKey]);

  const error = useMemo(
    () =>
      enabled && effectiveState.status === "missing" && !effectiveState.dismissed
        ? buildModelConfigMissingUiError()
        : null,
    [effectiveState.dismissed, effectiveState.status, enabled],
  );

  const dismissError = useCallback(() => {
    setState((current) =>
      current.scope === scope && current.status === "missing"
        ? { ...current, dismissed: true }
        : current,
    );
  }, [scope]);

  return {
    agentStartupAllowed:
      !enabled || effectiveState.status === "ready" || effectiveState.status === "check-failed",
    error,
    dismissError,
    ensureReadyForSend,
    markProviderNotReady,
  };
}
