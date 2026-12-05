import { completeNewModelSelection } from "@spark/provider";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  useBaseWorkspaceServices,
  useWorkspaceServicesResolution,
} from "@/hooks/useWorkspaceServices.js";
import { useSettings } from "@/hooks/useSettingService.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { persistProviderFamilyConnection } from "@/lib/providerFamilyConnectionTransition.js";
import {
  chooseConnectionModel,
  composerConnectionKey,
  type ComposerConnection,
} from "@/lib/composerPlanGroups.js";
import { buildRegistryModelSelectGroups } from "@/lib/modelSelectionGroups.js";
import { decodeCustomModelValue } from "@/lib/sparkCustomModelValue.js";
import { logger } from "@/logger.js";
import type { ModelSelectionView, ProviderSettingsView } from "@spark/services";
import {
  parseRemoteWorkspaceIdentity,
  resolveModelProviderFamilySpecByProviderId,
  type ProviderFamilyConnectionSelection,
  type SparkProvider,
} from "@spark/shared";

export function useComposerConnectionSwitch({
  workspacePath,
  workspaceIdentity,
  agentProvider,
  normalizedValue,
  currentReasoningLevel,
  onSelectModel,
  onPendingChange,
  scopeId,
  waitForPresentation = false,
  presentationStatus = "ready",
  presentationRevision,
  presentationErrorRevision,
  refreshPresentation,
}: {
  workspacePath: string;
  workspaceIdentity?: string;
  agentProvider: SparkProvider;
  normalizedValue: string;
  currentReasoningLevel?: string;
  onSelectModel: (value: string, reasoningLevel?: string) => void | Promise<void>;
  onPendingChange?: (pending: boolean) => void;
  scopeId?: string;
  waitForPresentation?: boolean;
  presentationStatus?: "ready" | "loading" | "error" | "unavailable";
  presentationRevision?: number;
  presentationErrorRevision?: number;
  refreshPresentation?: () => Promise<unknown>;
}) {
  const base = useBaseWorkspaceServices();
  const { services: target, rpcReady } = useWorkspaceServicesResolution(
    workspacePath,
    undefined,
    workspaceIdentity,
  );
  const { update, refresh: refreshSettings } = useSettings({ services: base });
  const { intl } = useSparkIntl();
  const workspaceKey = workspaceIdentity?.trim() || workspacePath;
  const token = useMemo(() => ({}), [target, base, workspaceKey, scopeId]);
  const owner = useRef({ token, mounted: true });
  owner.current = { token, mounted: true };
  const inFlight = useRef(false);
  const [state, setState] = useState<{
    pending: boolean;
    error: string | null;
    previousKey?: string;
    expectedValue?: string;
    expectedRevision?: number;
  }>({
    pending: false,
    error: null,
  });
  // Root cause: the connection refresh finished before model selection, and the old implementation only locked the menu, so a send could still freeze the old provider.
  // Notify the submit gate synchronously; completion is still based on this owner's display receipt, with no separate timer.
  useLayoutEffect(() => {
    onPendingChange?.(state.pending);
  }, [state.pending, onPendingChange]);
  useLayoutEffect(() => () => onPendingChange?.(false), [onPendingChange]);
  useEffect(() => {
    setState({ pending: false, error: null });
    inFlight.current = false;
    return () => {
      owner.current.mounted = false;
    };
  }, [target, base, workspaceKey, scopeId]);
  useEffect(() => {
    if (!state.expectedValue) return;
    if (
      presentationStatus === "error" ||
      presentationStatus === "unavailable" ||
      // Reason: an old ready may keep the catalog, but a failed target refresh must be the terminal state of this switch.
      (presentationErrorRevision !== undefined &&
        state.expectedRevision !== undefined &&
        presentationErrorRevision >= state.expectedRevision)
    ) {
      inFlight.current = false;
      setState({
        pending: false,
        error: intl.formatMessage({ id: "chat.toolbar.connection.switchFailed" }),
      });
    } else if (presentationStatus === "ready") {
      // Reason: the selection owner keeps the old ready while re-reading; only the arrival of the target catalog version counts as this switch's display receipt.
      if (
        presentationRevision !== undefined &&
        state.expectedRevision !== undefined &&
        presentationRevision < state.expectedRevision
      )
        return;
      // Reason: the RPC completes earlier than the Renderer's selection re-resolution; ending loading early would expose a frame mixing old and new catalogs.
      inFlight.current = false;
      // Reason: a valid selection may be filtered or rewritten by another draft; a ready mismatch must also end the wait, and must not lock the toolbar forever.
      const matched = normalizedValue === state.expectedValue;
      if (!matched)
        logger.lifecycle.warn("[composer-connection] The displayed selection does not match the target", {
          expectedValue: state.expectedValue,
          normalizedValue,
        });
      setState({
        pending: false,
        error: matched ? null : intl.formatMessage({ id: "chat.toolbar.connection.switchFailed" }),
      });
    }
  }, [
    state.expectedValue,
    state.expectedRevision,
    presentationStatus,
    presentationRevision,
    presentationErrorRevision,
    normalizedValue,
    intl,
  ]);
  const select = useCallback(
    async (connection: ComposerConnection, previousKey?: string) => {
      if (inFlight.current || !rpcReady || connection.disabled) return;
      const currentOwner = owner.current;
      const stillCurrent = () =>
        owner.current.mounted && owner.current.token === currentOwner.token;
      inFlight.current = true;
      onPendingChange?.(true);
      setState({ pending: true, error: null, previousKey });
      let awaitingPresentation = false;
      try {
        const connectionKeyOf = (view: ProviderSettingsView) =>
          view.providers.find((p) => p.providerId === connection.providerId)?.accountState
            ?.connectionKey;
        const hasModels = (view: ModelSelectionView) =>
          Boolean(
            buildRegistryModelSelectGroups(agentProvider, view).find(
              (g) => g.key === `registry-provider:${connection.providerId}`,
            )?.items.length,
          );
        const readModels = async (restoring = false) => {
          if (!restoring && !stillCurrent()) throw new Error("Composer connection owner changed");
          // Config writes are managed by the root Host; execution candidates are always read from the target Host, and a local catalog is not faked for the remote.
          const baseView = await base.providerSettingsService.refresh("composer-connection");
          if (target !== base && stillCurrent()) {
            // Root cause (ZCT-2121942668678008832): saving settings only makes the root Host notify Main asynchronously to dispatch; the target refresh
            // only reads the remote's current file and does not wait for a dispatch still on its way (when the lane is busy this one is still in the trailing round). If the remote is read first it is wrongly judged
            // "not synced" and rolled back, and the user keeps losing on retry. It now first waits for the lane's real execution result: a trigger that arrived earlier than this request through the same
            // Host→Main channel makes waitForIdle wait until the trailing round that includes this one ends. With no lane service/device the original behavior is kept.
            const sourceServerId = parseRemoteWorkspaceIdentity(
              workspaceIdentity ?? "",
            )?.sourceServerId;
            const provisioning = base.providerProvisioningStatusService;
            if (!restoring && sourceServerId && provisioning) {
              const lane = await provisioning.getStatus({ sourceServerId, waitForIdle: true });
              if (lane.lane === "present" && lane.lastResult?.outcome === "failed")
                throw new Error(`Provider provisioning failed: ${lane.lastResult.errorCode}`);
            }
            const targetView = await target.providerSettingsService.refresh("composer-connection");
            // Remote config delivery is managed by the existing provisioning owner; an old team may also have a model with the same name,
            // so the account connection identity must be checked, and a non-empty catalog must not be misjudged as the new team having synced.
            const expected = connectionKeyOf(baseView);
            if (!restoring && (!expected || connectionKeyOf(targetView) !== expected))
              throw new Error("Target connection has not synchronized");
          }
          const view = await (stillCurrent() ? target : base).modelSelectionService.getView();
          if (!restoring && !hasModels(view))
            throw new Error("Selected connection has no available models");
          return view;
        };
        // Root cause (ZCT-2118278184274395136): the normal API does not write plan settings, so when switching back to the original plan the connection is already in effect;
        // the old implementation still saved unconditionally (bumping the version even for the same value), so the remote workspace pushed another round of Provisioning,
        // and the target refresh had to wait for it to finish writing, 1.5~8 seconds each time it switched back. When the settings identity, the target identity and the available models are all ready,
        // it does not save and does not wait for the remote sync; if any one is not met it still goes through save → sync → verify below, and when the remote is not synced this save pushes it again.
        const readEffectiveModels = async (selection: ProviderFamilyConnectionSelection) => {
          const settings = await base.settingService.get();
          const saved = settings.providerFamilyConnectionSelections?.[connection.family];
          if (
            settings.providerFamilyDomain !== connection.family ||
            !saved ||
            composerConnectionKey(connection.family, saved) !==
              composerConnectionKey(connection.family, selection)
          )
            return undefined;
          // Root cause (CR-01): the root Host account snapshot is not necessarily resolved by the current settings: after a write in the same window it refreshes asynchronously,
          // and when another window writes, this window's Host receives no notice and does not refresh. Comparing only the root/target caches, if both stay at
          // the old team they would also be judged as in effect, selecting the model from the old team's catalog without an error. The root Host first refreshes to get the current identity;
          // the target Host still reads only the cache and does not wait for remote Provisioning (that is the slow part).
          const baseView = await base.providerSettingsService.refresh("composer-connection");
          if (target !== base) {
            const expected = connectionKeyOf(baseView);
            const targetView = await target.providerSettingsService.getView();
            if (!expected || connectionKeyOf(targetView) !== expected) return undefined;
          }
          const view = await target.modelSelectionService.getView();
          if (!hasModels(view)) return undefined;
          // The original flow relied on the update at save time to refresh the Renderer shared settings snapshot; the fast path does not save, so after another window writes
          // it is still the old team, and the Composer checkmark and the connection label would stay on the old team.
          await refreshSettings();
          return view;
        };
        const effectiveView = connection.selection
          ? await readEffectiveModels(connection.selection)
          : undefined;
        if (!stillCurrent()) return;
        const view =
          effectiveView ??
          (connection.selection
            ? await persistProviderFamilyConnection({
                family: connection.family,
                selection: connection.selection,
                read: () => base.settingService.get(),
                update,
                synchronize: readModels,
              })
            : await target.modelSelectionService.getView());
        if (!stillCurrent()) return;
        const group = buildRegistryModelSelectGroups(agentProvider, view).find(
          (g) => g.key === `registry-provider:${connection.providerId}`,
        );
        const model = chooseConnectionModel(
          group?.items ?? [],
          decodeCustomModelValue(normalizedValue)?.modelName,
        );
        if (!model) throw new Error("Selected connection has no available models");
        logger.debug("[composer-connection] Connection sync finished", {
          providerId: connection.providerId,
          connectionKey: connection.key,
          workspaceKey,
        });
        const source = decodeCustomModelValue(normalizedValue);
        const family = resolveModelProviderFamilySpecByProviderId(source?.providerId ?? "");
        const sameAccountModel =
          connection.selection &&
          family?.id === connection.family &&
          (source?.providerId === family.individualCodingPlanProviderId ||
            source?.providerId === family.teamCodingPlanProviderId) &&
          source?.modelName === model.name;
        // A same-named account model must also commit the Session, keeping the original tier, so a connection switch does not reset the user's choice.
        const selection = completeNewModelSelection(view, {
          providerId: connection.providerId,
          modelId: model.name,
        });
        await onSelectModel(
          model.value,
          sameAccountModel ? currentReasoningLevel : selection?.options?.reasoningLevel,
        );
        if (waitForPresentation) {
          // Reason: reselecting the same connection may produce no catalog event; read the current display owner explicitly each time, and do not consume an old failure receipt.
          await refreshPresentation?.();
          if (!stillCurrent()) return;
          awaitingPresentation = true;
          setState({
            pending: true,
            error: null,
            previousKey,
            expectedValue: model.value,
            expectedRevision: view.revision,
          });
        }
      } catch (error) {
        // A connection switch failure is a low-frequency lifecycle diagnostic, and production replay also needs to keep a clear failure reason.
        logger.lifecycle.warn("[composer-connection] Failed to switch the connection", {
          providerId: connection.providerId,
          workspaceKey,
          error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
          causes:
            error instanceof AggregateError
              ? error.errors.map((cause) => String(cause))
              : undefined,
        });
        if (stillCurrent())
          setState({
            pending: false,
            error: intl.formatMessage({ id: "chat.toolbar.connection.switchFailed" }),
          });
      } finally {
        if (stillCurrent() && !awaitingPresentation) {
          inFlight.current = false;
          setState((previous) => ({ ...previous, pending: false }));
        }
      }
    },
    [
      agentProvider,
      base,
      intl,
      normalizedValue,
      currentReasoningLevel,
      onSelectModel,
      onPendingChange,
      refreshSettings,
      rpcReady,
      target,
      update,
      workspaceIdentity,
      workspaceKey,
      waitForPresentation,
      refreshPresentation,
    ],
  );
  return { ...state, select };
}
