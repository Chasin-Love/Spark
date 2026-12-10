import {
  compareSemverVersions,
  SOURCE_SERVER_LIFECYCLE_CONTROL_MIN_VERSION,
  SOURCE_SERVER_UPDATE_RUNNING_TASKS_ERROR_CODE,
} from "@spark/shared";
import type {
  SourceServerConnectionStateSnapshot,
  SourceServerManagementSnapshot,
  SourceServerRunningTask,
  SourceServerRunningTasksResult,
  SourceServerUpdateTarget,
} from "@spark/shared";
import type { ISourceServerManagementService } from "@spark/services";
import type { RemoteConnectionStatus } from "@/lib/remoteConnectionPresentation.js";
import { logger } from "@/logger.js";

function getErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object" || !("code" in error)) return undefined;
  return typeof error.code === "string" ? error.code : undefined;
}

/** The management error code for when the Host cannot silently obtain the connection credential (for example the SSH password was not saved and the device is offline). */
export function isSourceServerCredentialsRequiredError(error: unknown): boolean {
  return getErrorCode(error) === "credentials-required";
}

export type SourceServerLifecycleActionAvailability =
  | { visible: false }
  | { visible: true; enabled: boolean; requiresRemoteUpdate: boolean };

/**
 * The shared availability state of the remote-service lifecycle operations (restart and stop) in the device card's "More" (RDLC-01):
 * hidden while attention is needed (the five-state pending); disabled with an update hint when the last handshaken remote version is below the first supported version or unknown;
 * disabled while connecting, updating or another operation is in flight on this device; available when connected, unconnected or connection-failed.
 */
export function resolveSourceServerLifecycleActionAvailability(input: {
  status: RemoteConnectionStatus;
  deviceBusy: boolean;
  lastSeenVersion?: string;
}): SourceServerLifecycleActionAvailability {
  if (input.status === "pending") return { visible: false };
  // No command is sent to probe the capability: an old CLI would forward an unknown command to the TUI and hang, or treat `stop --wait` as an ack-style stop.
  const comparison = input.lastSeenVersion
    ? compareSemverVersions(input.lastSeenVersion, SOURCE_SERVER_LIFECYCLE_CONTROL_MIN_VERSION)
    : null;
  const requiresRemoteUpdate = comparison === null || comparison < 0;
  return {
    visible: true,
    requiresRemoteUpdate,
    enabled: !requiresRemoteUpdate && !input.deviceBusy && input.status !== "connecting",
  };
}

export type SourceServerReinstallAvailability =
  | { visible: false }
  | { visible: true; enabled: boolean };

/**
 * The availability state of "reinstall the remote service" (RDRI-01), shared by the device card's "More", the device card's error bar and the connection wizard's failure page.
 * The reinstall is executed by the CLI inside the local archive and depends on no remote control command, so there is no remote minimum-version threshold.
 * Hidden while attention is needed (the five-state pending) and when uninstalled: the former have their own primary actions, and for the latter the primary action is already "reinstall and connect".
 * Hidden when the last handshaken remote version is newer than the local one: the same entry would then actually be a downgrade, and downgrades go only through the existing confirmation; the real interception stays with the remote CLI's downgrade guard.
 */
export function resolveSourceServerReinstallAvailability(input: {
  status: RemoteConnectionStatus;
  deviceBusy: boolean;
  installState?: "installed" | "uninstalled";
  lastSeenVersion?: string;
  localVersion: string;
}): SourceServerReinstallAvailability {
  if (input.status === "pending" || input.installState === "uninstalled") return { visible: false };
  const comparison = input.lastSeenVersion
    ? compareSemverVersions(input.lastSeenVersion, input.localVersion)
    : null;
  if (comparison !== null && comparison > 0) return { visible: false };
  return { visible: true, enabled: !input.deviceBusy && input.status !== "connecting" };
}

/** The reinstall confirmation shared by the device card and the connection wizard; it is not a destructive operation, and running tasks are handled separately by the update chain's forced confirmation. */
export function getSourceServerReinstallConfirmation(input: {
  source: string;
  version: string;
  formatMessage: (descriptor: { id: string }, values?: Record<string, string>) => string;
}) {
  return {
    title: input.formatMessage({ id: "settings.source.reinstallRemoteServiceTitle" }),
    description: input.formatMessage(
      { id: "settings.source.reinstallRemoteServiceDescription" },
      { source: input.source, version: input.version.replace(/^v/iu, "") },
    ),
    confirmLabel: input.formatMessage({ id: "settings.source.reinstallRemoteServiceConfirm" }),
    intent: "source-server-reinstall",
  };
}

export async function runSourceServerUpdate(options: {
  management: ISourceServerManagementService;
  profileId: string;
  expectedTarget?: SourceServerUpdateTarget;
  /** The user has confirmed switching the newer remote down to the local Desktop version. */
  allowDowngrade?: boolean;
  confirmForce: () => Promise<boolean>;
}): Promise<SourceServerManagementSnapshot | null> {
  const request = {
    profileId: options.profileId,
    ...(options.expectedTarget ? { expectedTarget: options.expectedTarget } : {}),
  };
  const intent = options.allowDowngrade ? { allowDowngrade: true } : {};
  try {
    return await options.management.updateSource({ ...request, force: false, ...intent });
  } catch (error) {
    if (getErrorCode(error) !== SOURCE_SERVER_UPDATE_RUNNING_TASKS_ERROR_CODE) {
      throw error;
    }
    // Bug cause: a version required used to be directly equivalent to a force update, bypassing the running-Task guard.
    // force=true may be sent only after the guard rejects and the user then explicitly confirms the interruption.
    if (!(await options.confirmForce())) return null;
    return await options.management.updateSource({ ...request, force: true, ...intent });
  }
}

/** The downgrade second confirmation shared by the wizard and the device card; the version comes from the Host snapshot and the Renderer never compares versions itself. */
export function getSourceServerDowngradeConfirmation(
  state: Pick<SourceServerConnectionStateSnapshot, "currentVersion" | "availableVersion">,
  formatMessage: (descriptor: { id: string }, values?: Record<string, string>) => string,
) {
  const values = {
    version: state.currentVersion?.replace(/^v/iu, "") ?? "",
    current: state.availableVersion?.replace(/^v/iu, "") ?? "",
  };
  return {
    title: formatMessage({ id: "remote.downgradeConfirmTitle" }, values),
    description: formatMessage({ id: "remote.downgradeConfirmDescription" }, values),
    confirmLabel: formatMessage({ id: "remote.downgradeConfirm" }),
    cancelLabel: formatMessage({ id: "common.cancel" }),
  };
}

/** Reads the Host's activity projection after a guard rejection; when the old remote does not support it, the user is told explicitly that the list is unavailable. */
export async function getSourceServerForceUpdateDescription(
  management: ISourceServerManagementService,
  profileId: string,
  formatMessage: (id: string) => string,
): Promise<string> {
  const snapshot = await management.getSnapshot();
  const tasks = snapshot.states.find((state) => state.profileId === profileId)?.runningTasks;
  return (
    formatMessage("settings.source.forceUpdateDescription") +
    "\n\n" +
    (tasks?.length
      ? formatSourceServerRunningTasks(tasks)
      : formatMessage("remote.runningTasksUnavailable"))
  );
}

/** The display of the running-task list (shared by force-update and stop / restart-remote-service): each row is `sessionId — workspacePath`. */
export function formatSourceServerRunningTasks(tasks: readonly SourceServerRunningTask[]): string {
  return tasks.map((task) => `${task.sessionId} — ${task.workspacePath}`).join("\n");
}

/**
 * Reads the running tasks on the device before a stop / restart confirmation (RDLC-01). When the credential cannot be obtained silently it is thrown as is, and the caller shows the
 * credential-supplement hint without opening the confirmation; other read failures must not count as "no tasks", and the confirmation continues with the list unavailable.
 */
export async function readSourceServerRunningTasksForConfirmation(
  management: ISourceServerManagementService,
  sourceServerId: string,
): Promise<SourceServerRunningTasksResult> {
  try {
    return await management.getSourceRunningTasks(sourceServerId);
  } catch (error) {
    if (isSourceServerCredentialsRequiredError(error)) throw error;
    logger.warn(
      "[SourceServerLifecycle] running tasks read failed; showing the list as unavailable",
      {
        sourceServerId,
        error: error instanceof Error ? error.message : String(error),
      },
    );
    return { available: false };
  }
}

/**
 * The danger-confirmation explanation of stopping / restarting the remote service (RDLC-01), in order: the interruption note; the task list (when unavailable, that the device did not provide it;
 * when empty, that no task is running); Spark on other computers may restart the remote service; and when only stopping with "auto-reconnect on launch"
 * on, the next Spark launch will restart the remote service.
 */
export function getRemoteServiceLifecycleDescription(input: {
  action: "restart" | "stop";
  runningTasks: SourceServerRunningTasksResult;
  startupAutoReconnect: boolean;
  formatMessage: (id: string) => string;
}): string {
  const { runningTasks, formatMessage } = input;
  const taskSection = !runningTasks.available
    ? formatMessage("settings.source.remoteServiceRunningTasksUnavailable")
    : runningTasks.tasks.length > 0
      ? formatSourceServerRunningTasks(runningTasks.tasks)
      : formatMessage("settings.source.remoteServiceNoRunningTasks");
  return [
    formatMessage("settings.source.remoteServiceInterruptionDescription"),
    taskSection,
    formatMessage("settings.source.remoteServiceOtherClientsNotice"),
    ...(input.action === "stop" && input.startupAutoReconnect
      ? [formatMessage("settings.source.stopRemoteServiceStartupReconnectNotice")]
      : []),
  ].join("\n\n");
}
