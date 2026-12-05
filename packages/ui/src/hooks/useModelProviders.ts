import { useState, useCallback, useMemo, useRef } from "react";
import type { ProviderSettingsFormProvider } from "@/lib/providerSettingsFormTypes.js";
import type { ModelConnectivityResult } from "@spark/shared";
import type { ProviderSettingsView } from "@spark/services";
import { useServices } from "@/hooks/useServices.js";
import { logger } from "@/logger.js";
import { useProviderSettingsServiceView } from "@/hooks/useProviderSettingsView.js";
import {
  projectProviderSettingsViewToFormProviders,
  resolveProviderSettingsFormProviders,
  resolveProviderOrdering,
} from "@/lib/providerSettingsFormProjection.js";
import { persistProviderDisplayOrder } from "@/lib/providerDisplayOrderPersistence.js";
import { persistPersonalProviderDeletion } from "@/lib/providerPersonalPersistence.js";
import { persistPersonalProvider } from "@/lib/providerPersonalSave.js";
import type { ProviderOrderView } from "@/lib/modelProviderOrdering.js";

export function useModelProviders(target: {
  workspacePath: string;
  workspaceIdentity?: string;
  /** The local cwd used by the connectivity test of local Provider Settings; the remote activation path is not reused. */
  connectivityWorkspacePath?: string;
  /** On remote activation it must not fall back to the remote workspacePath; when there is no local cwd, the conversation directory of the local Host is used. */
  connectivityWorkspaceRequired?: boolean;
  /** The localized error text shown to the user when even the local Host cannot provide a conversation directory. */
  connectivityUnavailableMessage?: string;
}) {
  const { providerSettingsService, fileService } = useServices();
  const providerSettingsRead = useProviderSettingsServiceView(providerSettingsService);
  const providerSettingsView =
    providerSettingsRead.state.status === "ready" ? providerSettingsRead.state.view : null;
  const effectiveModelProviders = useMemo(
    () =>
      resolveProviderSettingsFormProviders({
        view: providerSettingsView,
      }),
    [providerSettingsView],
  );
  const providerOrdering = useMemo(
    () =>
      resolveProviderOrdering({
        view: providerSettingsView,
        providers: effectiveModelProviders,
      }),
    [effectiveModelProviders, providerSettingsView],
  );
  const commitProviderSettingsView = useCallback(
    (view: ProviderSettingsView): void => {
      // The return value of a remote mutation is the authoritative View after the target Environment has refreshed,
      // and relying only on onDidChange would leave a pre-deletion UI snapshot when the attachment changes generation or an event is lost.
      // The returned View is committed uniformly at the Hook boundary, and the Service/revision guard is still done by useProviderSettingsServiceView.
      providerSettingsRead.commit(view);
    },
    [providerSettingsRead.commit],
  );
  const [refreshing, setRefreshing] = useState(false);
  const latestRefreshTokenRef = useRef(0);

  const refresh = useCallback(async () => {
    const refreshToken = latestRefreshTokenRef.current + 1;
    latestRefreshTokenRef.current = refreshToken;
    setRefreshing(true);
    try {
      // Spark: a refresh that waits on an unreachable server must not keep the list on "Loading" forever.
      let timer: ReturnType<typeof setTimeout> | undefined;
      const view = await Promise.race([
        providerSettingsService.refresh("settings-manual"),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("Provider refresh timed out after 20 s")), 20_000);
        }),
      ]).finally(() => {
        if (timer !== undefined) clearTimeout(timer);
      });
      commitProviderSettingsView(view);
    } catch (err) {
      logger.error("[useModelProviders] Failed to load the model providers", err);
    } finally {
      // When the user triggers refresh in quick succession, an old request may return first.
      // Without a token guard, the old request's finally would set refreshing to false early, making the title's loading hint flicker.
      if (refreshToken === latestRefreshTokenRef.current) {
        setRefreshing(false);
      }
    }
  }, [commitProviderSettingsView, providerSettingsService]);

  const saveProvider = useCallback(
    async (provider: ProviderSettingsFormProvider) => {
      // A newly created Provider has not yet entered the Registry, so naturally it does not appear in the current Settings View either.
      // The save boundary allows the inheritance layer to be missing, and builds a complete config directly from the new-creation form.
      const savedView = await persistPersonalProvider({ provider, providerSettingsService });
      commitProviderSettingsView(savedView);
      return projectProviderSettingsViewToFormProviders(savedView);
    },
    [commitProviderSettingsView, providerSettingsService],
  );

  const createPersonalProvider = useCallback(
    async (input?: Parameters<typeof providerSettingsService.createPersonalProvider>[0]) => {
      const created = await providerSettingsService.createPersonalProvider(input);
      commitProviderSettingsView(created.view);
      return created;
    },
    [commitProviderSettingsView, providerSettingsService],
  );

  const addPersonalModel = useCallback(
    (
      providerId: string,
      modelId: string,
      config: ProviderSettingsFormProvider["models"][number]["personalConfig"],
      useRecommendedConfig?: boolean,
    ) =>
      providerSettingsService
        .addPersonalModel(providerId, modelId, config, useRecommendedConfig)
        .then((view) => {
          commitProviderSettingsView(view);
          return view;
        }),
    [commitProviderSettingsView, providerSettingsService],
  );

  const savePersonalModelDraft = useCallback(
    async (input: Parameters<typeof providerSettingsService.savePersonalModelDraft>[0]) => {
      const view = await providerSettingsService.savePersonalModelDraft(input);
      commitProviderSettingsView(view);
      return view;
    },
    [commitProviderSettingsView, providerSettingsService],
  );

  const setPersonalModelEnabled = useCallback(
    async (providerId: string, modelId: string, enabled: boolean) => {
      const view = await providerSettingsService.setPersonalModelEnabled(
        providerId,
        modelId,
        enabled,
      );
      commitProviderSettingsView(view);
      return view;
    },
    [commitProviderSettingsView, providerSettingsService],
  );

  const deletePersonalModel = useCallback(
    async (providerId: string, modelId: string) => {
      const view = await providerSettingsService.deletePersonalModel(providerId, modelId);
      commitProviderSettingsView(view);
      return view;
    },
    [commitProviderSettingsView, providerSettingsService],
  );

  const deleteProvider = useCallback(
    async (id: string) => {
      const view = await persistPersonalProviderDeletion({
        providerId: id,
        providerSettingsService,
      });
      commitProviderSettingsView(view);
    },
    [commitProviderSettingsView, providerSettingsService],
  );

  const reorderProviderModels = useCallback(
    async (providerId: string, modelIds: readonly string[]) => {
      const view = await providerSettingsService.reorderPersonalModels(providerId, modelIds);
      commitProviderSettingsView(view);
    },
    [commitProviderSettingsView, providerSettingsService],
  );

  const saveDisplayOrder = useCallback(
    async (state: ProviderOrderView) => {
      const normalizedState: ProviderOrderView = {
        providerIds: [...new Set(state.providerIds.map((id) => id.trim()).filter(Boolean))],
      };
      try {
        const view = await persistProviderDisplayOrder({
          state: normalizedState,
          providerSettingsService,
        });
        commitProviderSettingsView(view);
      } catch (err) {
        logger.warn("[useModelProviders] Failed to save the Personal Provider order", err);
        throw err;
      }
    },
    [commitProviderSettingsView, providerSettingsService],
  );

  const testModelConnectivity = useCallback(
    async (providerId: string, modelId: string): Promise<ModelConnectivityResult> => {
      // On remote activation target.workspacePath is a remote path and must not be used as the local Agent cwd.
      const remoteActive = Boolean(
        target.connectivityWorkspaceRequired || target.workspaceIdentity?.trim(),
      );
      let workspacePath =
        target.connectivityWorkspacePath?.trim() || (remoteActive ? "" : target.workspacePath);
      if (!workspacePath.trim()) {
        // Bug root cause (ZCT-2112556538453495808): the old logic recognized only opened local tabs, and when only a remote project was open
        // it directly reported "local workspace unavailable". The Provider config is a local global config and the test does not depend on a project; the local Host
        // always has its own conversation directory (when a remote recovery starts, the Host also uses it to prepare the session library), so the Host resolves and creates it,
        // and the UI neither builds the path nor hands a remote path to the local machine.
        try {
          workspacePath = (await fileService.ensureConversationWorkspace()).path;
        } catch (err) {
          logger.warn("[useModelProviders] Failed to resolve the local conversation folder, cannot test model connectivity", err);
          return {
            success: false,
            error: {
              message:
                target.connectivityUnavailableMessage ??
                "A local workspace is unavailable for connectivity testing.",
            },
          };
        }
      }
      return providerSettingsService.testModelConnectivity({
        workspacePath,
        providerId,
        modelId,
      });
    },
    [
      fileService,
      providerSettingsService,
      target.connectivityUnavailableMessage,
      target.connectivityWorkspacePath,
      target.connectivityWorkspaceRequired,
      target.workspacePath,
      target.workspaceIdentity,
    ],
  );

  return {
    modelProviders: effectiveModelProviders,
    providerTemplates: providerSettingsView?.providerTemplates ?? [],
    displayOrder: providerOrdering.displayOrder,
    reorderableProviderIds: providerOrdering.reorderableProviderIds,
    loading: providerSettingsRead.state.status === "loading",
    loadError:
      providerSettingsRead.state.status === "error" ? providerSettingsRead.state.error : null,
    reload: providerSettingsRead.reload,
    refreshing,
    refresh,
    saveProvider,
    createPersonalProvider,
    addPersonalModel,
    savePersonalModelDraft,
    setPersonalModelEnabled,
    deletePersonalModel,
    deleteProvider,
    reorderProviderModels,
    saveDisplayOrder,
    testModelConnectivity,
    providerSettingsView,
  };
}
