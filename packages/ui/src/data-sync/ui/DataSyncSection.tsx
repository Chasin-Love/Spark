import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowRightLeft, Info, LoaderCircle, Plug, RotateCcw, Server, Upload } from "lucide-react";
import type { DeviceSyncState, SourceServerManagementSnapshot } from "@spark/shared";
import type {
  DeviceAdditionReturnTarget,
  RemoteConnectionOpenPreference,
} from "@/app-shell/types.js";
import { Button } from "@/components/ui/button.js";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover.js";
import { cn } from "@/components/lib/utils.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import {
  getRemoteDevicePresentationInput,
  resolveRemoteConnectionPresentation,
} from "@/lib/remoteConnectionPresentation.js";
import { logger } from "@/logger.js";
import type { DataSyncDeviceSummary, IDeviceSyncStateService } from "@/data-sync/contract.js";
import { toDataSyncDeviceSummary } from "@/data-sync/ui/DataSyncDialogContainer.js";
import { useDataSyncEntry } from "@/data-sync/ui/DataSyncEntry.js";
import { useDataSyncResultVersion } from "@/data-sync/ui/DataSyncDialogProvider.js";

export interface DataSyncSectionProps {
  snapshot: SourceServerManagementSnapshot | null;
  deviceSyncStateService?: IDeviceSyncStateService;
  /** Open the existing global connection wizard (injected by Root); returning false means the wizard is busy and did not accept this intent. */
  onOpenRemoteConnection?: (preference: RemoteConnectionOpenPreference) => boolean | void;
  /** Open the migration wizard (going straight to step one, "Sessions"), to import to this machine from other AI tools. */
  onOpenMigration?: () => void;
  now?: () => number;
}

/** The device row's connection dimension: offline, connection failure, and the various pending states (install/upgrade/identity/credentials) all go under disconnected. */
type DataSyncDeviceConnection = "online" | "connecting" | "disconnected";

interface DataSyncDeviceRow extends DataSyncDeviceSummary {
  connection: DataSyncDeviceConnection;
  /** The Profile handed to the connection wizard for "Connect", taken from the same Profile as the transport and address. */
  profileId?: string;
}

/** The device row's final display state, also written on the row's data-device-state for E2E assertions. */
type DataSyncDeviceDisplayState = "synced" | "sync-failed" | "connecting" | "disconnected";

const CONNECTION_STATUS_CLASS: Record<DataSyncDeviceConnection, string> = {
  online: "text-success-surface-foreground",
  connecting: "text-progress-surface-foreground",
  disconnected: "text-remote-foreground-muted",
};

function toDeviceConnection(
  status: ReturnType<typeof resolveRemoteConnectionPresentation>["status"],
): DataSyncDeviceConnection {
  if (status === "online") return "online";
  if (status === "connecting") return "connecting";
  return "disconnected";
}

/**
 * Devices come from this machine's Source Server management snapshot: installed, and with at least one non-retired Connection Profile.
 * A dev-only direct Server connection is not a Connection Profile, and is naturally not in the snapshot.
 * The transport, address, and the Profile used for "Connect" follow the selection rules of getRemoteDevicePresentationInput;
 * connection state is taken only from the management snapshot, and the page keeps no copy.
 */
function buildDataSyncDevices(
  snapshot: SourceServerManagementSnapshot | null,
): DataSyncDeviceRow[] {
  if (!snapshot) return [];
  return snapshot.servers
    .filter(
      (server) =>
        server.installState === "installed" &&
        snapshot.profiles.some(
          (profile) =>
            profile.sourceServerId === server.sourceServerId &&
            profile.lifecycleState !== "retired",
        ),
    )
    .map((server) => {
      const input = getRemoteDevicePresentationInput(snapshot, server.sourceServerId);
      return {
        ...toDataSyncDeviceSummary(server.sourceServerId, input, server.displayName),
        connection: toDeviceConnection(resolveRemoteConnectionPresentation(input).status),
        profileId: input.profileId,
      };
    });
}

function isSameDay(left: number, right: number): boolean {
  const a = new Date(left);
  const b = new Date(right);
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

export function DataSyncSection(props: DataSyncSectionProps) {
  const resultVersion = useDataSyncResultVersion();
  const { intl, locale } = useSparkIntl();
  const now = props.now ?? Date.now;
  const devices = useMemo(() => buildDataSyncDevices(props.snapshot), [props.snapshot]);
  const [syncStates, setSyncStates] = useState<Record<string, DeviceSyncState>>({});
  const deviceSyncStateService = props.deviceSyncStateService;
  const onOpenRemoteConnection = props.onOpenRemoteConnection;
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /**
   * Connecting reuses the global connection wizard (device management mode), with returnTarget data-sync: when done Root returns to the settings tab it started from,
   * not jumping to the "Remote devices" page. The device row only reads the management snapshot, so finish does not change the page; after the page unmounts isCurrent is false,
   * and Root discards late or cancelled results.
   */
  const openConnectionWizard = useCallback(
    (preferredProfileId?: string) => {
      if (!onOpenRemoteConnection) return;
      const returnTarget: DeviceAdditionReturnTarget = {
        kind: "data-sync",
        isCurrent: () => mounted.current,
        finish: () => {},
      };
      const accepted = onOpenRemoteConnection({
        completion: "device-management",
        ...(preferredProfileId ? { preferredProfileId } : {}),
        returnTarget,
      });
      if (accepted === false) {
        logger.info("[DataSync] The connect wizard is busy, this connection was not accepted", { preferredProfileId });
      }
    },
    [onOpenRemoteConnection],
  );

  // The device row's "last synced" reads only the device sync state, which is its sole data source.
  const reloadSyncStates = useCallback(async () => {
    if (!deviceSyncStateService) return;
    try {
      setSyncStates(await deviceSyncStateService.getDeviceSyncStates());
    } catch (error) {
      logger.warn("[DataSync] Failed to read the device sync state", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }, [deviceSyncStateService]);

  useEffect(() => {
    void reloadSyncStates();
  }, [reloadSyncStates, resultVersion]);

  const formatSyncStatus = (state: DeviceSyncState | undefined): string => {
    if (!state) return intl.formatMessage({ id: "remoteSync.device.neverSynced" });
    if (state.lastResult !== "success") {
      return intl.formatMessage({ id: "remoteSync.device.status.failed" });
    }
    if (isSameDay(state.lastSyncAt, now())) {
      return intl.formatMessage(
        { id: "remoteSync.device.lastSynced.today" },
        {
          time: new Date(state.lastSyncAt).toLocaleTimeString(locale, {
            hour: "2-digit",
            minute: "2-digit",
          }),
        },
      );
    }
    return intl.formatMessage(
      { id: "remoteSync.device.lastSynced" },
      {
        time: new Date(state.lastSyncAt).toLocaleString(locale, {
          month: "short",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        }),
      },
    );
  };

  const syncEntry = useDataSyncEntry();

  return (
    <div className="space-y-6" data-testid="remote-sync-section">
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-ui-settings-title font-semibold tracking-tight text-foreground lg:text-ui-settings-title-lg">
            {intl.formatMessage({ id: "remoteSync.title" })}
          </h2>
          {props.onOpenMigration ? (
            <div data-testid="remote-sync-list-actions">
              <Button
                type="button"
                variant="ghost"
                className="rounded-lg text-remote-foreground-muted"
                data-testid="remote-sync-migrate"
                onClick={props.onOpenMigration}
              >
                <ArrowRightLeft className="size-3.5" aria-hidden="true" />
                {intl.formatMessage({ id: "remoteSync.action.migrate" })}
              </Button>
            </div>
          ) : null}
        </div>
        <div className="flex items-center gap-1 text-remote-foreground-muted">
          <p className="text-ui-base" data-testid="remote-sync-description">
            {intl.formatMessage({ id: "remoteSync.description" })}
          </p>
          <Popover>
            <PopoverTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-md"
                data-testid="remote-sync-rules-trigger"
                aria-label={intl.formatMessage({ id: "remoteSync.rules.title" })}
              >
                <Info className="size-3.5" aria-hidden="true" />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="start" className="gap-2 p-3" data-testid="remote-sync-rules">
              <div className="font-medium">
                {intl.formatMessage({ id: "remoteSync.rules.title" })}
              </div>
              <p className="text-remote-foreground-muted">
                {intl.formatMessage({ id: "remoteSync.rules.description" })}
              </p>
            </PopoverContent>
          </Popover>
        </div>
      </div>
      {devices.length === 0 ? (
        <div
          data-testid="remote-sync-empty"
          className="rounded-xl border border-dashed border-border px-6 py-12 text-center"
        >
          <Server className="mx-auto size-8 text-foreground-subtlest" aria-hidden="true" />
          <div className="mt-3 text-ui-base font-medium text-foreground">
            {intl.formatMessage({ id: "remoteSync.empty.title" })}
          </div>
          <p className="mx-auto mt-1 max-w-md text-ui-sm text-foreground-subtle">
            {intl.formatMessage({ id: "remoteSync.empty.description" })}
          </p>
          {onOpenRemoteConnection ? (
            <Button
              type="button"
              size="sm"
              className="mt-4"
              data-testid="remote-sync-empty-connect"
              onClick={() => openConnectionWizard()}
            >
              {intl.formatMessage({ id: "remoteSync.empty.connect" })}
            </Button>
          ) : null}
        </div>
      ) : (
        <div
          data-testid="remote-sync-device-list"
          className="overflow-hidden rounded-xl bg-surface"
        >
          {devices.map((device, index) => {
            const state = syncStates[device.sourceServerId];
            // "Last sync failed" is taken only from the device sync state: partial and failed both count as failure, and it is shown only when online.
            const displayState: DataSyncDeviceDisplayState =
              device.connection !== "online"
                ? device.connection
                : state !== undefined && state.lastResult !== "success"
                  ? "sync-failed"
                  : "synced";
            const statusText =
              displayState === "connecting"
                ? intl.formatMessage({ id: "remoteSync.device.status.connecting" })
                : displayState === "disconnected"
                  ? intl.formatMessage({ id: "remoteSync.device.status.offline" })
                  : formatSyncStatus(state);
            const actionMessageId =
              displayState === "connecting"
                ? "remoteSync.action.connecting"
                : displayState === "disconnected"
                  ? "remoteSync.action.connect"
                  : displayState === "sync-failed"
                    ? "remoteSync.action.retry"
                    : "remoteSync.action.open";
            const ActionIcon =
              displayState === "connecting"
                ? LoaderCircle
                : displayState === "disconnected"
                  ? Plug
                  : displayState === "sync-failed"
                    ? RotateCcw
                    : Upload;
            return (
              <div
                key={device.sourceServerId}
                data-testid={`remote-sync-device-${device.sourceServerId}`}
                data-source-server-id={device.sourceServerId}
                data-device-state={displayState}
                className={cn(
                  "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-4 py-4 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:gap-4",
                  index > 0 && "border-t border-border/50",
                )}
              >
                <div className="col-span-2 min-w-0 sm:col-span-1">
                  <div className="text-ui-base font-medium text-foreground">{device.name}</div>
                  <div className="mt-0.5 break-words text-ui-sm text-remote-foreground-muted">
                    {device.description}
                  </div>
                </div>
                <div className="min-w-0 sm:min-w-32">
                  {/* Connection status and sync results come from different sources of truth; being online does not mean the config is synced, and a failure does not mean the device is offline. */}
                  <div
                    data-testid="remote-sync-device-connection"
                    className={cn(
                      "flex items-center gap-1.5 text-ui-sm",
                      CONNECTION_STATUS_CLASS[device.connection],
                    )}
                  >
                    <span
                      className="size-1.5 shrink-0 rounded-full bg-current"
                      aria-hidden="true"
                    />
                    {device.connection === "online" ? (
                      intl.formatMessage({ id: "remoteSync.device.status.online" })
                    ) : (
                      <span data-testid="remote-sync-device-status">{statusText}</span>
                    )}
                  </div>
                  {device.connection === "online" ? (
                    <div
                      data-testid="remote-sync-device-status"
                      className={cn(
                        "mt-0.5 text-ui-sm",
                        displayState === "sync-failed"
                          ? "text-destructive"
                          : "text-remote-foreground-muted",
                      )}
                    >
                      {statusText}
                    </div>
                  ) : null}
                </div>
                <Button
                  type="button"
                  data-testid="remote-sync-device-action"
                  variant={displayState === "synced" ? "default" : "outline"}
                  className="min-w-24 justify-self-end rounded-lg"
                  disabled={
                    displayState === "connecting" ||
                    (displayState === "disconnected" && !onOpenRemoteConnection)
                  }
                  onClick={() => {
                    if (displayState === "disconnected") openConnectionWizard(device.profileId);
                    else
                      syncEntry.open({
                        sourceServerId: device.sourceServerId,
                        workspaceHistory: props.snapshot?.workspaceHistory,
                      });
                  }}
                >
                  <ActionIcon
                    className={cn("size-3.5", displayState === "connecting" && "animate-spin")}
                    aria-hidden="true"
                  />
                  {intl.formatMessage({ id: actionMessageId })}
                </Button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
