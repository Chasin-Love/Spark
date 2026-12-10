import {
  useRemoteConnectionProgress,
  RemoteConnectionMinimizedProgress,
  summarizeRemoteConnectionProgress,
} from "@/remote-connection-flow/ui/RemoteConnectionProgress.js";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog.js";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { DesktopCommandIds, SPARK_VERSION } from "@spark/shared";
/* eslint-disable max-lines -- The three kinds of management operations, Source/Profile/migration, share the same Host snapshot and error state. */
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  FileWarning,
  Folder,
  ListTree,
  LoaderCircle,
  Pencil,
  Plus,
  Power,
  RotateCw,
  Server,
  Box,
  TerminalSquare,
  Copy,
  Trash2,
  Unplug,
  Wrench,
} from "lucide-react";
import { resolveWorkspaceKey } from "@spark/shared";
import type {
  ConnectionProfile,
  AppSettings,
  SourceServerManagementSnapshot,
  SourceServerMigrationReport,
  SourceServerRecord,
  SourceServerWorkspaceHistoryEntry,
} from "@spark/shared";
import type { ISourceServerManagementService } from "@spark/services";
import { getPathLeaf } from "@/lib/path.js";
import { toast } from "@/components/ui/toast.js";
import { getSourceServerManagementErrorMessage } from "@/lib/sourceServerManagementError.js";
import { Button } from "@/components/ui/button.js";
import { Switch } from "@/components/ui/switch.js";
import { cn } from "@/components/lib/utils.js";
import { useConfirmDialog } from "@/hooks/useConfirmDialog.js";
import { useSourceServerManagementSnapshot } from "@/hooks/useSourceServerManagementSnapshot.js";
import { useSourceServerOperationLogs } from "@/hooks/useSourceServerOperationLogs.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { SourceServerMigrationReportPanel } from "@/settings/SourceServerMigrationReportPanel.js";
import {
  resolveSourceServerUpdatePercent,
  SourceServerLogList,
  SourceServerUpdateActivity,
} from "@/settings/SourceServerUpdateActivity.js";
import {
  SourceServerDeviceRow,
  type SourceServerDeviceRowProgress,
} from "@/settings/SourceServerDeviceRow.js";
import {
  matchesSourceServerDeviceSearch,
  reconcileSourceServerDeviceOrder,
} from "@/settings/sourceServerDeviceList.js";
import { SettingsSearchInput } from "@/settings/SettingsSearchInput.js";
import { formatRemoteConnectionError } from "@/lib/remoteConnectionPresentation.js";
import {
  resolveRemoteConnectionPresentation,
  getRemoteDevicePresentationInput,
  classifyRemoteConnectionError,
  type RemoteConnectionPresentation,
} from "@/lib/remoteConnectionPresentation.js";
import {
  sourceServerUpdatePreferences,
  sourceServerUpdateKey,
  useDeferredSourceServerUpdates,
} from "@/lib/sourceServerUpdatePreferences.js";
import {
  getRemoteServiceLifecycleDescription,
  getSourceServerForceUpdateDescription,
  getSourceServerDowngradeConfirmation,
  getSourceServerReinstallConfirmation,
  isSourceServerCredentialsRequiredError,
  readSourceServerRunningTasksForConfirmation,
  resolveSourceServerLifecycleActionAvailability,
  resolveSourceServerReinstallAvailability,
  runSourceServerUpdate,
} from "@/lib/sourceServerUpdateAction.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { EditConnectionProfileDialog } from "@/remote-connection/EditConnectionProfileDialog.js";
import {
  formatConnectionProfileTarget,
  RemoteConnectionKindTag,
  RemoteConnectionStatusTag,
} from "@/remote-connection/RemoteConnectionTags.js";
import type { WorkspaceTabState } from "@/store/tabStore.js";
import { getWorkspaceSourceServerId } from "@/conversation-workspace-target/sourceIdentity.js";
import { buildRemoteWorkspaceProjection } from "@/remote/remoteWorkspaceProjection.js";

function formatTimestamp(timestamp: number, locale: string): string {
  return new Date(timestamp).toLocaleString(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function formatRelativeTimestamp(
  timestamp: number,
  locale: string,
  formatMessage: (descriptor: { id: string }, values?: Record<string, string | number>) => string,
): string {
  const elapsed = Math.max(0, Date.now() - timestamp);
  if (elapsed < 60_000) return formatMessage({ id: "common.justNow" });
  if (elapsed < 60 * 60_000) {
    return formatMessage({ id: "common.minutesAgo" }, { count: Math.floor(elapsed / 60_000) });
  }
  if (elapsed < 24 * 60 * 60_000) {
    return formatMessage({ id: "common.hoursAgo" }, { count: Math.floor(elapsed / (60 * 60_000)) });
  }
  if (elapsed < 48 * 60 * 60_000) return formatMessage({ id: "common.yesterday" });
  return new Date(timestamp).toLocaleDateString(locale, {
    month: "short",
    day: "numeric",
  });
}

export function getProjectCount(
  snapshot: SourceServerManagementSnapshot,
  sourceServerId: string,
  remoteConversationWorkspaceBySourceServerId?: AppSettings["remoteConversationWorkspaceBySourceServerId"],
): number {
  return new Set(
    snapshot.workspaceHistory
      .filter(
        (entry) =>
          entry.sourceServerId === sourceServerId &&
          remoteConversationWorkspaceBySourceServerId?.[sourceServerId]?.workspacePath !==
            entry.workspacePath,
      )
      .map((entry) => resolveWorkspaceKey(entry)),
  ).size;
}

const COLLAPSED_PROJECT_COUNT = 3;

/** The status the device row shows when a background connection awaits user handling or is in progress (RDUX-13 progress display). */
const BACKGROUND_WAITING_PRESENTATION = resolveRemoteConnectionPresentation({ state: "pending" });
const BACKGROUND_CONNECTING_PRESENTATION = resolveRemoteConnectionPresentation({
  state: "connecting",
});

function getProjectDisplayName(server: SourceServerRecord, workspacePath: string): string {
  return (
    server.declaredWorkspaces?.find((item) => item.workspacePath === workspacePath)?.label ??
    getPathLeaf(workspacePath)
  );
}

function toggleSetItem(current: ReadonlySet<string>, item: string): Set<string> {
  const next = new Set(current);
  if (next.has(item)) next.delete(item);
  else next.add(item);
  return next;
}

/**
 * The connection whose failure details to open: prefer the Host failed terminal state; next, a connection that stays disconnected but has a reason left
 * (for example failing to stop the remote service, where the Host writes the reason by its own chosen route and the Renderer does not know which connection).
 */
function findSourceErrorProfile(
  snapshot: SourceServerManagementSnapshot | null | undefined,
  sourceServerId: string,
): ConnectionProfile | undefined {
  const states = snapshot?.states.filter((state) => state.sourceServerId === sourceServerId) ?? [];
  const state =
    states.find((candidate) => candidate.state === "failed") ??
    states
      .filter((candidate) => candidate.error || candidate.errorCode)
      .sort((left, right) => right.updatedAt - left.updatedAt)[0];
  return snapshot?.profiles.find((profile) => profile.profileId === state?.profileId);
}

/**
 * Remote service lifecycle actions in the device card "More" (RDLC-01). Available states, danger confirmation, same-device mutual exclusion and hint rules are shared by both;
 * only stop uses a destructive menu item. The order is the menu order: restart comes before stop.
 */
const REMOTE_SERVICE_LIFECYCLE_ACTIONS = {
  restart: {
    label: "settings.source.restartRemoteService",
    title: "settings.source.restartRemoteServiceTitle",
    completedToast: "sourceServer.restartCompletedToast",
    failedToast: "sourceServer.restartFailedToast",
    intent: "source-server-restart",
    icon: RotateCw,
    variant: "default",
  },
  stop: {
    label: "settings.source.stopRemoteService",
    title: "settings.source.stopRemoteServiceTitle",
    completedToast: "sourceServer.stopCompletedToast",
    failedToast: "sourceServer.stopFailedToast",
    intent: "source-server-stop",
    icon: Power,
    variant: "destructive",
  },
} as const;
type RemoteServiceLifecycleAction = keyof typeof REMOTE_SERVICE_LIFECYCLE_ACTIONS;
const REMOTE_SERVICE_LIFECYCLE_ACTION_ORDER: readonly RemoteServiceLifecycleAction[] = [
  "restart",
  "stop",
];

function profileOperationScope(profile: ConnectionProfile): string {
  return profile.sourceServerId
    ? `source:${profile.sourceServerId}`
    : `profile:${profile.profileId}`;
}

export function SourceServerManagementPanel({
  management,
  targetSourceServerId,
  targetSourceServerDetails = false,
  onTargetSourceServerFocused,
  onCreateConnection,
  onConnectProfile,
  onDisconnectSource,
  onShowInSidebar,
  onOpenProject,
  onShowUpdateDetails,
  workspaceTabs = [],
  settings,
  onUpdateSettings,
  hideProjectDeviceNames = false,
  onHideProjectDeviceNamesChange,
}: {
  management: ISourceServerManagementService;
  targetSourceServerId?: string;
  targetSourceServerDetails?: boolean;
  onTargetSourceServerFocused?: () => void;
  onCreateConnection?: () => void;
  /** Global dialog handed to Root when the user clicks connect, going straight to step 4 with preferredProfileId. */
  onConnectProfile?: (profileId: string) => Promise<void> | void;
  /** The unified RemoteWorkspaceController handed to Root when the user disconnects a device. */
  onDisconnectSource?: (sourceServerId: string) => Promise<void>;
  /** "Show in sidebar" menu item: returns to the workspace main UI (where the sidebar device group is). */
  onShowInSidebar?: (sourceServerId: string) => void;
  onOpenProject?: (sourceServerId: string, path: string, profileId?: string) => Promise<void>;
  onShowUpdateDetails?: (sourceServerId: string) => void;
  workspaceTabs?: WorkspaceTabState[];
  /** "New task" button (prototype L763): activate the workspace tab already open on that device and start a new draft. */
  /** Set of device ids that have an open workspace tab; "New task" is rendered only for those. */
  settings?: Pick<
    AppSettings,
    "remoteStartupAutoReconnectEnabled" | "remoteConversationWorkspaceBySourceServerId"
  > | null;
  onUpdateSettings?: (patch: Partial<AppSettings>) => Promise<unknown> | void;
  hideProjectDeviceNames?: boolean;
  onHideProjectDeviceNamesChange?: (hidden: boolean) => void;
}) {
  const background = useRemoteConnectionProgress();
  const { intl, locale } = useSparkIntl();
  const confirmDialog = useConfirmDialog();
  const platform = useOptionalPlatform();
  const deferredUpdates = useDeferredSourceServerUpdates();
  const [startupAutoReconnect, setStartupAutoReconnect] = useState(
    settings?.remoteStartupAutoReconnectEnabled ?? true,
  );
  useEffect(() => {
    setStartupAutoReconnect(settings?.remoteStartupAutoReconnectEnabled ?? true);
  }, [settings?.remoteStartupAutoReconnectEnabled]);
  const [editingConnection, setEditingConnection] = useState<{
    profile: ConnectionProfile;
    server?: SourceServerRecord;
    focusField?: "host" | "auth";
  } | null>(null);
  const [errorDetailsProfile, setErrorDetailsProfile] = useState<ConnectionProfile | null>(null);
  const [expandedSavedConnectionSources, setExpandedSavedConnectionSources] = useState<Set<string>>(
    new Set(),
  );
  const [expandedProjectSources, setExpandedProjectSources] = useState<Set<string>>(new Set());
  // Display state of the device list (RDUX-13): only in panel memory, reset when the panel remounts, and not written back to the Host.
  const [expandedDevices, setExpandedDevices] = useState<ReadonlySet<string>>(new Set());
  const [highlightedSourceServerId, setHighlightedSourceServerId] = useState<string | null>(null);
  const [deviceSearch, setDeviceSearch] = useState("");
  const [deviceOrder, setDeviceOrder] = useState<readonly string[] | null>(null);
  const [pendingFocusSourceServerId, setPendingFocusSourceServerId] = useState<string | null>(null);
  const deviceTogglesRef = useRef(new Map<string, HTMLButtonElement>());
  // The user operating any row (expand or collapse) ends the locate highlight; no timer is used to clear it.
  const toggleDevice = useCallback((sourceServerId: string) => {
    setExpandedDevices((current) => toggleSetItem(current, sourceServerId));
    setHighlightedSourceServerId(null);
  }, []);
  // Record only the log expand state the user toggled manually; when not toggled, whether the device failed decides the default.
  const [logExpansionBySource, setLogExpansionBySource] = useState<ReadonlyMap<string, boolean>>(
    new Map(),
  );
  // This owns only the anti-repeat state of panel operations; business state and snapshot version are still handled by the Host and the snapshot hook.
  const operationsRef = useRef(new Map<string, readonly string[]>());
  const [busyOperations, setBusyOperations] = useState<ReadonlyMap<string, readonly string[]>>(
    new Map(),
  );
  const busyScopes = new Set([...busyOperations.values()].flat());
  if (background?.sourceServerId) busyScopes.add(`source:${background.sourceServerId}`);
  else if (background?.profileId) busyScopes.add(`profile:${background.profileId}`);
  const hasBusyScope = useCallback(
    (scope: string) => [...operationsRef.current.values()].some((scopes) => scopes.includes(scope)),
    [],
  );
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  // Relative time must update with the clock, and cannot rely on connection events to redraw.
  const [, setClockTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setClockTick((tick) => tick + 1), 60_000);
    return () => clearInterval(timer);
  }, []);
  const [error, setError] = useState<string | null>(null);
  const [migrationReports, setMigrationReports] = useState<
    Record<string, SourceServerMigrationReport | undefined>
  >({});

  const {
    snapshot,
    ready,
    applySnapshot,
    refresh: refreshSnapshot,
  } = useSourceServerManagementSnapshot(management, {
    onError: (cause) => setError(getSourceServerManagementErrorMessage(cause, intl.formatMessage)),
  });
  const focusedTargetRef = useRef<string | undefined>(undefined);
  // Locate intent (RDUX-13): when the snapshot is ready and the target device exists, clear the search, expand only the target row and keep highlighting;
  // focus and scrolling run after the target row has rendered.
  useEffect(() => {
    if (!targetSourceServerId) {
      focusedTargetRef.current = undefined;
      return;
    }
    const targetKey = `${targetSourceServerId}:${targetSourceServerDetails}`;
    if (!ready || focusedTargetRef.current === targetKey) return;
    if (!snapshot?.servers.some((server) => server.sourceServerId === targetSourceServerId)) return;
    setDeviceSearch("");
    setExpandedDevices(new Set([targetSourceServerId]));
    setHighlightedSourceServerId(targetSourceServerId);
    setPendingFocusSourceServerId(targetSourceServerId);
    const failedProfile = findSourceErrorProfile(snapshot, targetSourceServerId);
    if (targetSourceServerDetails && failedProfile) setErrorDetailsProfile(failedProfile);
    focusedTargetRef.current = targetKey;
    onTargetSourceServerFocused?.();
  }, [
    ready,
    snapshot,
    targetSourceServerId,
    targetSourceServerDetails,
    onTargetSourceServerFocused,
  ]);
  const { logsByProfileId } = useSourceServerOperationLogs(
    management,
    snapshot?.profiles.map((profile) => profile.profileId),
  );
  const projection = useMemo(
    () =>
      buildRemoteWorkspaceProjection({
        managementSnapshot: snapshot,
        tabs: [],
        remoteConversationWorkspaceBySourceServerId:
          settings?.remoteConversationWorkspaceBySourceServerId,
      }),
    [snapshot, settings?.remoteConversationWorkspaceBySourceServerId],
  );
  const refresh = useCallback(async () => {
    refreshSnapshot();
  }, [refreshSnapshot]);

  const stateByProfile = useMemo(
    () => new Map(snapshot?.states.map((state) => [state.profileId, state]) ?? []),
    [snapshot?.states],
  );
  // The "View details" of a failure hint is clicked after the operation ends, and needs to read the latest Host snapshot at that time.
  const snapshotRef = useRef(snapshot);
  useEffect(() => {
    snapshotRef.current = snapshot;
  }, [snapshot]);

  const run = useCallback(
    async (
      key: string,
      operation: () => Promise<SourceServerManagementSnapshot | void>,
      scopes: readonly string[] = [key],
    ) => {
      // Different connections of the same device are mutually exclusive; unrelated devices and log viewing are independent, and a global lock does not block long updates.
      if (operationsRef.current.has(key) || scopes.some(hasBusyScope)) return;
      operationsRef.current.set(key, scopes);
      setBusyOperations(new Map(operationsRef.current));
      setError(null);
      try {
        const nextSnapshot = await operation();
        if (nextSnapshot) applySnapshot(nextSnapshot);
        else refreshSnapshot();
      } catch (cause) {
        setError(getSourceServerManagementErrorMessage(cause, intl.formatMessage));
      } finally {
        operationsRef.current.delete(key);
        setBusyOperations(new Map(operationsRef.current));
      }
    },
    [applySnapshot, refreshSnapshot, intl, hasBusyScope],
  );

  /** Device operation failure hint; when credentials cannot be obtained silently, it shares the supplemental-credential copy with the inline error and offers no empty details. */
  const showOperationFailureToast = useCallback(
    (
      cause: unknown,
      messageId: string,
      source: string,
      sourceServerId: string | undefined,
      openDetails: () => void,
    ) => {
      if (isSourceServerCredentialsRequiredError(cause)) {
        toast(getSourceServerManagementErrorMessage(cause, intl.formatMessage), {
          variant: "warning",
        });
        return;
      }
      toast(intl.formatMessage({ id: messageId }, { source }), {
        variant: "warning",
        actionLabel: intl.formatMessage({ id: "remote.action.details" }),
        onAction: () => {
          // An operation can complete across the panel lifecycle, so the global toast must not capture the setter of an unmounted component.
          if (mountedRef.current) openDetails();
          else if (sourceServerId) onShowUpdateDetails?.(sourceServerId);
        },
      });
    },
    [intl, onShowUpdateDetails],
  );

  const removeProfile = useCallback(
    async (profile: ConnectionProfile) => {
      if (!management) return;
      const confirmed = await confirmDialog({
        title: intl.formatMessage({ id: "settings.source.removeProfileTitle" }),
        description: intl.formatMessage(
          { id: "settings.source.removeProfileDescription" },
          { name: profile.displayName ?? profile.transport },
        ),
        confirmLabel: intl.formatMessage({
          id: "settings.source.removeProfile",
        }),
        confirmVariant: "destructive",
      });
      if (!confirmed) return;
      await run(`remove:${profile.profileId}`, () => management.removeProfile(profile.profileId), [
        profileOperationScope(profile),
      ]);
    },
    [confirmDialog, intl, management, run],
  );

  const removeSourceServer = useCallback(
    async (server: SourceServerRecord) => {
      if (hasBusyScope(`source:${server.sourceServerId}`)) return;
      const affectedProjects = workspaceTabs.filter(
        (tab) =>
          getWorkspaceSourceServerId(tab, { workspaceHistory: snapshot?.workspaceHistory }) ===
          server.sourceServerId,
      );
      const projectNotice =
        affectedProjects.length > 0
          ? intl.formatMessage(
              { id: "settings.source.removeOpenProjects" },
              {
                projects: affectedProjects
                  .map((tab) => `${tab.label} (${tab.workspacePath})`)
                  .join("\n"),
              },
            )
          : intl.formatMessage({ id: "settings.source.noOpenProjects" });
      const confirmed = await confirmDialog({
        title: intl.formatMessage({
          id: "settings.source.removeSourceServer",
        }),
        description:
          intl.formatMessage(
            { id: "settings.source.removeSourceServerDescription" },
            { name: server.displayName },
          ) +
          "\n\n" +
          projectNotice,
        confirmLabel: intl.formatMessage({
          id: "settings.source.removeSourceServer",
        }),
        confirmVariant: "destructive",
      });
      if (!confirmed) return;
      await run(
        `remove-source:${server.sourceServerId}`,
        () => management.removeSourceServer(server.sourceServerId),
        [`source:${server.sourceServerId}`],
      );
    },
    [confirmDialog, intl, management, run, snapshot?.workspaceHistory, workspaceTabs, hasBusyScope],
  );

  const loadMigrationReport = useCallback(
    async (sourceServerId: string) => {
      if (!management) return;
      await run(`report:${sourceServerId}`, async () => {
        const report = await management.getMigrationReport(sourceServerId);
        setMigrationReports((current) => ({ ...current, [sourceServerId]: report }));
      });
    },
    [management, run],
  );

  const toggleMigrationReport = useCallback(
    (sourceServerId: string) => {
      if (migrationReports[sourceServerId]) {
        setMigrationReports((current) => {
          const next = { ...current };
          delete next[sourceServerId];
          return next;
        });
        return;
      }
      void loadMigrationReport(sourceServerId);
    },
    [loadMigrationReport, migrationReports],
  );

  const runMigrationOperation = useCallback(
    async (
      key: string,
      sourceServerId: string,
      operation: () => Promise<SourceServerMigrationReport>,
    ) => {
      await run(key, async () => {
        const report = await operation();
        setMigrationReports((current) => ({ ...current, [sourceServerId]: report }));
      }, [`source:${sourceServerId}`]);
    },
    [run],
  );

  const updateProfile = useCallback(
    async (
      profile: ConnectionProfile,
      allowDowngrade = false,
      // RDRI-01: reinstall reuses the same update chain, replacing only the hint copy and the device name.
      feedback: { source?: string; completedToast?: string; failedToast?: string } = {},
    ) => {
      const source = feedback.source ?? profile.displayName ?? profile.transport;
      await run(
        `update:${profile.profileId}`,
        async () => {
          let next: SourceServerManagementSnapshot | null;
          try {
            next = await runSourceServerUpdate({
              management,
              profileId: profile.profileId,
              allowDowngrade,
              confirmForce: async () =>
                await confirmDialog({
                  title: intl.formatMessage({
                    id: "settings.source.forceUpdateTitle",
                  }),
                  description: await getSourceServerForceUpdateDescription(
                    management,
                    profile.profileId,
                    (id) => intl.formatMessage({ id }),
                  ),
                  confirmLabel: intl.formatMessage({
                    id: "settings.source.forceUpdate",
                  }),
                  confirmVariant: "destructive",
                }),
            });
          } catch (cause) {
            showOperationFailureToast(
              cause,
              feedback.failedToast ?? "sourceServer.updateFailedToast",
              source,
              profile.sourceServerId,
              () => setErrorDetailsProfile(profile),
            );
            throw cause;
          }
          if (next)
            toast(
              intl.formatMessage(
                { id: feedback.completedToast ?? "sourceServer.updateCompletedToast" },
                { source },
              ),
              { variant: "source-server-update" },
            );
          return next ?? undefined;
        },
        [profileOperationScope(profile)],
      );
    },
    [confirmDialog, intl, management, run, showOperationFailureToast],
  );

  /**
   * Reinstall the remote service (RDRI-01): after a plain confirmation reuse the update chain to reinstall the local version archive to the remote; a corrupted release of the same
   * version is replaced wholesale by the remote installer. The running-task guard and forced confirmation follow the update, and no separate Host operation is started.
   */
  const reinstallRemoteService = useCallback(
    async (server: SourceServerRecord, profile: ConnectionProfile) => {
      const confirmed = await confirmDialog(
        getSourceServerReinstallConfirmation({
          source: server.displayName,
          version: SPARK_VERSION,
          formatMessage: intl.formatMessage,
        }),
      );
      if (!confirmed) return;
      await updateProfile(profile, false, {
        source: server.displayName,
        completedToast: "sourceServer.reinstallCompletedToast",
        failedToast: "sourceServer.reinstallFailedToast",
      });
    },
    [confirmDialog, intl, updateProfile],
  );

  /**
   * Restart / stop the remote service (RDLC-01): first read running tasks per device, then show a danger confirmation, and after confirmation hand to the Host. During restart
   * the device shows connecting and connects automatically on completion; for stop the Host first disconnects and then stops the remote service, leaving the device disconnected.
   * The read, confirmation and execution are inside the same `source:<id>` mutex: the menu item is disabled during the read and cannot be triggered repeatedly,
   * and no other operation on the same device can slip in between the end of the read and the confirmation.
   */
  const runRemoteServiceLifecycle = useCallback(
    async (server: SourceServerRecord, action: RemoteServiceLifecycleAction) => {
      const copy = REMOTE_SERVICE_LIFECYCLE_ACTIONS[action];
      await run(
        `${action}:${server.sourceServerId}`,
        async () => {
          try {
            // The read throws only when credentials cannot be obtained silently: then no confirmation is opened, and the catch below gives the same supplemental-credential hint as the update.
            const runningTasks = await readSourceServerRunningTasksForConfirmation(
              management,
              server.sourceServerId,
            );
            const confirmed = await confirmDialog({
              title: intl.formatMessage({ id: copy.title }),
              description: getRemoteServiceLifecycleDescription({
                action,
                runningTasks,
                startupAutoReconnect,
                formatMessage: (id) => intl.formatMessage({ id }),
              }),
              confirmLabel: intl.formatMessage({ id: copy.label }),
              confirmVariant: "destructive",
              intent: copy.intent,
              scrollableDescription: true,
            });
            if (!confirmed) return;
            const next =
              action === "restart"
                ? await management.restartSource(server.sourceServerId)
                : await management.stopSource(server.sourceServerId);
            toast(intl.formatMessage({ id: copy.completedToast }, { source: server.displayName }));
            return next;
          } catch (cause) {
            showOperationFailureToast(
              cause,
              copy.failedToast,
              server.displayName,
              server.sourceServerId,
              () => {
                const profile =
                  findSourceErrorProfile(snapshotRef.current, server.sourceServerId) ??
                  snapshotRef.current?.profiles.find(
                    (candidate) => candidate.profileId === server.preferredProfileId,
                  );
                if (profile) setErrorDetailsProfile(profile);
              },
            );
            throw cause;
          }
        },
        [`source:${server.sourceServerId}`],
      );
    },
    [confirmDialog, intl, management, run, showOperationFailureToast, startupAutoReconnect],
  );

  const servers = snapshot?.servers ?? [];
  const profiles = snapshot?.profiles ?? [];
  const activeProfiles = profiles.filter((profile) => profile.lifecycleState !== "retired");
  const retiredProfiles = profiles.filter((profile) => profile.lifecycleState === "retired");
  const unboundProfiles = activeProfiles.filter((profile) => !profile.sourceServerId);

  // The recently-used ordering is computed only once when the snapshot is first ready; afterward only new devices are inserted and removed devices deleted (RDUX-13).
  const deviceRecency = servers.map((server) => ({
    sourceServerId: server.sourceServerId,
    online:
      resolveRemoteConnectionPresentation(
        getRemoteDevicePresentationInput(snapshot, server.sourceServerId),
      ).status === "online",
    lastUsedAt: Math.max(
      server.lastOnlineAt ?? 0,
      ...(projection.devices
        .find((candidate) => candidate.sourceServerId === server.sourceServerId)
        ?.knownProjects.map((project) => project.lastOpenedAt) ?? []),
    ),
  }));
  const nextDeviceOrder = ready
    ? reconcileSourceServerDeviceOrder(deviceOrder, deviceRecency)
    : deviceOrder;
  // Derived at render time: when the order changes it updates immediately; when unchanged reconcile returns the original reference, so it does not loop rendering.
  if (nextDeviceOrder !== deviceOrder) setDeviceOrder(nextDeviceOrder);
  const serverById = new Map(servers.map((server) => [server.sourceServerId, server]));
  const visibleServers = (nextDeviceOrder ?? [])
    .map((sourceServerId) => serverById.get(sourceServerId))
    .filter((server) => server !== undefined)
    .filter((server) => {
      const device = projection.devices.find(
        (candidate) => candidate.sourceServerId === server.sourceServerId,
      );
      return matchesSourceServerDeviceSearch(deviceSearch, [
        server.displayName,
        server.hostname,
        ...(device?.profiles ?? []).map((profile) => formatConnectionProfileTarget(profile)),
        ...(device?.knownProjects ?? []).map((project) =>
          getProjectDisplayName(server, project.workspacePath),
        ),
      ]);
    });
  useEffect(() => {
    if (!pendingFocusSourceServerId) return;
    const toggle = deviceTogglesRef.current.get(pendingFocusSourceServerId);
    if (!toggle) return;
    toggle.scrollIntoView({ block: "center" });
    toggle.focus({ preventScroll: true });
    setPendingFocusSourceServerId(null);
  }, [pendingFocusSourceServerId, nextDeviceOrder, deviceSearch]);

  const renderIdentityConfirmation = (profile: ConnectionProfile, size: "sm" | "xs") => (
    <Button
      type="button"
      variant="outline"
      size={size}
      disabled={
        busyScopes.has(profileOperationScope(profile)) ||
        stateByProfile.get(profile.profileId)?.state === "updating"
      }
      onClick={() =>
        void confirmDialog({
          title: intl.formatMessage({ id: "settings.source.identityChangeTitle" }),
          description: intl.formatMessage({ id: "settings.source.identityChangeDescription" }),
          confirmLabel: intl.formatMessage({ id: "settings.source.identityChangeConfirm" }),
        }).then((confirmed) =>
          confirmed
            ? run(
                `identity:${profile.profileId}`,
                () => management.confirmIdentityChange(profile.profileId),
                [profileOperationScope(profile)],
              )
            : undefined,
        )
      }
    >
      {busyOperations.has(`identity:${profile.profileId}`) ? (
        <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
      ) : null}
      {intl.formatMessage({ id: "settings.source.identityChangeConfirm" })}
    </Button>
  );

  const handleProfileAction = (
    profile: ConnectionProfile,
    presentation: RemoteConnectionPresentation,
    server?: SourceServerRecord,
  ) => {
    if (
      !["security", "details"].includes(presentation.primaryAction) &&
      hasBusyScope(profileOperationScope(profile))
    )
      return;
    switch (presentation.primaryAction) {
      case "update-desktop":
        void run("desktop-update", async () => {
          await platform?.executeDesktopCommand(DesktopCommandIds.CheckForUpdates);
        });
        return;
      case "update-server":
        void updateProfile(profile);
        return;
      case "disconnect":
        if (profile.sourceServerId && onDisconnectSource)
          void run(
            `disconnect:${profile.sourceServerId}`,
            () => onDisconnectSource(profile.sourceServerId!),
            [profileOperationScope(profile)],
          );
        return;
      case "credentials":
      case "edit-auth":
        setEditingConnection({ profile, server, focusField: "auth" });
        return;
      case "edit-host":
        setEditingConnection({ profile, server, focusField: "host" });
        return;
      case "security":
      case "details":
        setErrorDetailsProfile(profile);
        return;
      case "none":
        return;
      default:
        void run(
          `connect:${profile.profileId}`,
          async () => {
            await onConnectProfile?.(profile.profileId);
          },
          [profileOperationScope(profile)],
        );
    }
  };

  const renderProfile = (profile: ConnectionProfile, server?: SourceServerRecord) => {
    const state = stateByProfile.get(profile.profileId);
    const isOnline = state?.state === "online";
    const identityChangePending = state?.state === "identity-change-pending";
    const profileName = profile.displayName ?? profile.transport;
    const presentation = resolveRemoteConnectionPresentation({ ...state, target: profile.target });
    const mutationBusy =
      busyScopes.has(profileOperationScope(profile)) || presentation.status === "connecting";
    const actionBusy =
      mutationBusy && !["security", "details"].includes(presentation.primaryAction);
    const devicePresentation = server
      ? resolveRemoteConnectionPresentation(
          getRemoteDevicePresentationInput(snapshot, server.sourceServerId),
        )
      : null;
    const connectionErrorText =
      presentation.reason && devicePresentation?.profileId !== profile.profileId
        ? intl.formatMessage({ id: presentation.reason.titleId }, presentation.reason.values)
        : null;
    return (
      <div
        key={profile.profileId}
        className="group/line -mx-2 flex min-w-0 flex-wrap items-center gap-2.5 rounded-md px-2 py-1.5 hover:bg-hover"
      >
        <RemoteConnectionKindTag kind={profile.transport} />
        {!server ? <RemoteConnectionStatusTag presentation={presentation} /> : null}
        <span className="shrink-0 text-ui-base font-medium text-foreground">{profileName}</span>
        <span className="min-w-0 truncate font-mono text-ui-sm text-remote-foreground-muted">
          {formatConnectionProfileTarget(profile)}
        </span>
        {server?.preferredProfileId === profile.profileId ? (
          <span className="shrink-0 rounded-md bg-tag px-2 py-0.5 text-ui-xs text-remote-foreground-muted">
            {intl.formatMessage({ id: "settings.source.defaultProfile" })}
          </span>
        ) : null}
        <span className="ml-auto flex min-w-0 flex-wrap items-center gap-2">
          {connectionErrorText ? (
            <span
              className="max-w-64 truncate text-ui-sm text-destructive-surface-foreground"
              title={connectionErrorText}
            >
              {connectionErrorText}
            </span>
          ) : profile.lastConnectedAt ? (
            <span
              className="text-ui-sm text-remote-foreground-muted"
              title={formatTimestamp(profile.lastConnectedAt, locale)}
            >
              {intl.formatMessage(
                { id: "settings.source.lastConnected" },
                {
                  time: formatRelativeTimestamp(
                    profile.lastConnectedAt,
                    locale,
                    intl.formatMessage,
                  ),
                },
              )}
            </span>
          ) : null}
          {!isOnline && !identityChangePending ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={actionBusy}
              onClick={() =>
                handleProfileAction(
                  profile,
                  resolveRemoteConnectionPresentation({
                    ...stateByProfile.get(profile.profileId),
                    target: profile.target,
                  }),
                )
              }
            >
              {intl.formatMessage({
                id: resolveRemoteConnectionPresentation({ ...state, target: profile.target })
                  .actionMessageId,
              })}
            </Button>
          ) : null}
          {identityChangePending ? renderIdentityConfirmation(profile, "xs") : null}
          <Button
            type="button"
            variant="ghost"
            size="xs"
            aria-label={intl.formatMessage({
              id: "settings.source.editConnection",
            })}
            disabled={busyScopes.has(profileOperationScope(profile))}
            onClick={() => setEditingConnection({ profile })}
          >
            <Pencil className="size-3.5" />
            {intl.formatMessage({ id: "settings.source.editConnection" })}
          </Button>
          {server && server.preferredProfileId !== profile.profileId ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={mutationBusy}
              onClick={() =>
                void run(
                  `preferred:${profile.profileId}`,
                  () => management.setPreferredProfile(server.sourceServerId, profile.profileId),
                  [profileOperationScope(profile)],
                )
              }
            >
              {intl.formatMessage({ id: "settings.source.setDefault" })}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={mutationBusy}
            onClick={() => void removeProfile(profile)}
          >
            <Trash2 className="size-3.5" />
            {intl.formatMessage({ id: "settings.source.removeProfile" })}
          </Button>
        </span>
      </div>
    );
  };

  return (
    <div className="flex flex-col gap-4" aria-busy={busyOperations.size > 0}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 max-w-xl">
          <p className="text-ui-base text-remote-foreground-muted">
            {intl.formatMessage({ id: "settings.remoteDevicesDescription" })}
          </p>
          {error ? (
            <p role="alert" className="mt-2 text-ui-base text-destructive">
              {error}
            </p>
          ) : null}
        </div>
        {onCreateConnection && (!ready || profiles.length > 0 || servers.length > 0) ? (
          <Button type="button" size="sm" onClick={onCreateConnection}>
            <Plus className="size-3.5" />
            {intl.formatMessage({ id: "settings.source.newConnection" })}
          </Button>
        ) : null}
      </div>
      {background &&
      !servers.some((server) => server.sourceServerId === background.sourceServerId) &&
      !unboundProfiles.some((profile) => profile.profileId === background.profileId) ? (
        <section
          data-unfinished-background-connection
          className="rounded-xl border border-card-border bg-card pt-3"
        >
          <p className="px-4 text-ui-base font-medium">
            {intl.formatMessage({ id: "settings.source.unfinishedConnections" })}
          </p>
          <RemoteConnectionMinimizedProgress {...background} />
        </section>
      ) : null}
      {!ready && !error ? (
        <p
          role="status"
          className="flex items-center gap-2 text-ui-base text-remote-foreground-muted"
        >
          <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
          {intl.formatMessage({ id: "common.loading" })}
        </p>
      ) : null}
      <div className="min-w-0 space-y-3">
        {servers.length > 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="flex items-center gap-2 text-ui-base font-medium text-foreground">
              {intl.formatMessage({ id: "settings.source.devicesHeading" })}
              <span className="text-ui-xs font-normal text-remote-foreground-muted">
                {servers.length}
              </span>
            </h3>
            <SettingsSearchInput
              containerClassName="w-full max-w-64"
              value={deviceSearch}
              onChange={(event) => setDeviceSearch(event.target.value)}
              onClear={() => setDeviceSearch("")}
              clearLabel={intl.formatMessage({ id: "settings.search.clear" })}
              placeholder={intl.formatMessage({ id: "settings.source.searchPlaceholder" })}
              aria-label={intl.formatMessage({ id: "settings.source.searchPlaceholder" })}
            />
          </div>
        ) : null}
        {servers.length > 0 ? (
          <div
            data-source-server-device-list
            className="@container/source-server-devices overflow-hidden rounded-xl border border-card-border bg-card"
          >
            {visibleServers.length === 0 ? (
              <p className="px-4 py-6 text-center text-ui-base text-remote-foreground-muted">
                {intl.formatMessage(
                  { id: "settings.source.searchEmpty" },
                  { query: deviceSearch.trim() },
                )}
              </p>
            ) : null}
            {visibleServers.map((server) => {
              const device = projection.devices.find(
                (candidate) => candidate.sourceServerId === server.sourceServerId,
              );
              const serverProfiles = device?.profiles ?? [];
              const preferredProfile =
                serverProfiles.find((profile) => profile.profileId === server.preferredProfileId) ??
                serverProfiles[0];
              // The old Source may still be uninstalled before confirmation; the restore entry must not be hidden behind the install state or the preferred-route collapse.
              const pendingIdentityProfiles = serverProfiles.filter(
                (profile) =>
                  stateByProfile.get(profile.profileId)?.state === "identity-change-pending",
              );
              const identityChangeProfile =
                pendingIdentityProfiles.find((profile) => profile === preferredProfile) ??
                pendingIdentityProfiles[0];
              const currentProfile = serverProfiles.find(
                (profile) => stateByProfile.get(profile.profileId)?.state === "online",
              );
              const displayedProfile = currentProfile ?? preferredProfile;
              const ConnectionIcon =
                displayedProfile?.transport === "docker"
                  ? Box
                  : displayedProfile?.transport === "wsl"
                    ? TerminalSquare
                    : Server;
              // The same project may have multiple histories (different connections); keep the most recent one and show them in descending order of last opened.
              const latestProjectByKey = new Map<string, SourceServerWorkspaceHistoryEntry>();
              for (const project of device?.knownProjects ?? []) {
                const key = resolveWorkspaceKey(project);
                const existing = latestProjectByKey.get(key);
                if (!existing || project.lastOpenedAt >= existing.lastOpenedAt)
                  latestProjectByKey.set(key, project);
              }
              const projects = [...latestProjectByKey.values()].sort(
                (left, right) => right.lastOpenedAt - left.lastOpenedAt,
              );
              const projectsExpanded = expandedProjectSources.has(server.sourceServerId);
              const visibleProjects = projectsExpanded
                ? projects
                : projects.slice(0, COLLAPSED_PROJECT_COUNT);
              const openedProjectPaths = new Set(
                workspaceTabs
                  .filter(
                    (tab) =>
                      getWorkspaceSourceServerId(tab, {
                        workspaceHistory: snapshot?.workspaceHistory,
                      }) === server.sourceServerId,
                  )
                  .map((tab) => tab.workspacePath),
              );
              const otherProfiles = displayedProfile
                ? serverProfiles.filter(
                    (profile) =>
                      profile !== displayedProfile && !pendingIdentityProfiles.includes(profile),
                  )
                : [];
              const online = device?.aggregatedStatus === "online";
              const migrationReport = migrationReports[server.sourceServerId];
              const migrationCount = snapshot?.migrationCounts.find(
                (count) => count.sourceServerId === server.sourceServerId,
              );
              const showServerLines = server.installState !== "uninstalled";
              const pendingMigrationCount =
                showServerLines && migrationCount?.status === "available"
                  ? migrationCount.failedPathCount + migrationCount.abandonedPathCount
                  : 0;
              // Covers the four states updatable/must-upgrade/updating/update-failed: while updating it no longer carries updateAvailability, and must still be selected.
              const profileStates = serverProfiles
                .map((profile) => stateByProfile.get(profile.profileId))
                .filter((state) => state !== undefined);
              const presentation = resolveRemoteConnectionPresentation(
                getRemoteDevicePresentationInput(snapshot, server.sourceServerId),
              );
              const actionProfile =
                serverProfiles.find((profile) => profile.profileId === presentation.profileId) ??
                preferredProfile;
              const deviceBusy = busyScopes.has(`source:${server.sourceServerId}`);
              const lifecycleAvailability = resolveSourceServerLifecycleActionAvailability({
                status: presentation.status,
                deviceBusy,
                lastSeenVersion: server.lastSeenVersion,
              });
              const reinstallAvailability = actionProfile
                ? resolveSourceServerReinstallAvailability({
                    status: presentation.status,
                    deviceBusy,
                    installState: server.installState,
                    lastSeenVersion: server.lastSeenVersion,
                    localVersion: SPARK_VERSION,
                  })
                : ({ visible: false } as const);
              const actionBusy =
                busyOperations.has(`disconnect:${server.sourceServerId}`) ||
                busyOperations.has(`connect:${actionProfile?.profileId}`) ||
                busyOperations.has(`update:${actionProfile?.profileId}`) ||
                (busyOperations.has("desktop-update") &&
                  presentation.primaryAction === "update-desktop");
              const preferredConnectionErrorText = presentation.reason
                ? intl.formatMessage(
                    { id: presentation.reason.titleId },
                    presentation.reason.values,
                  )
                : null;
              const serverState =
                profileStates.find((state) => state.state === "updating") ??
                profileStates.find(
                  (state) =>
                    (state.updateAvailability && state.updateAvailability !== "none") ||
                    state.state === "updating",
                );
              const updateFailed = serverState?.state === "failed";
              const updateKey = sourceServerUpdateKey(
                server.sourceServerId,
                serverState?.availableVersion ?? "",
              );
              const showUpdate =
                serverState &&
                !(
                  serverState.updateAvailability === "available" &&
                  serverState.state !== "updating" &&
                  deferredUpdates.has(updateKey)
                );

              const updateFailureText =
                updateFailed && serverState
                  ? formatRemoteConnectionError({
                      fallback: intl.formatMessage({ id: "settings.source.operationFailed" }),
                      reasonCode: serverState.errorCode,
                      retryable: serverState.retryable,
                      recoveryAttempt: serverState.recoveryAttempt,
                      recoveryLimit: serverState.recoveryLimit,
                      formatMessage: intl.formatMessage,
                    })
                  : null;
              const updateExplainsConnectionError = Boolean(
                showUpdate &&
                serverState?.profileId === presentation.profileId &&
                (serverState?.state === "updating" ||
                  (updateFailed && updateFailureText === preferredConnectionErrorText) ||
                  (serverState?.updateAvailability === "required" &&
                    presentation.reason?.category === "source-server-upgrade-required")),
              );

              const operationLogs =
                logsByProfileId[serverState?.profileId ?? actionProfile?.profileId ?? ""] ?? [];
              const showOtherProfiles = showServerLines && otherProfiles.length > 0;
              const otherProfilesExpanded =
                showOtherProfiles && expandedSavedConnectionSources.has(server.sourceServerId);
              // While updating, the update banner shows progress and logs, and the footer does not repeat them.
              const showRecentLog = operationLogs.length > 0 && serverState?.state !== "updating";
              const logExpanded =
                showRecentLog &&
                (logExpansionBySource.get(server.sourceServerId) ??
                  presentation.status === "failed");
              // Progress display (RDUX-13): when collapsed, a top-edge progress line + short status; when expanded the progress line hides and the expanded area shows full progress.
              const deviceBackground =
                background?.sourceServerId === server.sourceServerId ? background : null;
              const backgroundSummary = deviceBackground
                ? summarizeRemoteConnectionProgress(deviceBackground)
                : null;
              let rowPresentation = presentation;
              let rowProgress: SourceServerDeviceRowProgress | undefined;
              const backgroundInFlight =
                backgroundSummary?.progressing === true &&
                !backgroundSummary.waiting &&
                !deviceBackground?.error;
              if (deviceBackground && !backgroundInFlight) {
                // Bug cause: during a background connection, device operations are mutually exclusive and disabled, while the progress block is only in the expanded area. When awaiting input, completed,
                // failed or canceled, if the Host state were kept, the collapsed row would show "Connected" or a disabled "Retry", and it would not be clear
                // that something remains to continue or handle; these states uniformly hint that handling is needed, to be handled after the user expands.
                rowPresentation = BACKGROUND_WAITING_PRESENTATION;
              } else if (backgroundInFlight) {
                rowPresentation = BACKGROUND_CONNECTING_PRESENTATION;
                rowProgress = { percent: backgroundSummary.percent };
              } else if (serverState?.state === "updating") {
                rowProgress = { percent: resolveSourceServerUpdatePercent(operationLogs) };
              } else if (presentation.status === "connecting") {
                rowProgress = {};
              }
              // Same condition as the optional update banner in the expanded area: hidden after "later", and not shown while updating.
              const optionalUpdateVersion =
                showUpdate &&
                serverState &&
                serverState.updateAvailability === "available" &&
                serverState.state !== "updating"
                  ? (serverState.availableVersion?.replace(/^v/i, "") ?? "")
                  : null;
              const expanded = expandedDevices.has(server.sourceServerId);
              const showsPrimaryAction =
                presentation.primaryAction !== "none" &&
                presentation.primaryAction !== "disconnect";
              return (
                <SourceServerDeviceRow
                  key={server.sourceServerId}
                  sourceServerId={server.sourceServerId}
                  name={server.displayName}
                  address={
                    displayedProfile ? formatConnectionProfileTarget(displayedProfile) : undefined
                  }
                  icon={ConnectionIcon}
                  dimIcon={server.installState === "uninstalled"}
                  expanded={expanded}
                  highlighted={highlightedSourceServerId === server.sourceServerId}
                  progress={rowProgress}
                  onToggle={() => toggleDevice(server.sourceServerId)}
                  toggleRef={(element) => {
                    if (element) deviceTogglesRef.current.set(server.sourceServerId, element);
                    else deviceTogglesRef.current.delete(server.sourceServerId);
                  }}
                  metaTone={pendingMigrationCount > 0 ? "warning" : "muted"}
                  metaTitle={
                    pendingMigrationCount > 0
                      ? intl.formatMessage({
                          id: "settings.source.connectionHistoryNeedsAttention",
                        })
                      : undefined
                  }
                  meta={
                    pendingMigrationCount > 0 ? (
                      <>
                        <FileWarning className="size-3.5 text-warning" aria-hidden="true" />
                        {intl.formatMessage(
                          { id: "settings.source.pendingMigrationCount" },
                          { count: pendingMigrationCount },
                        )}
                      </>
                    ) : optionalUpdateVersion !== null ? (
                      intl.formatMessage(
                        { id: "settings.source.updateAvailableVersion" },
                        { version: optionalUpdateVersion },
                      )
                    ) : online ? (
                      intl.formatMessage(
                        { id: "settings.source.projectCount" },
                        { count: projects.length },
                      )
                    ) : server.lastOnlineAt ? (
                      intl.formatMessage(
                        { id: "settings.source.lastOnline" },
                        {
                          time: formatRelativeTimestamp(
                            server.lastOnlineAt,
                            locale,
                            intl.formatMessage,
                          ),
                        },
                      )
                    ) : undefined
                  }
                  status={
                    <RemoteConnectionStatusTag
                      presentation={rowPresentation}
                      compact
                      progressPercent={rowProgress?.percent}
                    />
                  }
                  actions={
                    <>
                      {presentation.primaryAction === "confirm-identity" &&
                      identityChangeProfile ? (
                        renderIdentityConfirmation(identityChangeProfile, "sm")
                      ) : showsPrimaryAction ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={
                            (deviceBusy &&
                              !["security", "details"].includes(presentation.primaryAction)) ||
                            actionBusy ||
                            presentation.status === "connecting"
                          }
                          aria-busy={actionBusy}
                          onClick={() => {
                            if (actionProfile)
                              handleProfileAction(actionProfile, presentation, server);
                            else onCreateConnection?.();
                          }}
                        >
                          {actionBusy ? (
                            <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                          ) : null}
                          {intl.formatMessage({
                            id:
                              server.installState === "uninstalled" &&
                              presentation.primaryAction === "install"
                                ? "settings.source.reinstallAndConnect"
                                : presentation.actionMessageId,
                          })}
                        </Button>
                      ) : null}
                      {presentation.primaryAction === "update-desktop" && preferredProfile ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={deviceBusy}
                          aria-busy={busyOperations.has(`connect:${preferredProfile.profileId}`)}
                          onClick={() =>
                            void run(
                              `connect:${preferredProfile.profileId}`,
                              async () => {
                                await onConnectProfile?.(preferredProfile.profileId);
                              },
                              [profileOperationScope(preferredProfile)],
                            )
                          }
                        >
                          {busyOperations.has(`connect:${preferredProfile.profileId}`) ? (
                            <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                          ) : null}
                          {intl.formatMessage({ id: "remote.action.connect" })}
                        </Button>
                      ) : null}
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            aria-label={intl.formatMessage({ id: "common.more" })}
                          >
                            <Ellipsis className="size-3.5" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent
                          align="end"
                          className="w-max min-w-64 [&_[data-slot=dropdown-menu-item]]:whitespace-nowrap"
                        >
                          {/* RDUX-13: edit and disconnect of a connected device move from the row into the menu, and disconnect still shows no confirmation. */}
                          {displayedProfile ? (
                            <DropdownMenuItem
                              disabled={deviceBusy}
                              onSelect={() =>
                                setEditingConnection({ profile: displayedProfile, server })
                              }
                            >
                              <Pencil className="size-3.5" />
                              {intl.formatMessage({ id: "settings.source.editConnection" })}
                            </DropdownMenuItem>
                          ) : null}
                          {presentation.primaryAction === "disconnect" && actionProfile ? (
                            <DropdownMenuItem
                              disabled={deviceBusy || actionBusy}
                              onSelect={() =>
                                handleProfileAction(actionProfile, presentation, server)
                              }
                            >
                              <Unplug className="size-3.5" />
                              <span className="flex min-w-0 flex-col">
                                {intl.formatMessage({ id: "remote.action.disconnect" })}
                                <span className="text-ui-sm text-remote-foreground-muted">
                                  {intl.formatMessage({ id: "settings.source.disconnectHint" })}
                                </span>
                              </span>
                            </DropdownMenuItem>
                          ) : null}
                          {/*
                            Bug reason: "Remove all connections" used to be wrapped in the online branch, and after the simplified UI deleted the offline-state
                            "Rename / Migration report", the offline menu became an empty shell, and offline devices had no removal entry at all.
                            Removal deletes only the local record and credentials, and Host removeSourceServer first disconnects idempotently and then deletes the record,
                            not depending on the remote being online; so it is rendered for every installed state, and only "Show in sidebar" keeps the online condition.
                          */}
                          {onShowInSidebar &&
                          workspaceTabs.some(
                            (tab) =>
                              getWorkspaceSourceServerId(tab, {
                                workspaceHistory: snapshot?.workspaceHistory,
                              }) === server.sourceServerId,
                          ) ? (
                            <DropdownMenuItem
                              onSelect={() => onShowInSidebar(server.sourceServerId)}
                            >
                              <ListTree className="size-3.5" />
                              {intl.formatMessage({
                                id: "settings.source.showInSidebar",
                              })}
                            </DropdownMenuItem>
                          ) : null}
                          {displayedProfile || presentation.primaryAction === "disconnect" ? (
                            <DropdownMenuSeparator />
                          ) : null}
                          <div
                            className="max-w-80 space-y-1 px-2 py-2 text-ui-sm text-remote-foreground-muted"
                            data-device-info
                          >
                            {[
                              ["version", server.lastSeenVersion],
                              ["hostname", server.hostname],
                              ["osUser", server.osUser],
                              ["deviceId", server.sourceServerId],
                            ].map(([key, value]) => (
                              <p key={key} className="break-all whitespace-normal">
                                <span>
                                  {intl.formatMessage({ id: `settings.source.info.${key}` })}:{" "}
                                </span>
                                {value ?? intl.formatMessage({ id: "remote.infoUnavailable" })}
                              </p>
                            ))}
                          </div>
                          <DropdownMenuItem
                            onSelect={() =>
                              void run(`copy:${server.sourceServerId}`, async () => {
                                await navigator.clipboard.writeText(server.sourceServerId);
                              })
                            }
                          >
                            <Copy className="size-3.5" />
                            {intl.formatMessage({ id: "settings.source.copyDeviceId" })}
                          </DropdownMenuItem>
                          {lifecycleAvailability.visible ? (
                            <>
                              <DropdownMenuSeparator />
                              {REMOTE_SERVICE_LIFECYCLE_ACTION_ORDER.map((action) => {
                                const copy = REMOTE_SERVICE_LIFECYCLE_ACTIONS[action];
                                const Icon = copy.icon;
                                return (
                                  <Fragment key={action}>
                                    {/* RDRI-01: Reinstall sits between Restart and Stop; its availability rule is independent, and not bound by the version gate of remote control commands. */}
                                    {action === "stop" &&
                                    reinstallAvailability.visible &&
                                    actionProfile ? (
                                      <DropdownMenuItem
                                        data-source-server-lifecycle-action="reinstall"
                                        disabled={!reinstallAvailability.enabled || actionBusy}
                                        onSelect={() =>
                                          void reinstallRemoteService(server, actionProfile)
                                        }
                                      >
                                        <Wrench className="size-3.5" />
                                        <span className="flex min-w-0 flex-col">
                                          {intl.formatMessage({
                                            id: "settings.source.reinstallRemoteService",
                                          })}
                                          <span className="text-ui-sm text-remote-foreground-muted">
                                            {intl.formatMessage({
                                              id: "settings.source.reinstallRemoteServiceHint",
                                            })}
                                          </span>
                                        </span>
                                      </DropdownMenuItem>
                                    ) : null}
                                    <DropdownMenuItem
                                      variant={copy.variant}
                                      data-source-server-lifecycle-action={action}
                                      disabled={!lifecycleAvailability.enabled}
                                      onSelect={() =>
                                        void runRemoteServiceLifecycle(server, action)
                                      }
                                    >
                                      <Icon className="size-3.5" />
                                      <span className="flex min-w-0 flex-col">
                                        {intl.formatMessage({ id: copy.label })}
                                        {/* A disabled menu item does not respond to the pointer, so the version hint must stay in the item rather than be a hover tooltip. */}
                                        {lifecycleAvailability.requiresRemoteUpdate ? (
                                          <span className="text-ui-sm text-remote-foreground-muted">
                                            {intl.formatMessage({
                                              id: "settings.source.remoteServiceUpdateRequired",
                                            })}
                                          </span>
                                        ) : null}
                                      </span>
                                    </DropdownMenuItem>
                                  </Fragment>
                                );
                              })}
                            </>
                          ) : null}
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            variant="destructive"
                            disabled={deviceBusy}
                            onSelect={() => void removeSourceServer(server)}
                          >
                            <Trash2 className="size-3.5" />
                            {intl.formatMessage({
                              id: "settings.source.removeSourceServer",
                            })}
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </>
                  }
                >
                  {deviceBackground ? (
                    <div className="-mx-4">
                      <RemoteConnectionMinimizedProgress {...deviceBackground} />
                    </div>
                  ) : presentation.status === "connecting" && presentation.recovery ? (
                    <div className="rounded-lg bg-progress-surface px-3 py-2 text-ui-base text-progress-surface-foreground">
                      {intl.formatMessage(
                        { id: presentation.recovery.messageId },
                        presentation.recovery.values,
                      )}
                    </div>
                  ) : null}
                  <div
                    className="flex min-w-0 flex-wrap items-center gap-2 text-ui-sm text-remote-foreground-muted"
                    data-device-connection
                  >
                    {displayedProfile ? (
                      <>
                        <RemoteConnectionKindTag kind={displayedProfile.transport} />
                        <span
                          className="min-w-0 truncate font-mono"
                          title={formatConnectionProfileTarget(displayedProfile)}
                        >
                          {formatConnectionProfileTarget(displayedProfile)}
                        </span>
                        {/* With only one connection "current / default" has no distinguishing meaning, and is not shown. */}
                        {serverProfiles.length > 1 && currentProfile ? (
                          <span className="shrink-0 rounded-md bg-tag px-1.5 py-0.5 text-ui-xs">
                            {intl.formatMessage({
                              id: "settings.source.currentProfile",
                            })}
                          </span>
                        ) : null}
                        {serverProfiles.length > 1 &&
                        displayedProfile.profileId === server.preferredProfileId ? (
                          <span className="shrink-0 rounded-md bg-tag px-1.5 py-0.5 text-ui-xs">
                            {intl.formatMessage({ id: "settings.source.defaultProfile" })}
                          </span>
                        ) : null}
                        {displayedProfile.profileId !== server.preferredProfileId ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            disabled={deviceBusy}
                            onClick={() =>
                              void run(
                                `preferred:${displayedProfile.profileId}`,
                                () =>
                                  management.setPreferredProfile(
                                    server.sourceServerId,
                                    displayedProfile.profileId,
                                  ),
                                [`source:${server.sourceServerId}`],
                              )
                            }
                          >
                            {intl.formatMessage({ id: "settings.source.setDefault" })}
                          </Button>
                        ) : null}
                      </>
                    ) : null}
                    {server.lastSeenVersion ? (
                      <span
                        className="shrink-0"
                        title={intl.formatMessage({ id: "settings.source.info.version" })}
                      >
                        {displayedProfile ? "· " : ""}v{server.lastSeenVersion.replace(/^v/i, "")}
                      </span>
                    ) : null}
                    {server.lastOnlineAt && !online ? (
                      <span
                        className="shrink-0"
                        title={formatTimestamp(server.lastOnlineAt, locale)}
                      >
                        {displayedProfile || server.lastSeenVersion ? "· " : ""}
                        {intl.formatMessage(
                          { id: "settings.source.lastOnline" },
                          {
                            time: formatRelativeTimestamp(
                              server.lastOnlineAt,
                              locale,
                              intl.formatMessage,
                            ),
                          },
                        )}
                      </span>
                    ) : null}
                  </div>
                  {/* An update failure replaces only the same reason of the same connection; other connections and optional updates must not swallow the connection error. */}
                  {preferredConnectionErrorText && !updateExplainsConnectionError ? (
                    <div className="flex flex-wrap items-center gap-2 rounded-lg bg-destructive-surface px-3 py-2 text-ui-base text-destructive-surface-foreground">
                      <span className="min-w-0 flex-1">{preferredConnectionErrorText}</span>
                      {/* RDRI-01: when the connection fails, reinstall is offered in place; it shares the same availability rule and confirmation as the "More" menu. */}
                      {presentation.status === "failed" &&
                      reinstallAvailability.visible &&
                      actionProfile ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          data-source-server-reinstall
                          disabled={!reinstallAvailability.enabled || actionBusy}
                          onClick={() => void reinstallRemoteService(server, actionProfile)}
                        >
                          {intl.formatMessage({ id: "settings.source.reinstallRemoteService" })}
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                  {showUpdate && serverState ? (
                    <div
                      className={cn(
                        "flex flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2 text-ui-base",
                        presentation.updateNotice.surface,
                        presentation.updateNotice.foreground,
                      )}
                    >
                      <span>
                        {serverState.state === "updating"
                          ? intl.formatMessage({
                              id: "settings.source.updateInProgress",
                            })
                          : updateFailed
                            ? updateFailureText
                            : serverState.updateAvailability === "required"
                              ? intl.formatMessage({
                                  id: "settings.source.updateRequired",
                                })
                              : intl.formatMessage(
                                  { id: "settings.source.updateAvailableVersion" },
                                  {
                                    version: serverState.availableVersion?.replace(/^v/i, "") ?? "",
                                  },
                                )}
                      </span>
                      {serverState.updateAvailability === "available" &&
                      serverState.state !== "updating" ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="ml-auto"
                          onClick={() => sourceServerUpdatePreferences.defer(updateKey)}
                        >
                          {intl.formatMessage({ id: "updateDialog.later" })}
                        </Button>
                      ) : null}
                      {serverState.state !== "updating" &&
                      presentation.primaryAction !== "update-server" &&
                      presentation.primaryAction !== "update-desktop" ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={deviceBusy || busyOperations.has("desktop-update")}
                          onClick={() => {
                            const profile = serverProfiles.find(
                              (candidate) => candidate.profileId === serverState.profileId,
                            );
                            if (serverState.upgradeTarget === "controller")
                              void run("desktop-update", async () => {
                                await platform?.executeDesktopCommand(
                                  DesktopCommandIds.CheckForUpdates,
                                );
                              });
                            else if (profile) void updateProfile(profile);
                          }}
                        >
                          {intl.formatMessage({
                            id:
                              serverState.upgradeTarget === "controller"
                                ? "remote.action.update-desktop"
                                : updateFailed
                                  ? "remote.action.retry"
                                  : "remote.action.update-server",
                          })}
                        </Button>
                      ) : null}
                      {serverState.upgradeTarget === "controller" &&
                      serverState.updateAvailability === "required" &&
                      serverState.state !== "updating" &&
                      serverState.currentVersion ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={deviceBusy}
                          onClick={() => {
                            const profile = serverProfiles.find(
                              (candidate) => candidate.profileId === serverState.profileId,
                            );
                            if (!profile) return;
                            void confirmDialog(
                              getSourceServerDowngradeConfirmation(serverState, intl.formatMessage),
                            ).then((confirmed) =>
                              confirmed ? updateProfile(profile, true) : undefined,
                            );
                          }}
                        >
                          {intl.formatMessage(
                            { id: "remote.action.downgrade-server" },
                            { version: serverState.currentVersion.replace(/^v/i, "") },
                          )}
                        </Button>
                      ) : null}
                      {serverState.state === "updating" ? (
                        <SourceServerUpdateActivity
                          active={serverState.state === "updating"}
                          logs={operationLogs}
                        />
                      ) : serverState.currentVersion && serverState.minimumVersion ? (
                        <p className="basis-full text-ui-sm opacity-80">
                          {intl.formatMessage(
                            { id: "settings.source.versionDetails" },
                            {
                              current: serverState.currentVersion.replace(/^v/i, ""),
                              minimum: serverState.minimumVersion.replace(/^v/i, ""),
                            },
                          )}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                  {pendingIdentityProfiles.length > 1 ? (
                    <div>
                      {pendingIdentityProfiles
                        .filter((profile) => profile !== identityChangeProfile)
                        .map((profile) => renderProfile(profile, server))}
                    </div>
                  ) : null}
                  <div className="min-w-0" data-device-projects>
                    {projects.length === 0 ? (
                      <p className="text-ui-sm text-remote-foreground-muted">
                        {intl.formatMessage({ id: "settings.source.projectCount" }, { count: 0 })}
                      </p>
                    ) : (
                      <>
                        <div className="flex min-w-0 items-center justify-between gap-2">
                          <p className="text-ui-sm font-medium text-remote-foreground-muted">
                            {intl.formatMessage({ id: "settings.source.recentProjects" })}
                          </p>
                          {/* Bug reason: the old implementation showed a non-clickable +N beyond three, and the remaining projects could not be opened from here. */}
                          {projects.length > COLLAPSED_PROJECT_COUNT ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="xs"
                              className="text-remote-foreground-muted"
                              aria-expanded={projectsExpanded}
                              onClick={() =>
                                setExpandedProjectSources((current) =>
                                  toggleSetItem(current, server.sourceServerId),
                                )
                              }
                            >
                              {intl.formatMessage(
                                {
                                  id: projectsExpanded
                                    ? "settings.source.showLessProjects"
                                    : "settings.source.showAllProjects",
                                },
                                { count: projects.length },
                              )}
                            </Button>
                          ) : null}
                        </div>
                        <div className="mt-1 min-w-0">
                          {visibleProjects.map((project) => {
                            const projectName = getProjectDisplayName(
                              server,
                              project.workspacePath,
                            );
                            return (
                              <Button
                                key={resolveWorkspaceKey(project)}
                                data-device-project
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="group/project -mx-2 h-auto w-[calc(100%+1rem)] min-w-0 justify-start gap-2 px-2 py-1.5"
                                aria-label={projectName}
                                title={project.workspacePath}
                                disabled={!onOpenProject || deviceBusy}
                                onClick={() =>
                                  void run(
                                    `open:${resolveWorkspaceKey(project)}`,
                                    () =>
                                      onOpenProject?.(
                                        server.sourceServerId,
                                        project.workspacePath,
                                        displayedProfile?.profileId,
                                      ) ?? Promise.resolve(),
                                    [`source:${server.sourceServerId}`],
                                  )
                                }
                              >
                                <Folder className="size-3.5 text-remote-foreground-muted" />
                                <span className="max-w-48 shrink-0 truncate text-ui-base font-medium">
                                  {projectName}
                                </span>
                                <span className="min-w-0 flex-1 truncate text-left font-mono text-ui-sm text-remote-foreground-muted">
                                  {project.workspacePath}
                                </span>
                                {openedProjectPaths.has(project.workspacePath) ? (
                                  <span className="shrink-0 rounded-md bg-tag px-1.5 py-0.5 text-ui-xs text-remote-foreground-muted">
                                    {intl.formatMessage({ id: "settings.source.projectOpened" })}
                                  </span>
                                ) : null}
                                <span className="shrink-0 text-ui-sm text-remote-foreground-muted">
                                  {formatRelativeTimestamp(
                                    project.lastOpenedAt,
                                    locale,
                                    intl.formatMessage,
                                  )}
                                </span>
                                <ArrowUpRight className="size-3.5 text-remote-foreground-muted opacity-0 group-hover/project:opacity-100 group-focus-visible/project:opacity-100" />
                              </Button>
                            );
                          })}
                        </div>
                      </>
                    )}
                  </div>
                  {showOtherProfiles || showRecentLog ? (
                    <div className="border-t border-border pt-2" data-device-card-footer>
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        {showOtherProfiles ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="-ml-2 text-remote-foreground-muted"
                            aria-label={intl.formatMessage({
                              id: "settings.source.otherSavedConnections",
                            })}
                            aria-expanded={otherProfilesExpanded}
                            onClick={() =>
                              setExpandedSavedConnectionSources((current) =>
                                toggleSetItem(current, server.sourceServerId),
                              )
                            }
                          >
                            {otherProfilesExpanded ? (
                              <ChevronDown className="size-3.5" />
                            ) : (
                              <ChevronRight className="size-3.5" />
                            )}
                            {intl.formatMessage(
                              { id: "settings.source.otherSavedConnectionsCount" },
                              { count: otherProfiles.length },
                            )}
                          </Button>
                        ) : null}
                        {showRecentLog ? (
                          <Button
                            data-source-server-log-toggle
                            type="button"
                            variant="ghost"
                            size="sm"
                            // When there is only a log entry, align left, to avoid leaving a whole empty row on the left of the footer.
                            className={cn(
                              "text-remote-foreground-muted",
                              showOtherProfiles ? "-mr-2 ml-auto" : "-ml-2",
                            )}
                            aria-expanded={logExpanded}
                            onClick={() =>
                              setLogExpansionBySource((current) =>
                                new Map(current).set(server.sourceServerId, !logExpanded),
                              )
                            }
                          >
                            <ChevronRight
                              className={cn(
                                "size-3.5 transition-transform",
                                logExpanded && "rotate-90",
                              )}
                            />
                            {intl.formatMessage({ id: "settings.source.recentLog" })}
                          </Button>
                        ) : null}
                      </div>
                      {otherProfilesExpanded ? (
                        <div className="mt-1 px-2 py-1">
                          {otherProfiles.map((profile) => renderProfile(profile, server))}
                        </div>
                      ) : null}
                      {logExpanded ? (
                        <div className="mt-1 pb-1">
                          <SourceServerLogList logs={operationLogs} />
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                  {/* Product boundary: the migration ledger is an internal compatibility mechanism, and is exposed only when there are pending issues, as a connection history reminder users can understand. */}
                  {pendingMigrationCount > 0 ? (
                    <div className="border-t border-border pt-2">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="-ml-2 justify-start text-ui-base text-remote-foreground-muted"
                        onClick={() => toggleMigrationReport(server.sourceServerId)}
                      >
                        {migrationReport ? (
                          <ChevronDown className="size-3.5" />
                        ) : (
                          <ChevronRight className="size-3.5" />
                        )}
                        <FileWarning className="size-3.5 text-warning" />
                        {intl.formatMessage({
                          id: "settings.source.connectionHistoryNeedsAttention",
                        })}
                        <span className="font-medium text-warning-surface-foreground">
                          {intl.formatMessage(
                            { id: "settings.source.pendingMigrationCount" },
                            { count: pendingMigrationCount },
                          )}
                        </span>
                      </Button>
                      {migrationReport ? (
                        <SourceServerMigrationReportPanel
                          report={migrationReport}
                          disabled={deviceBusy}
                          onAbandon={(workspacePath, migrationId) => {
                            void confirmDialog({
                              title: intl.formatMessage({
                                id: "settings.source.abandonMigrationTitle",
                              }),
                              description: intl.formatMessage({
                                id: "settings.source.abandonMigrationDescription",
                              }),
                              confirmLabel: intl.formatMessage({
                                id: "settings.source.abandonMigration",
                              }),
                              confirmVariant: "destructive",
                            }).then((confirmed) => {
                              if (!confirmed) return;
                              void runMigrationOperation(
                                `abandon:${server.sourceServerId}:${migrationId}`,
                                server.sourceServerId,
                                () =>
                                  management.abandonWorkspaceMigration(
                                    server.sourceServerId,
                                    workspacePath,
                                    migrationId,
                                  ),
                              );
                            });
                          }}
                          onRetry={(workspacePath, migrationId) =>
                            void runMigrationOperation(
                              `retry:${server.sourceServerId}:${migrationId}`,
                              server.sourceServerId,
                              () =>
                                management.retryWorkspaceMigration(
                                  server.sourceServerId,
                                  workspacePath,
                                  migrationId,
                                ),
                            )
                          }
                        />
                      ) : null}
                    </div>
                  ) : null}
                </SourceServerDeviceRow>
              );
            })}
          </div>
        ) : null}
        {unboundProfiles.length > 0 ? (
          <details
            open={
              background &&
              !background.sourceServerId &&
              unboundProfiles.some((profile) => profile.profileId === background.profileId)
                ? true
                : undefined
            }
            data-unfinished-connections
            className="group/unfinished border-t border-border pt-4"
          >
            <summary className="flex cursor-pointer list-none items-center gap-2 text-ui-base font-medium">
              <ChevronRight className="size-3.5 transition-transform group-open/unfinished:rotate-90" />
              {intl.formatMessage({ id: "settings.source.unfinishedConnections" })}
              <span className="rounded-md bg-tag px-1.5 py-0.5 text-ui-xs font-normal text-remote-foreground-muted">
                {unboundProfiles.length}
              </span>
            </summary>
            <div className="mt-2 space-y-2">
              {unboundProfiles.map((profile) => (
                <div key={profile.profileId}>
                  {renderProfile(profile)}
                  {background &&
                  !background.sourceServerId &&
                  background.profileId === profile.profileId ? (
                    <RemoteConnectionMinimizedProgress {...background} />
                  ) : null}
                  {(logsByProfileId[profile.profileId]?.length ?? 0) > 0 ? (
                    <SourceServerUpdateActivity
                      active={false}
                      recent
                      logs={logsByProfileId[profile.profileId] ?? []}
                    />
                  ) : null}
                </div>
              ))}
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={
                  busyOperations.has("clear-unfinished") ||
                  unboundProfiles.some((profile) => busyScopes.has(profileOperationScope(profile)))
                }
                onClick={() => {
                  void confirmDialog({
                    title: intl.formatMessage({ id: "settings.source.clearUnfinished" }),
                    description: intl.formatMessage({
                      id: "settings.source.clearUnfinishedDescription",
                    }),
                    confirmLabel: intl.formatMessage({ id: "settings.source.clearUnfinished" }),
                    confirmVariant: "destructive",
                  }).then((confirmed) => {
                    if (confirmed)
                      void run(
                        "clear-unfinished",
                        async () => {
                          // On cleanup, re-check ownership, so a device whose connection just succeeded cannot be wrongly deleted by the old list.
                          const latest = await management.getSnapshot();
                          for (const profile of latest.profiles) {
                            if (!profile.sourceServerId && profile.lifecycleState !== "retired")
                              applySnapshot(await management.removeProfile(profile.profileId));
                          }
                        },
                        unboundProfiles.map(profileOperationScope),
                      );
                  });
                }}
              >
                {intl.formatMessage({ id: "settings.source.clearUnfinished" })}
              </Button>
            </div>
          </details>
        ) : null}
        {retiredProfiles.length > 0 ? (
          <details className="group/retired border-t border-border pt-4">
            <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 text-ui-base font-medium text-foreground">
              <ChevronRight className="size-3.5 shrink-0 text-remote-foreground-muted transition-transform group-open/retired:rotate-90" />
              {intl.formatMessage(
                { id: "settings.source.retiredProfilesWithCount" },
                { count: retiredProfiles.length },
              )}
              <span className="text-ui-sm font-normal text-remote-foreground-muted">
                {intl.formatMessage({
                  id: "settings.source.retiredProfilesDescription",
                })}
              </span>
            </summary>
            <div className="mt-2 space-y-1 pl-6">
              {retiredProfiles.map((profile) => (
                <div
                  key={profile.profileId}
                  className="flex min-w-0 flex-wrap items-center gap-2 py-1.5 text-remote-foreground-muted"
                >
                  <span className="font-mono text-ui-sm">
                    {profile.displayName ?? profile.transport}
                    {intl.formatMessage({
                      id: "settings.source.retiredNameSuffix",
                    })}
                  </span>
                  <span className="text-ui-sm">
                    {profile.retiredAt
                      ? `${intl.formatMessage(
                          { id: "settings.source.archivedAt" },
                          {
                            time: formatRelativeTimestamp(
                              profile.retiredAt,
                              locale,
                              intl.formatMessage,
                            ),
                          },
                        )} · ${intl.formatMessage({
                          id: "settings.source.retiredEntryNote",
                        })}`
                      : intl.formatMessage({
                          id: "settings.source.retiredEntryNote",
                        })}
                  </span>
                </div>
              ))}
            </div>
          </details>
        ) : null}
        <section className="border-t border-border pt-4">
          <h3 className="text-ui-base font-medium text-foreground">
            {intl.formatMessage({
              id: "settings.source.preferences",
            })}
          </h3>
          <div className="mt-3 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-ui-base text-foreground">
                  {intl.formatMessage({ id: "settings.source.hideProjectDeviceNames" })}
                </p>
                <p className="text-ui-sm text-remote-foreground-muted">
                  {intl.formatMessage({ id: "settings.source.hideProjectDeviceNamesDescription" })}
                </p>
              </div>
              <Switch
                data-testid="hide-project-device-names"
                checked={hideProjectDeviceNames}
                disabled={!onHideProjectDeviceNamesChange}
                onCheckedChange={onHideProjectDeviceNamesChange}
                aria-label={intl.formatMessage({ id: "settings.source.hideProjectDeviceNames" })}
              />
            </div>
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-ui-base text-foreground">
                  {intl.formatMessage({
                    id: "settings.source.startupAutoReconnect",
                  })}
                </p>
                <p className="text-ui-sm text-remote-foreground-muted">
                  {intl.formatMessage({
                    id: "settings.source.startupAutoReconnectDescription",
                  })}
                </p>
              </div>
              <Switch
                checked={startupAutoReconnect}
                disabled={busyOperations.has("startup-reconnect") || !onUpdateSettings}
                aria-busy={busyOperations.has("startup-reconnect")}
                onCheckedChange={(checked) => {
                  const previous = startupAutoReconnect;
                  setStartupAutoReconnect(checked);
                  void run("startup-reconnect", async () => {
                    try {
                      await onUpdateSettings?.({ remoteStartupAutoReconnectEnabled: checked });
                    } catch (cause) {
                      setStartupAutoReconnect(previous);
                      throw cause;
                    }
                  });
                }}
                aria-label={intl.formatMessage({
                  id: "settings.source.startupAutoReconnect",
                })}
              />
            </div>
          </div>
        </section>
        {ready && profiles.length === 0 && servers.length === 0 ? (
          <div className="space-y-3 py-4 text-center text-ui-base text-remote-foreground-muted">
            <p>{intl.formatMessage({ id: "settings.source.empty" })}</p>
            {onCreateConnection ? (
              <Button type="button" size="sm" onClick={onCreateConnection}>
                <Plus className="size-3.5" />
                {intl.formatMessage({ id: "settings.source.newConnection" })}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
      <Dialog
        open={Boolean(errorDetailsProfile)}
        onOpenChange={(open) => {
          if (!open) setErrorDetailsProfile(null);
        }}
      >
        <DialogContent>
          {errorDetailsProfile
            ? (() => {
                const state = stateByProfile.get(errorDetailsProfile.profileId);
                const classified = classifyRemoteConnectionError({
                  errorCode: state?.errorCode,
                  error: state?.error,
                  target: errorDetailsProfile.target,
                });
                return (
                  <>
                    <DialogHeader>
                      <DialogTitle>{intl.formatMessage({ id: classified.titleId })}</DialogTitle>
                      <DialogDescription>
                        {intl.formatMessage({ id: classified.reasonId })}
                      </DialogDescription>
                    </DialogHeader>
                    <details>
                      <summary>{intl.formatMessage({ id: "remote.error.details" })}</summary>
                      <pre className="whitespace-pre-wrap break-words text-ui-sm">
                        {state?.error ?? errorDetailsProfile.lastConnectError}
                      </pre>
                    </details>
                    <SourceServerUpdateActivity
                      active={false}
                      recent
                      logs={logsByProfileId[errorDetailsProfile.profileId] ?? []}
                    />
                  </>
                );
              })()
            : null}
        </DialogContent>
      </Dialog>
      <EditConnectionProfileDialog
        open={editingConnection !== null}
        profile={editingConnection?.profile ?? null}
        source={editingConnection?.server}
        focusField={editingConnection?.focusField}
        management={management}
        onOpenChange={(open) => {
          if (!open) setEditingConnection(null);
        }}
        onSaved={refresh}
      />
    </div>
  );
}
