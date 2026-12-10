// ============================================================
// Auto-resume quota-stopped runs at the appointed time
// ============================================================
// Spec: apps/spark-cli/packages/dynamic-workflow/docs/execution-engine.md "Resuming after a quota
// reset」。
//
// Problem: when a sub-agent hits 1308 / 1310 (5-hour, weekly / monthly quota exhausted) the whole run stops as stopped(provider),
// and a human or the main agent must manually ResumeWorkflowRun after quota recovery. Field data (a heavy user 20-day log, 2026-10): 22
// runs stopped on quota, 17 were manually resumed afterward, 5 were shelved for good.
//
// Approach: the stop record already carries the reset moment (`failure.providerStop.resetAt`, read from Retry-After or the raw text by adapters
// inspectWorkflowModelFailure). This module auto-resumes {@link WORKFLOW_QUOTA_RESUME_MARGIN_MS} after it.
//   - **The only source of truth is the journal run row**. The timer is only a wakeup: at the moment it re-reads the row, and only if it is still the same quota stop
//
//     (same resetAt) does it resume. A manual Resume, an AmendWorkflow replacement (superseded), or the run stopping on another reason in the meantime,
//     are all read from the row: no resume, no memory-to-store syncing.
//   - **Two entries**: this-session App construction (cold-start scan of this session recent runs: resume the due ones immediately, schedule
//     timers for the not-yet-due), and run settlement inside this process (subscribeRunSettled). Once a run stops it no longer blocks session reclamation,
//     and an in-process timer may not live to the reset moment; the cold-start scan is the makeup for that - resume the next time that session opens.
//   - **No looping**: when the provider still refuses past the reset moment and reports the same (or an earlier) reset moment, do not resume again, only log;
//     otherwise it would hit quota every margin.
//   - **Spacing between repeated resumes**: each auto-resume of the same run in this process pushes the next earliest start moment further out: starting from
//     {@link WORKFLOW_QUOTA_RESUME_MIN_SPACING_MS} since the last start, doubling each time, capped at
//     {@link WORKFLOW_QUOTA_RESUME_MAX_SPACING_MS}. "No looping" guards an unmoving reset moment; this one guards a
//     reset moment that moves but is wrong (for example a quota stop returning a seconds-long Retry-After), which otherwise would resume every minute and hit quota once.
//     Real quota windows are hours apart and never touch this spacing.
//   - **Bounded makeup for transient refusals**: when resume answers `already_running` or throws (execution boundary, close race), retry after one margin,
//     at most {@link WORKFLOW_QUOTA_RESUME_RETRY_LIMIT} times; every makeup still reads the row first. Other refusals mean the run
//     retry, at most {@link WORKFLOW_QUOTA_RESUME_RETRY_LIMIT} times; every makeup still reads the row first. Other refusals mean the run
//     cannot continue as-is; no makeup. With makeups exhausted and the row still a quota stop, the next cold-start scan tries again.
//   - **Self-healing without dragging the process down**: journal reads in the timer and the settlement subscription converge the same way as the cold-start scan; a read failure only logs one
//     truncated line and skips this resume; an exception never escapes a timer callback or subscription callback (MR !3072 review CR-01).
//
// The resume itself is injected by the caller (create-app: unified execution boundary -> port.resume -> runtime re-arm tracking), walking the same path as the UI
// "Resume", so terminal notification, background-task entry and resident guardrails are all in place.

import type {
  DynamicWorkflowRunResumeErrorReason,
  DynamicWorkflowRunResumeResult,
  Logger,
} from "@spark/contracts";
import type { JournalStorePort, RunRecord } from "@spark/dynamic-workflow";
import type { DwfRunSessionListItem } from "@spark/adapters/storage";
import { defaultSchedule } from "./workflow-driver-helpers.js";

/** Wait one more minute after the reset moment: server-side windows round to seconds and clocks differ across ends; arriving early only hits quota once more. */
export const WORKFLOW_QUOTA_RESUME_MARGIN_MS = 60_000;
/** The setTimeout ceiling (about 24.8 days). A monthly quota can be further: wake once at this ceiling, re-read the row, then reschedule. */
const MAX_TIMER_DELAY_MS = 2_147_483_647;
/** The cold-start scan row-count bound: same order as the session run-list cap; only the recent ones are looked at. */
const COLD_START_SCAN_LIMIT = 64;
/** The minimum spacing between two auto-resumes of the same run (from the second one on), doubling each time up to {@link WORKFLOW_QUOTA_RESUME_MAX_SPACING_MS}. */
export const WORKFLOW_QUOTA_RESUME_MIN_SPACING_MS = 10 * 60_000;
/** The spacing cap: below the shortest real quota window (5 hours), so a normal resume is never delayed by it. */
export const WORKFLOW_QUOTA_RESUME_MAX_SPACING_MS = 60 * 60_000;
/** The retry-count bound after transient refusals; one {@link WORKFLOW_QUOTA_RESUME_MARGIN_MS} apart. */
export const WORKFLOW_QUOTA_RESUME_RETRY_LIMIT = 2;
/** The refusal that passes: the same runId is in flight in this process (for example the user clicked resume at the same moment). Every other refusal means the run itself cannot continue. */
const TRANSIENT_RESUME_REFUSALS: ReadonlySet<DynamicWorkflowRunResumeErrorReason> = new Set([
  "already_running",
]);
/** The bound on error text in logs: storage-layer exception text can carry a whole SQL statement or path. */
const LOG_ERROR_MESSAGE_MAX_CHARS = 500;

export interface WorkflowQuotaAutoResumeDeps {
  journal: Pick<JournalStorePort, "getRun"> & {
    listRunsByParentSession?: (parentSessionId: string, limit: number) => DwfRunSessionListItem[];
  };
  parentSessionId: string;
  subscribeRunSettled: (listener: (notice: { runId: string }) => void) => () => void;
  /** Resume a run and re-arm tracking (injected by create-app). */
  resume: (runId: string) => Promise<DynamicWorkflowRunResumeResult>;
  /** Test injection; the default is the real clock and an unref setTimeout. */
  clock?: { now(): number; schedule(callback: () => void, delayMs: number): () => void };
  logger?: Logger;
}

export interface WorkflowQuotaAutoResume {
  /** Called on App close: unsubscribe settlements, cancel all timers. Idempotent. */
  dispose(): void;
}

/**
 * If this row is "quota stop with a reset moment", returns the moment it should resume; otherwise undefined. Pure function, shared by
 * the due recheck and the scheduler, so the criterion lives in one place.
 */
export function quotaResumeAt(
  row: Pick<RunRecord, "status" | "stopReason" | "failure"> | undefined,
): number | undefined {
  if (row?.status !== "stopped" || row.stopReason !== "provider") return undefined;
  const stop = row.failure?.providerStop;
  if (stop?.kind !== "quota" || typeof stop.resetAt !== "number") return undefined;
  return stop.resetAt + WORKFLOW_QUOTA_RESUME_MARGIN_MS;
}

export function startWorkflowQuotaAutoResume(
  deps: WorkflowQuotaAutoResumeDeps,
): WorkflowQuotaAutoResume {
  const clock = deps.clock ?? { now: () => Date.now(), schedule: defaultSchedule };
  const timers = new Map<string, () => void>();
  /** The moment behind each run latest auto-resume in this process: no advance, no more resumes (see the file-header "no looping"). */
  const lastResumedAt = new Map<string, number>();
  /** Each run latest auto-resume start moment and cumulative count in this process: computes the next earliest moment (see the file-header "spacing"). */
  const resumeStarts = new Map<string, { at: number; count: number }>();
  let disposed = false;

  const logContext = (runId: string) => ({
    module: "bootstrap.app",
    parentSessionId: deps.parentSessionId,
    runId,
  });

  /** Read one row; a read failure is logged and treated as "no resumable row", exceptions never leave this module (see the file-header "self-healing without dragging the process down"). */
  const readRow = (runId: string): RunRecord | undefined => {
    try {
      return deps.journal.getRun(runId);
    } catch (error) {
      deps.logger?.warn?.("Dynamic workflow quota auto-resume could not read the run", {
        ...logContext(runId),
        errorMessage: clippedErrorMessage(error),
        event: "dynamic_workflow.quota_resume.read_failed",
      });
      return undefined;
    }
  };

  const arm = (runId: string, resumeAt: number): void => {
    const previous = lastResumedAt.get(runId);
    if (previous !== undefined && resumeAt <= previous) {
      deps.logger?.warn?.("Dynamic workflow quota auto-resume skipped: reset time did not move", {
        ...logContext(runId),
        event: "dynamic_workflow.quota_resume.not_advancing",
        previousResumeAt: previous,
        resumeAt,
      });
      // Also cancel the still-pending makeup: when resume threw but had actually started and stopped again in the same window, the makeup would hit quota once more.
      timers.get(runId)?.();
      timers.delete(runId);
      return;
    }
    timers.get(runId)?.();
    const startAt = Math.max(resumeAt, earliestNextStart(runId));
    const delayMs = Math.min(Math.max(0, startAt - clock.now()), MAX_TIMER_DELAY_MS);
    timers.set(
      runId,
      clock.schedule(() => fire(runId, resumeAt, WORKFLOW_QUOTA_RESUME_RETRY_LIMIT), delayMs),
    );
    deps.logger?.info?.("Dynamic workflow quota auto-resume scheduled", {
      ...logContext(runId),
      event: "dynamic_workflow.quota_resume.scheduled",
      resumeAt,
      ...(startAt === resumeAt ? {} : { spacedUntil: startAt }),
    });
  };

  /** The earliest moment the next auto-resume may start; unbounded when this process has never auto-resumed it. */
  const earliestNextStart = (runId: string): number => {
    const previous = resumeStarts.get(runId);
    if (previous === undefined) return Number.NEGATIVE_INFINITY;
    const spacing = Math.min(
      WORKFLOW_QUOTA_RESUME_MIN_SPACING_MS * 2 ** (previous.count - 1),
      WORKFLOW_QUOTA_RESUME_MAX_SPACING_MS,
    );
    return previous.at + spacing;
  };

  /** After a transient failure, make up after one margin; not via arm, because lastResumedAt already recorded this moment and arm would read it as "no advance". */
  const retryLater = (runId: string, resumeAt: number, retriesLeft: number): void => {
    if (disposed) return;
    // The settlement callback has meanwhile scheduled a timer from the newer row: that one wins.
    if (timers.has(runId)) return;
    if (retriesLeft <= 0) {
      deps.logger?.warn?.("Dynamic workflow quota auto-resume gave up after retries", {
        ...logContext(runId),
        event: "dynamic_workflow.quota_resume.gave_up",
        resumeAt,
      });
      return;
    }
    timers.set(
      runId,
      clock.schedule(() => fire(runId, resumeAt, retriesLeft - 1), WORKFLOW_QUOTA_RESUME_MARGIN_MS),
    );
    deps.logger?.info?.("Dynamic workflow quota auto-resume retry scheduled", {
      ...logContext(runId),
      event: "dynamic_workflow.quota_resume.retry_scheduled",
      resumeAt,
      retriesLeft,
    });
  };

  const fire = (runId: string, expectedAt: number, retriesLeft: number): void => {
    timers.delete(runId);
    if (disposed) return;
    const resumeAt = quotaResumeAt(readRow(runId));
    if (resumeAt === undefined) return; // The row is no longer a quota stop: manually resumed, replaced, or stopped elsewhere.
    if (resumeAt !== expectedAt || resumeAt > clock.now()) {
      // The row carries a different reset moment, or this is just a wake at the timer ceiling: reschedule from the row.
      arm(runId, resumeAt);
      return;
    }
    lastResumedAt.set(runId, resumeAt);
    resumeStarts.set(runId, {
      at: clock.now(),
      count: (resumeStarts.get(runId)?.count ?? 0) + 1,
    });
    deps.logger?.info?.("Dynamic workflow run auto-resuming after quota reset", {
      ...logContext(runId),
      event: "dynamic_workflow.quota_resume.started",
      resumeAt,
    });
    // Wrap in a Promise: even if the injected resume throws synchronously, it walks the failure branch below instead of escaping the timer callback.
    void Promise.resolve()
      .then(() => deps.resume(runId))
      .then(
        (result) => {
          if (result.ok) return;
          deps.logger?.warn?.("Dynamic workflow quota auto-resume was refused", {
            ...logContext(runId),
            event: "dynamic_workflow.quota_resume.refused",
            reason: result.reason,
          });
          if (TRANSIENT_RESUME_REFUSALS.has(result.reason)) {
            retryLater(runId, resumeAt, retriesLeft);
          }
        },
        (error: unknown) => {
          deps.logger?.warn?.("Dynamic workflow quota auto-resume failed", {
            ...logContext(runId),
            errorMessage: clippedErrorMessage(error),
            event: "dynamic_workflow.quota_resume.failed",
          });
          retryLater(runId, resumeAt, retriesLeft);
        },
      );
  };

  const consider = (runId: string, row: Parameters<typeof quotaResumeAt>[0]): void => {
    const resumeAt = quotaResumeAt(row);
    if (resumeAt !== undefined) arm(runId, resumeAt);
  };

  const unsubscribe = deps.subscribeRunSettled(({ runId }) => {
    if (disposed) return;
    consider(runId, readRow(runId));
  });

  // Cold-start scan: among this session recent runs, quota-stopped ones resume immediately when due (zero-delay timer), the not-yet-due get scheduled.
  if (deps.journal.listRunsByParentSession !== undefined) {
    try {
      for (const row of deps.journal.listRunsByParentSession(
        deps.parentSessionId,
        COLD_START_SCAN_LIMIT,
      )) {
        consider(row.runId, row);
      }
    } catch (error) {
      // A self-healing action must not drag construction down: an unanswerable query only means no makeup, and the run can still be resumed manually.
      deps.logger?.warn?.("Dynamic workflow quota auto-resume scan failed", {
        errorMessage: clippedErrorMessage(error),
        event: "dynamic_workflow.quota_resume.scan_failed",
        module: "bootstrap.app",
      });
    }
  }

  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      unsubscribe();
      for (const cancel of timers.values()) cancel();
      timers.clear();
    },
  };
}

function clippedErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.length > LOG_ERROR_MESSAGE_MAX_CHARS
    ? `${message.slice(0, LOG_ERROR_MESSAGE_MAX_CHARS)}…`
    : message;
}
