import { useEffect, useMemo, useRef } from "react";
import type { ICodingPlanSubscriptionService, ISparkAgentService } from "@spark/services";
import type { DynamicWorkflowMode } from "@spark/shared";
import { logger } from "@/logger.js";
import {
  useDynamicWorkflowAvailabilityStore,
  type DynamicWorkflowAvailabilitySnapshot,
} from "@/store/dynamicWorkflowAvailabilityStore.js";

/**
 * Reads the dynamic workflow gray-release snapshot.
 * Read-only and triggers no request: fetching is the sole responsibility of the loader in Root. Consumers (the automation page, the run panel) may sit
 * inside a workspace-level ServiceProvider (the accessor of a remote Host), and letting them each fetch would overwrite the app-level copy.
 */
export function useDynamicWorkflowAvailability(): DynamicWorkflowAvailabilitySnapshot {
  // Subscribe field by field: a selector returning an object literal is a new reference each time, and useSyncExternalStore would judge it as changed.
  const status = useDynamicWorkflowAvailabilityStore((state) => state.status);
  const enabled = useDynamicWorkflowAvailabilityStore((state) => state.enabled);
  const config = useDynamicWorkflowAvailabilityStore((state) => state.config);
  return useMemo(() => ({ status, enabled, config }), [config, enabled, status]);
}

/**
 * App-session-level fetching, mounted once in Root. When the service changes (mobile `/remote` finishes the workspace bridge) it retries;
 * for the rules of fetching and failure retry see dynamicWorkflowAvailabilityStore.
 */
export function useDynamicWorkflowAvailabilityLoader(
  service: ICodingPlanSubscriptionService,
): void {
  const ensureLoaded = useDynamicWorkflowAvailabilityStore((state) => state.ensureLoaded);
  useEffect(() => {
    void ensureLoaded(service);
  }, [ensureLoaded, service]);
}

/**
 * Sync after the user's choice changes (docs/dynamic-workflow/launch.md "The user's choice"), mounted once in Root.
 * The settings file is the only source of the choice; after any window writes, the shared settings broadcast makes the Root of every window read the new value,
 * and each notifies this window's Host (forwarding to the remote Host, queuing a resend of the CLI policy), and the Host records the choice and returns, then the snapshot is re-read;
 * it does not wait for the CLI to answer, and when the CLI is busy the UI does not stay on the old mode.
 *   - The first value read is only a baseline: the Host reads the settings file itself at startup and needs no signal;
 *   - Multiple changes are serialized: the next round starts only after the previous "signal → re-read" finishes, so a slow re-read does not overwrite a newer result;
 *   - The snapshot is still re-read when the Host sync fails: the snapshot follows what the Host currently computes.
 */
export function useDynamicWorkflowUserModeSync(params: {
  settingsLoaded: boolean;
  userMode: DynamicWorkflowMode | undefined;
  sparkAgentService: Pick<ISparkAgentService, "syncDynamicWorkflowUserMode">;
  codingPlanSubscriptionService: ICodingPlanSubscriptionService;
}): void {
  const { settingsLoaded, userMode, sparkAgentService, codingPlanSubscriptionService } = params;
  const reload = useDynamicWorkflowAvailabilityStore((state) => state.reload);
  const observedRef = useRef<{ userMode: DynamicWorkflowMode | undefined } | null>(null);
  const chainRef = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => {
    if (!settingsLoaded) return;
    const observed = observedRef.current;
    observedRef.current = { userMode };
    if (observed === null || observed.userMode === userMode) return;
    chainRef.current = chainRef.current.then(async () => {
      try {
        await sparkAgentService.syncDynamicWorkflowUserMode(userMode ? { mode: userMode } : {});
      } catch (error) {
        logger.warn("[dynamic-workflow] Failed to sync the user's choice to the Host", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
      await reload(codingPlanSubscriptionService);
    });
  }, [codingPlanSubscriptionService, reload, settingsLoaded, userMode, sparkAgentService]);
}
