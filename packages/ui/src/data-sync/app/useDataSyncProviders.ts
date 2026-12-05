import { useCallback, useEffect, useRef, useState } from "react";
import type { IServiceAccessor, ProviderProvisioningLaneStatus } from "@/data-sync/contract.js";
import { toDataSyncProviderRows, type DataSyncProviderRow } from "@/data-sync/domain/providers.js";
import { logger } from "@/logger.js";

export type DataSyncProvidersList =
  | { phase: "loading" }
  | { phase: "ready"; rows: DataSyncProviderRow[] }
  | { phase: "error" };

export type DataSyncProvisioningView =
  | { phase: "loading" }
  | { phase: "error" }
  | { phase: "ready"; status: ProviderProvisioningLaneStatus };

export interface DataSyncProvidersState {
  list: DataSyncProvidersList;
  provisioning: DataSyncProvisioningView;
  /** The user clicked "Retry" and the result has not returned. */
  retrying: boolean;
  retry(): void;
}

/**
 * Model provider category (read-only): the provider list of this machine's Personal Layer + the latest result of that device's Provisioning lane.
 * The sole data source of the result is the Main coordinator's lane, read through this machine's Host providerProvisioningStatusService; the page keeps no copy.
 *
 * ```text
 * open / sourceServerId·services·online changes → generation+1
 *   ├─ providerSettingsService.getView() ──▶ list (masked rows)
 *   └─ getStatus(read) ──▶ status
 *        └─ status.running ──▶ getStatus(waitForIdle) ──▶ status (the result of this run)
 * retry ──▶ retrying=true ──▶ retry (trailing sync on the same lane) ──▶ status, retrying=false
 * ```
 *
 * Every status request carries an increasing sequence number, and only the result of the last issued request is used; results arriving late after a generation change are all discarded.
 */
export function useDataSyncProviders(params: {
  sourceServices: IServiceAccessor | undefined;
  sourceServerId: string;
  online: boolean;
}): DataSyncProvidersState {
  const { sourceServices, sourceServerId, online } = params;
  const [list, setList] = useState<DataSyncProvidersList>({ phase: "loading" });
  const [provisioning, setProvisioning] = useState<DataSyncProvisioningView>({
    phase: "loading",
  });
  const [retrying, setRetrying] = useState(false);
  const generationRef = useRef(0);
  const requestSeqRef = useRef(0);
  const laneService = sourceServices?.providerProvisioningStatusService;
  const providerSettingsService = sourceServices?.providerSettingsService;

  const applyStatus = useCallback(
    (
      generation: number,
      request: () => Promise<ProviderProvisioningLaneStatus>,
    ): Promise<ProviderProvisioningLaneStatus | undefined> => {
      const seq = ++requestSeqRef.current;
      return request().then(
        (status) => {
          if (generation !== generationRef.current || seq !== requestSeqRef.current) {
            return undefined;
          }
          setProvisioning({ phase: "ready", status });
          return status;
        },
        (error: unknown) => {
          if (generation === generationRef.current && seq === requestSeqRef.current) {
            setProvisioning({ phase: "error" });
          }
          logger.warn("[DataSync] Failed to read the model provider sync state", {
            error: error instanceof Error ? error.message : String(error),
          });
          return undefined;
        },
      );
    },
    [],
  );

  useEffect(() => {
    const generation = ++generationRef.current;
    setList({ phase: "loading" });
    setProvisioning({ phase: "loading" });
    setRetrying(false);

    if (providerSettingsService) {
      providerSettingsService.getView().then(
        (view) => {
          if (generation === generationRef.current) {
            setList({ phase: "ready", rows: toDataSyncProviderRows(view) });
          }
        },
        (error: unknown) => {
          if (generation === generationRef.current) setList({ phase: "error" });
          logger.warn("[DataSync] Failed to read the local model providers", {
            error: error instanceof Error ? error.message : String(error),
          });
        },
      );
    } else {
      setList({ phase: "error" });
    }

    if (!laneService) {
      // Web / mobile have no local Host Provisioning status service: shown as "no lane", with no retry offered.
      setProvisioning({ phase: "ready", status: { lane: "none" } });
      return;
    }
    void applyStatus(generation, () => laneService.getStatus({ sourceServerId })).then((status) => {
      if (status?.lane === "present" && status.running) {
        void applyStatus(generation, () =>
          laneService.getStatus({ sourceServerId, waitForIdle: true }),
        );
      }
    });
    // Re-read when online changes too: after a device comes back online the lane may have re-registered and completed its first sync.
  }, [applyStatus, laneService, online, providerSettingsService, sourceServerId]);

  const retry = useCallback(() => {
    if (!laneService) return;
    const generation = generationRef.current;
    setRetrying(true);
    void applyStatus(generation, () => laneService.retry({ sourceServerId })).finally(() => {
      if (generation === generationRef.current) setRetrying(false);
    });
  }, [applyStatus, laneService, sourceServerId]);

  return { list, provisioning, retrying, retry };
}
