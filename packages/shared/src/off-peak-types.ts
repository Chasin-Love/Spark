import type { SparkTaskMode } from "./zcode-task-types-core.js";
import type { ModelSelection } from "./model-selection.js";

// ---- Idle-time task (Off-Peak Task) domain types ----
// off_peak_tasks are stored in tasks-index.sqlite.
// It shares the scheduler process and dispatch pipeline with automation, but the data tables, message types and state machine are all independent,
// and adding fields to SparkAutomation is forbidden. sqlite column names are snake_case, and here they are cross-domain camelCase domain types.

/**
 * The six client execution states (the server admission states queued/ready/active/expired/settled are another axis):
 * queued = queued waiting for the server ready; paused = the user Pauses dispatch; running = executing;
 * permission/elicitation wait inside an ordinary session and the aggregate state stays running; completed/failed/cancelled = terminal states.
 */
export type SparkOffPeakTaskStatus =
  | "queued"
  | "paused"
  | "running"
  | "completed"
  | "failed"
  | "cancelled";

/** The set of terminal states: irreversible exit (a state machine invariant). */
export const OFF_PEAK_TERMINAL_STATUSES = ["completed", "failed", "cancelled"] as const;

export function isOffPeakTerminalStatus(
  status: SparkOffPeakTaskStatus,
): status is "completed" | "failed" | "cancelled" {
  return (OFF_PEAK_TERMINAL_STATUSES as readonly string[]).includes(status);
}

/** The expiry mark stays consistent across App/CLI; the specific ready/active reason is kept in the original business error code. */
export const OFF_PEAK_TICKET_EXPIRED_MARKER = "off-peak-ticket-expired";

/** The server uses separate codes for a ticket that expired unactivated and for a run timeout; the Host must close out both, and must not miss an active timeout. */
export function isOffPeakTicketExpiredCode(code: string | number | undefined): boolean {
  return code === "3102" || code === 3102 || code === "3106" || code === 3106;
}

/** The Off-Peak Provider has the same identity as the current account Family; a task saves the exact selection and does not silently migrate across Families. */
export const OFF_PEAK_PROVIDER_IDS = {
  zai: "account:zai-offpeak-idle-plan",
  bigmodel: "account:bigmodel-offpeak-idle-plan",
} as const;

export function resolveOffPeakProviderId(
  family: "zai" | "bigmodel",
): (typeof OFF_PEAK_PROVIDER_IDS)[typeof family] {
  return OFF_PEAK_PROVIDER_IDS[family];
}

/** The real Coding Plan shape that the current selected connection offers for Off-Peak use. */
// zai/bigmodel Team Plan is symmetrized, adding the zai-team kind.
export type OffPeakCodingPlanKind =
  | "zai-personal"
  | "bigmodel-personal"
  | "bigmodel-team"
  | "zai-team";

/**
 * The redacted Coding Plan support boundary. The renderer only consumes this result, and does not read the JWT/API Key.
 * `connection_unavailable` covers a missing provider, disabled, expired, and an invalid Team runtime key together;
 * none of these cases may fall back to another cached connection.
 */
export type OffPeakCodingPlanUnsupportedReason =
  | "provider_family_unselected"
  | "provider_family_api_key_mode"
  | "provider_identity_mismatch"
  | "connection_unselected"
  | "start_plan_not_supported"
  | "connection_unavailable"
  | "selection_changed"
  | "jwt_missing";

export type OffPeakCodingPlanSupport =
  | {
      supported: true;
      kind: OffPeakCodingPlanKind;
      providerFamily: "zai" | "bigmodel";
      providerId: string;
    }
  | {
      supported: false;
      reason: OffPeakCodingPlanUnsupportedReason;
    };

/**
 * An instant snapshot of the server's ticket-taking quota.
 * Used only to judge whether a new ticket can be created; the real POST /ticket is still the final admission authority.
 */
export interface OffPeakTakeNumberAvailability {
  canTakeNumber: boolean;
  /** When tickets cannot currently be taken, the earliest recovery time given by the server, in Unix milliseconds. */
  nextTakeAt?: number;
}

export function isOffPeakTicketExpiredError(message: string | undefined): boolean {
  return Boolean(message?.includes(OFF_PEAK_TICKET_EXPIRED_MARKER));
}

/** One idle-time task: creating from the form takes a ticket and queues, and dispatch creates a new session via createTask. */
export interface SparkOffPeakTask {
  projectId?: string | null;
  hostId?: string;
  /** Frozen at definition creation, and afterwards does not follow edits to the virtual project roots. */
  additionalDirectories?: string[];
  /** The local primary key, also used as the server task_id (stable, across multiple tickets, D26). */
  offPeakTaskId: string;
  /** The Snowflake ticket_id returned by the server when taking a ticket; updated on every re-take (3h-expiry resume / Continue re-take). */
  serverTicketId?: string;
  /** The form Task title. */
  title: string;
  /** The host conversation taskId; backfilled after the first successful dispatch (form: new session; in-session creation: binds the session's first run), non-empty = has already run. */
  conversationId?: string;
  /**
   * The run session. Backfilled after the first run of a form creation; an in-session creation writes the current session id at creation time,
   * and the first run resumes that session instead of creating a new one. Used to resume the same session for continuation / interruption recovery.
   */
  sessionId?: string;
  /** The current title of the bound session (joined from tasks-index at list time, a read-only derivation, not persisted). */
  sessionTitle?: string;
  /** The form Instructions. */
  prompt: string;
  /** All four permission tiers are open, mapped to the existing SparkTaskMode, defaulting to "default" (Ask for approval). */
  permissionMode: SparkTaskMode;
  /**
   * The structured Submission selection fixed when the creation was accepted.
   *
   * Old database records may have only model/thought_level, and it is temporarily empty on read; such tasks must be kept for the user
   * to repair, but cannot enter scheduling until the complete Selection is restored.
   */
  modelSelection?: ModelSelection;
  /** A read-only diagnostic fact for when an old record cannot reliably restore the Selection. */
  modelSelectionIssue?: {
    code: "repair-required";
    legacyModelId?: string;
    legacyReasoningLevel?: string;
  };
  /** workspaceIdentity?.trim() || workspacePath */
  workspaceKey: string;
  workspacePath: string;
  workspaceIdentity?: string;
  status: SparkOffPeakTaskStatus;
  /** The basis for FIFO order (the server's authoritative order is decided by ticket-taking order, and locally it is only for display/dispatch sorting). */
  queuedAt: number;
  startedAt?: number;
  endedAt?: number;
  failureReason?: string;
  /** Shown in the completion notification and the status bar; reuses the existing task diff backfill. */
  filesChanged?: number;
  /** The time the server ack was written off at a terminal state; undefined = not written off, and the outbox re-reports. */
  settledAt?: number;
  /**
   * The time the user deleted the local History row.
   * Controls only History visibility; does not delete the task/session, and does not clear any execution field.
   */
  historyDeletedAt?: number;
  // -- Server sync snapshot (written by host offPeakTaskSync / read across processes by the scheduler) --
  /** The time the ticket was successfully taken (POST /ticket ack); undefined = no ticket taken. */
  registeredAt?: number;
  /** Server ready (coarse valve): true = the off-peak window is open and a number has come up, and the scheduler can claim and dispatch. */
  schedulable?: boolean;
  /** The queue position, for the UI "#N in queue". */
  queuePosition?: number;
  /** The next poll time (the interval is issued by the server's next_poll_after). */
  nextPollAt?: number;
  createdAt: number;
  updatedAt: number;
}

/** The input for creating an idle-time task (the workspace is injected by the caller from context; ticket-taking happens first in the service layer, and persisting happens only on success). */
export interface SparkOffPeakTaskCreateParams {
  projectId?: string | null;
  hostId?: string;
  /** Frozen at definition creation, and afterwards does not follow edits to the virtual project roots. */
  additionalDirectories?: string[];
  title: string;
  prompt: string;
  permissionMode: SparkTaskMode;
  modelSelection: ModelSelection;
  workspacePath: string;
  workspaceIdentity?: string;
  /** In-session creation: binds the session where it was created, and the first run resumes that session (aligned with CronCreate targetTaskId). Not passed for a form creation. */
  boundSessionId?: string;
}

/** The stable ticket state returned at the creation boundary; the same value as the server ticket state, but does not expose the server ticket ID. */
export type OffPeakTaskTicketInitialState =
  | "queued"
  | "ready"
  | "active"
  | "expired"
  | "settled"
  | "not_found";

export type OffPeakTaskCreateFailureStage =
  | "client_validation"
  | "ticket_request"
  | "local_persist";

export type OffPeakTaskCreateErrorCategory =
  | "client_validation"
  | "eligibility_3101"
  | "quota_3103"
  | "network"
  | "invalid_response"
  | "local_persist"
  | "unknown";

/**
 * The discriminated union for the create RPC. A failure keeps only a stable category/business code, and a raw error or response body must not be carried across the RPC.
 * providerName has been narrowed on the Host side to an explicitly safe hostname, and a full URL is not allowed.
 */
export type OffPeakTaskCreateResult =
  | {
      ok: true;
      task: SparkOffPeakTask;
      ticketInitialState: OffPeakTaskTicketInitialState;
      queuePosition?: number;
      providerName: string;
    }
  | {
      ok: false;
      failureStage: OffPeakTaskCreateFailureStage;
      errorCategory: OffPeakTaskCreateErrorCategory;
      errorCode: string;
      providerName: string;
    };
