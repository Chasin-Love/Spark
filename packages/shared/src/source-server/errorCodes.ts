import { z } from "zod";

export const SOURCE_SERVER_INSTALL_REQUIRED_ERROR_CODE = "source-server-install-required" as const;
export const SOURCE_SERVER_UPGRADE_REQUIRED_ERROR_CODE = "source-server-upgrade-required" as const;
export const SOURCE_SERVER_UPDATE_RUNNING_TASKS_ERROR_CODE =
  "source-server-update-running-tasks" as const;
export const SOURCE_SERVER_DOWNGRADE_UNCONFIRMED_ERROR_CODE =
  "source-server-downgrade-unconfirmed" as const;
/** An update of the same device is in progress, and this connection was rejected before writing state and logs; it can be retried after the update completes (R3 section 6.3). */
export const SOURCE_SERVER_UPDATE_IN_PROGRESS_ERROR_CODE =
  "source-server-update-in-progress" as const;
export const WORKSPACE_TASK_IDENTITY_CONFLICT_ERROR_CODE =
  "workspace-task-identity-conflict" as const;
export const WORKSPACE_CONFIG_FILE_CONFLICT_ERROR_CODE = "workspace-config-file-conflict" as const;
export const WORKSPACE_MIGRATION_PLAN_DIVERGED_ERROR_CODE =
  "workspace-migration-plan-diverged" as const;
export const WORKSPACE_SESSION_GENERATION_CHANGED_ERROR_CODE =
  "workspace-session-generation-changed" as const;
export const REMOTE_BIND_CANCELED_ERROR_CODE = "remote-bind-canceled" as const;
export const REMOTE_WORKSPACE_BIND_SESSION_MISSING_ERROR_CODE =
  "remote-workspace-bind-session-missing" as const;
export const REMOTE_WORKSPACE_DIRECTORY_UNAVAILABLE_ERROR_CODE =
  "remote-workspace-directory-unavailable" as const;
/** The remote read of the project directory did not return before the deadline; the directory itself may not be unavailable, and it can be retried. */
export const REMOTE_WORKSPACE_DIRECTORY_UNRESPONSIVE_ERROR_CODE =
  "remote-workspace-directory-unresponsive" as const;
/**
 * The deadline for opening a remote project directory (reading the directory + registering identity); on timeout it reports
 * REMOTE_WORKSPACE_DIRECTORY_UNRESPONSIVE_ERROR_CODE. Main's bind fallback must be later than it.
 */
export const REMOTE_WORKSPACE_PREPARATION_TIMEOUT_MS = 30_000;
export const REMOTE_RECOVERY_BUDGET_EXHAUSTED_ERROR_CODE =
  "remote-recovery-budget-exhausted" as const;
export const SOURCE_SERVER_IDENTITY_CHANGE_PENDING_ERROR_CODE =
  "source-server-identity-change-pending" as const;
export const SOURCE_SERVER_REMOVE_CALLBACK_MISSING_ERROR_CODE =
  "source-server-remove-callback-missing" as const;
export const SOURCE_SERVER_REMOVE_CALLBACK_FAILED_ERROR_CODE =
  "source-server-remove-callback-failed" as const;
export const SOURCE_SERVER_REMOVE_PERSIST_FAILED_ERROR_CODE =
  "source-server-remove-persist-failed" as const;
/** The remote Supervisor failed to stop Core and entered stop-failed, still holding the data-root lock (R2 section 8.1). */
export const SOURCE_SERVER_STOP_FAILED_ERROR_CODE = "source-server-stop-failed" as const;
/** The remote Supervisor did not respond within the control timeout; the CLI does not force-kill it (R2 section 8.1). */
export const SOURCE_SERVER_CONTROL_UNRESPONSIVE_ERROR_CODE =
  "source-server-control-unresponsive" as const;

export const PUBLIC_ZCODE_ERROR_CODES = [
  "remote-authentication-failed",
  // The server requires interactive verification after the password (for example a one-time code); currently only password, private key and SSH agent are supported.
  "remote-authentication-unsupported",
  "remote-host-unreachable",
  "remote-connection-timeout",
  "remote-host-not-found",
  "remote-host-key-changed",
  "remote-download-failed",
  "remote-upload-failed",
  "remote-preflight-failed",
  "remote-install-failed",
  "remote-space-insufficient",
  "remote-permission-denied",
  // The remote system or architecture is outside the supported range (native Windows host, non-x64/arm64); retrying and switching to a direct download are both useless.
  "remote-platform-unsupported",
  "remote-connection-canceled",
  "remote-connection-unknown",
  SOURCE_SERVER_INSTALL_REQUIRED_ERROR_CODE,
  SOURCE_SERVER_UPGRADE_REQUIRED_ERROR_CODE,
  SOURCE_SERVER_UPDATE_RUNNING_TASKS_ERROR_CODE,
  SOURCE_SERVER_DOWNGRADE_UNCONFIRMED_ERROR_CODE,
  SOURCE_SERVER_UPDATE_IN_PROGRESS_ERROR_CODE,
  WORKSPACE_TASK_IDENTITY_CONFLICT_ERROR_CODE,
  WORKSPACE_CONFIG_FILE_CONFLICT_ERROR_CODE,
  WORKSPACE_MIGRATION_PLAN_DIVERGED_ERROR_CODE,
  WORKSPACE_SESSION_GENERATION_CHANGED_ERROR_CODE,
  REMOTE_BIND_CANCELED_ERROR_CODE,
  REMOTE_WORKSPACE_BIND_SESSION_MISSING_ERROR_CODE,
  REMOTE_WORKSPACE_DIRECTORY_UNAVAILABLE_ERROR_CODE,
  REMOTE_WORKSPACE_DIRECTORY_UNRESPONSIVE_ERROR_CODE,
  REMOTE_RECOVERY_BUDGET_EXHAUSTED_ERROR_CODE,
  SOURCE_SERVER_IDENTITY_CHANGE_PENDING_ERROR_CODE,
  SOURCE_SERVER_REMOVE_CALLBACK_MISSING_ERROR_CODE,
  SOURCE_SERVER_REMOVE_CALLBACK_FAILED_ERROR_CODE,
  SOURCE_SERVER_REMOVE_PERSIST_FAILED_ERROR_CODE,
  SOURCE_SERVER_STOP_FAILED_ERROR_CODE,
  SOURCE_SERVER_CONTROL_UNRESPONSIVE_ERROR_CODE,
] as const;

export type PublicSparkErrorCode = (typeof PUBLIC_ZCODE_ERROR_CODES)[number];

export const publicSparkErrorCodeSchema = z.enum(PUBLIC_ZCODE_ERROR_CODES);

const publicSparkErrorCodeSet = new Set<string>(PUBLIC_ZCODE_ERROR_CODES);

export function isPublicSparkErrorCode(value: unknown): value is PublicSparkErrorCode {
  return typeof value === "string" && publicSparkErrorCodeSet.has(value);
}
