import { useEffect, useMemo } from "react";
import type { DeviceSyncResult, SourceServerWorkspaceHistoryEntry } from "@spark/shared";
import {
  formatRemoteConnectionDescription,
  formatRemoteDeviceName,
  resolveRemoteConnectionPresentation,
  type RemoteConnectionPresentationInput,
} from "@/lib/remoteConnectionPresentation.js";
import { logger } from "@/logger.js";
import {
  ensureSourceSettingsServices,
  useSourceSettingsServices,
} from "@/store/sourceSettingsServiceStore.js";
import { isWorkspaceTab } from "@/store/tabStore.js";
import { useTabStore } from "@/store/TabStoreProvider.js";
import type {
  DataSyncCategoryId,
  DataSyncDeviceSummary,
  DataSyncWorkspaceMapping,
  IDeviceSyncStateService,
  IServiceAccessor,
} from "@/data-sync/contract.js";
import { DataSyncDialog } from "@/data-sync/ui/DataSyncDialog.js";

/** Shared by the device row and the entry: the name and "transport · address" come from the same display input of the management snapshot. */
export function toDataSyncDeviceSummary(
  sourceServerId: string,
  input: RemoteConnectionPresentationInput,
  fallbackName?: string,
): DataSyncDeviceSummary {
  return {
    sourceServerId,
    name: formatRemoteDeviceName(input.target, input.displayName) ?? fallbackName ?? sourceServerId,
    description: formatRemoteConnectionDescription(input.target),
    ...(input.target ? { remoteKind: input.target.kind } : {}),
  };
}

/** Whether the device is online: consistent with the device row's "connected" judgment, taken only from the management snapshot. */
export function isDataSyncDeviceOnline(input: RemoteConnectionPresentationInput): boolean {
  return resolveRemoteConnectionPresentation(input).status === "online";
}

/** Written into the device sync state at the end of each push; it is the sole data source of the device row's "last synced". */
export async function recordDataSyncResult(
  service: IDeviceSyncStateService | undefined,
  sourceServerId: string,
  result: DeviceSyncResult,
): Promise<void> {
  if (!service) return;
  try {
    await service.recordDeviceSyncResult({ sourceServerId, result });
  } catch (error) {
    logger.warn("[DataSync] Failed to write the device sync state", {
      sourceServerId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * The remote side uses only the device's source-settings attachment: it does not open a workspace tab, nor create a new Host, connection, or Agent.
 * The attachment is detached by the Host when the device goes offline; once the device is back online it is requested again here, and the dialog reloads under the new generation.
 */
export function DataSyncDialogContainer(props: {
  device: DataSyncDeviceSummary;
  online: boolean;
  workspaceHistory?: readonly SourceServerWorkspaceHistoryEntry[];
  sourceServices: IServiceAccessor;
  requestSourceSettingsAttachment?: (sourceServerId: string) => Promise<{ attachmentId: string }>;
  initialCategory?: DataSyncCategoryId;
  workspace?: DataSyncWorkspaceMapping;
  minimized: boolean;
  onMinimizedChange(minimized: boolean): void;
  onClose(): void;
  onPushFinished(result: DeviceSyncResult): Promise<void>;
}) {
  const { sourceServerId } = props.device;
  const targetServices = useSourceSettingsServices(sourceServerId);
  const tabs = useTabStore((state) => state.tabs);
  const workspaceTabs = useMemo(() => tabs.filter(isWorkspaceTab), [tabs]);
  const { online } = props;
  const request = props.requestSourceSettingsAttachment;

  useEffect(() => {
    if (!online || targetServices || !request) return;
    ensureSourceSettingsServices(sourceServerId, request).catch((error: unknown) =>
      logger.warn("[DataSync] Failed to request the device config connection", {
        sourceServerId,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  }, [online, request, sourceServerId, targetServices]);

  return (
    <DataSyncDialog
      open
      minimized={props.minimized}
      onMinimizedChange={props.onMinimizedChange}
      device={props.device}
      online={online}
      sourceServices={props.sourceServices}
      targetServices={targetServices}
      workspaceHistory={props.workspaceHistory}
      workspaceTabs={workspaceTabs}
      initialCategory={props.initialCategory}
      workspace={props.workspace}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
      onPushFinished={props.onPushFinished}
    />
  );
}
