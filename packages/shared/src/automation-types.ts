import type { SparkTaskMode } from "./forge-task-types-core.js";
import type { SparkAutomationBotDeliveryTarget } from "./bots.js";
import type { ModelSelection } from "./model-selection.js";

// ---- Scheduled task (Automation) domain types ----
// automation / automation_runs are stored in tasks-index.sqlite.
// These are the camelCase domain types reused across services / cli / desktop / ui; the sqlite column names are snake_case.

/** The total number of scheduled task definitions a single local task index may keep; all lifecycle states count. */
export const AUTOMATION_CREATE_LIMIT = 20;
export const AUTOMATION_CREATE_LIMIT_ERROR_CODE = "AUTOMATION_CREATE_LIMIT_REACHED";

export function isAutomationCreateLimitError(error: unknown): boolean {
  const message = typeof error === "string" ? error : error instanceof Error ? error.message : "";
  return message.includes(AUTOMATION_CREATE_LIMIT_ERROR_CODE);
}

/** The lifecycle of a whole automation. */
export type SparkAutomationLifecycleStatus = "active" | "completed" | "failed" | "paused";

/** The dispatch information state of the current round of a single automation (for UI/diagnostics). */
export type SparkAutomationDispatchStatus =
  | "idle"
  | "claimed"
  | "dispatched"
  | "failed_to_dispatch";

/** The workspace location; always local in this phase, with remote reserved. */
export type SparkAutomationLocationKind = "local" | "remote";

/** The trigger source: scheduled or run immediately. */
export type SparkAutomationTrigger = "schedule" | "manual";

/** A custom repeat rule; cronExpr is kept for compatibility display, and scheduling treats this field as authoritative. */
export interface SparkAutomationScheduleRule {
  unit: "minute" | "hourly" | "daily" | "weekly" | "monthly" | "yearly";
  interval: number;
  hour: number;
  minute: number;
  anchorAt: number;
  weekdays?: number[];
  monthDays?: number[];
  /** For yearly: the human month 1-12. When absent it falls back to the month of anchorAt (compatible with old records without this field). */
  months?: number[];
  monthlyMode?: "date" | "weekday";
}

/**
 * The unit enum of the session-side long-interval period carrier. The same set as scheduleRule.unit, but the carrier is a controlled input
 * (the model cannot write a full scheduleRule directly), and the service layer normalizes it into the authoritative scheduleRule.
 */
export type SparkAutomationIntervalUnit = SparkAutomationScheduleRule["unit"];

/** The dispatch result of a single run (authoritative in the scheduler, and drives retries). skipped = the trigger window was missed. */
export type SparkAutomationRunDispatchStatus =
  | "claimed"
  | "dispatched"
  | "failed_to_dispatch"
  | "skipped";

/** The run result after a single run produced a session (written back by the session runtime, for display only). */
export type SparkAutomationRunOutcome = "running" | "succeeded" | "failed" | "stopped";

/** A scheduled task definition + scheduling state. */
export interface SparkAutomation {
  projectId?: string | null;
  hostId?: string;
  /** Fixed when the definition is created, and afterwards does not follow edits to the virtual project roots. */
  additionalDirectories?: string[];
  automationId: string;
  title: string;
  /** A 5-field cron, in the local time zone. */
  cronExpr: string;
  prompt: string;
  /** When missing it means the Select stage keeps following the Workspace preference; when present it fixes a structured model intent. */
  modelSelection?: ModelSelection;
  /** Permission mode; passed through to createTask on dispatch, and defaults to the workspace default when absent. */
  mode?: SparkTaskMode;
  /** workspaceIdentity?.trim() || workspacePath */
  workspaceKey: string;
  workspacePath: string;
  workspaceIdentity?: string;
  /** A cron created inside a session is bound to the current task; all later triggers are delivered back to that task, and no new session is created. */
  targetTaskId?: string;
  locationKind: SparkAutomationLocationKind;
  /** true = infinite loop; false = finite times (used together with maxRuns). */
  recurring: boolean;
  maxRuns?: number;
  /** The end time of a custom repeat (the end of the locally selected day, as a millisecond timestamp). */
  endAt?: number;
  scheduleRule?: SparkAutomationScheduleRule;
  /** Whether the read-only schedule of a session origin has been explicitly deleted and reset by the user on the management page. */
  scheduleEditedByUser?: boolean;
  runCount: number;
  enabled: boolean;
  lifecycleStatus: SparkAutomationLifecycleStatus;
  nextRunAt?: number;
  lastRunAt?: number;
  dispatchStatus: SparkAutomationDispatchStatus;
  dispatchAttempts: number;
  retryAt?: number;
  lastError?: string;
  createdAt: number;
  updatedAt: number;
}

/** The parse result of parseAutomationRunId; scheduledAt exists only for schedule triggers. */
export interface SparkAutomationRunIdParts {
  automationId: string;
  trigger: SparkAutomationTrigger;
  /** The theoretical trigger time of this round embedded in the runId (Unix milliseconds). */
  scheduledAt?: number;
}

/**
 * The only parsing entry of the runId contract (see SparkAutomationRun.runId); desktop host/scheduler and
 * CLI telemetry do not each guess the format from strings. Input that matches neither of the two declared formats always returns null.
 */
export function parseAutomationRunId(runId: string): SparkAutomationRunIdParts | null {
  const separatorIndex = runId.indexOf(":");
  if (separatorIndex <= 0) return null;
  const automationId = runId.slice(0, separatorIndex);
  const rest = runId.slice(separatorIndex + 1);
  if (rest.startsWith("manual:")) {
    return rest.length > "manual:".length ? { automationId, trigger: "manual" } : null;
  }
  const scheduledAt = Number(rest);
  if (!Number.isSafeInteger(scheduledAt) || scheduledAt <= 0) return null;
  return { automationId, trigger: "schedule", scheduledAt };
}

/** The run history / runId idempotency ledger of one trigger. */
export interface SparkAutomationRun {
  /** automationId:scheduledAt / automationId:manual:uuid */
  runId: string;
  automationId: string;
  workspaceKey: string;
  scheduledAt?: number;
  trigger: SparkAutomationTrigger;
  /** Fixed after Select turns into Submission; dispatch retries of the same run must not re-read the Workspace preference. */
  modelSelection?: ModelSelection;
  dispatchStatus: SparkAutomationRunDispatchStatus;
  outcome?: SparkAutomationRunOutcome;
  /** Backfilled after dispatched succeeds, used for history navigation. */
  sessionId?: string;
  error?: string;
  attempts: number;
  createdAt: number;
  updatedAt: number;
}

/** The input for creating an automation (the workspace is injected by the caller from the session context). */
export interface SparkAutomationCreateParams {
  projectId?: string | null;
  hostId?: string;
  /** Fixed when the definition is created, and afterwards does not follow edits to the virtual project roots. */
  additionalDirectories?: string[];
  title: string;
  cronExpr: string;
  /** Used only at creation: converted by the service layer into cronExpr based on the real current time, and not written to the database. */
  relativeDelayMinutes?: number;
  prompt: string;
  modelSelection?: ModelSelection;
  mode?: SparkTaskMode;
  workspacePath: string;
  workspaceIdentity?: string;
  /** Injected by the runtime when created inside the current session, and not controllable by the model. */
  targetTaskId?: string;
  /** Injected by the Host when a Bot session is created; used only for the scheduler's terminal-state push back, and does not enter the UI display model. */
  botDeliveryTarget?: SparkAutomationBotDeliveryTarget;
  recurring: boolean;
  maxRuns?: number;
  endAt?: number;
  scheduleRule?: SparkAutomationScheduleRule;
  /**
   * The session-side custom repeat carrier. Every N minutes/hours/days/weeks/months/years is submitted as a pair of intervalUnit + interval,
   * the real interval is carried by the authoritative scheduleRule normalized by the service layer; cronExpr is only a valid compatibility display.
   * Mutually exclusive with scheduleRule and relativeDelayMinutes. undefined = the carrier is not used.
   */
  intervalUnit?: SparkAutomationIntervalUnit;
  /** An integer interval of 1-200, which must be paired with intervalUnit. */
  interval?: number;
}

/** The mutable fields for editing an automation. */
export interface SparkAutomationUpdateParams {
  title?: string;
  cronExpr?: string;
  prompt?: string;
  /** undefined = no change; null = clear, falling back to the Workspace preference. */
  modelSelection?: ModelSelection | null;
  /** undefined = no change; null = clear, falling back to the workspace default permission mode. */
  mode?: SparkTaskMode | null;
  recurring?: boolean;
  /** undefined = usually no change; when recurring=true the domain layer automatically clears the old cap; an explicit null must be passed together with recurring=true. */
  maxRuns?: number | null;
  /** undefined = no change; null = never ends. */
  endAt?: number | null;
  /** undefined = no change; null = restore to an ordinary cron. */
  scheduleRule?: SparkAutomationScheduleRule | null;
  /**
   * The session-side custom repeat carrier (the same as the create side). Submitted as a pair of intervalUnit + interval, and the service layer
   * normalizes it into the authoritative scheduleRule (anchorAt is reset to the time of this modification). undefined = no change.
   */
  intervalUnit?: SparkAutomationIntervalUnit;
  /** An integer interval of 1-200, which must be paired with intervalUnit. */
  interval?: number;
  /** Written by the management page only when the user actually modifies the schedule; undefined = keep the original origin state. */
  scheduleEditedByUser?: boolean;
}

/** The execution directory resolved by the Host when the definition was created; dispatch reads only this snapshot and does not re-resolve the project roots. */
export interface ProjectExecutionSnapshot {
  projectId: string | null;
  hostId: string;
  workspacePath: string;
  workspaceIdentity?: string;
  additionalDirectories: string[];
}
