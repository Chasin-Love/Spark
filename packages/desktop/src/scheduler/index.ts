// The resident cron scheduler process: started by desktop main via electronUtilityProcess.fork.
// Responsibilities (the tasks-index ownership scheme):
//   - Poll tasks-index automations, claim due tasks transactionally (AutomationRepo.claimDue: BEGIN IMMEDIATE + running 0->1)
//   - Poll manual runs in automation_runs; manual triggers accumulate run_count but do not advance next_run_at / max_runs / lifecycle
//   - Maintain the dispatch state machine: misfire skip, single-flight claim, success settlement, failure backoff retry
//   - Send due tasks' dispatch requests back to main (main translates them into CronRun and forwards to the workspace host for createTask+sendPrompt)
//   - Settle automation + automation_runs after main reports back
//   - Off-peak tasks (off_peak_tasks): reclaim interrupted tasks at startup, claim queued tasks with schedulable=1 for dispatch;
//     fully independent of the automation table/messages/constants; warning: no misfire-skip semantics (postponed, never dropped)
// This process reads/writes only tasks-index and never touches UI / agent runtime; createTask executes in the host domain.
import {
  AutomationRepo,
  computeAutomationNextRunAt,
  isOneShotAutomation,
  OffPeakTaskRepo,
} from "@spark/services/node";
import {
  resolveWorkspaceKey,
  type SparkAutomation,
  type SparkAutomationTrigger,
  type SparkAutomationRun,
  type SparkOffPeakTask,
} from "@spark/shared";
import type { MainToSchedulerMessage, SchedulerToMainMessage } from "./schedulerProtocol.js";
import { settleManualClaimForDispatchResult } from "./manualClaimRelease.js";
import { settleOffPeakDispatchResult } from "./offPeakDispatchSettlement.js";
import {
  startSchedulerResourceTelemetry,
  type SchedulerResourceTelemetry,
} from "./schedulerResourceTelemetry.js";

/** Poll interval: cron's finest granularity is the minute, and 20s polling hits on time at low cost. */
const POLL_INTERVAL_MS = 20_000;
/**
 * Misfire grace: a next_run_at earlier than now by more than this counts as a "window missed during shutdown/sleep/exit" -> recorded skipped, no catch-up run.
 * The value must be clearly larger than one normal poll delay (avoiding normal on-time judged as misfire), yet cover short stalls.
 */
const MISFIRE_GRACE_MS = 5 * 60_000;

const { parentPort } = process;

type InFlight = {
  automationId: string;
  workspaceKey: string;
  trigger: SparkAutomationTrigger;
};

const repo = new AutomationRepo();
/** runId -> in-flight dispatch context; settled after main reports back. When lost to a scheduler restart, claimDue's zombie reclaim backs it up. */
const inFlight = new Map<string, InFlight>();

// ---- Off-peak tasks ----
const offPeakRepo = new OffPeakTaskRepo();
/** The in-process backoff table: offPeakTaskId -> next allowed dispatch time / failure count. Reset on scheduler restart, harmless. */
const offPeakRetryAt = new Map<string, number>();
const offPeakRetryAttempts = new Map<string, number>();
/** The in-flight dispatch set: only for releasing claims at exit; late results settle by offPeakTaskId alone, independent of it. */
const offPeakInFlight = new Set<string>();

let ticking = false;
let tickRequested = false;
let schedulerReady = false;
let disposed = false;
let pollTimer: ReturnType<typeof setInterval> | null = null;
/** Resource telemetry: this process's only self-sampling timer. */
let resourceTelemetry: SchedulerResourceTelemetry | null = null;

function log(level: "info" | "warn" | "error", message: string): void {
  const msg: SchedulerToMainMessage = { type: "scheduler-log", level, message };
  parentPort?.postMessage(msg);
  // Fallback: still leave a trace when parentPort is unavailable (a non-utilityProcess debug run).
  if (!parentPort) {
    // eslint-disable-next-line no-console -- scheduler debug fallback
    console[level === "error" ? "error" : "log"](`[scheduler] ${message}`);
  }
}

/** The dispatch timestamp: prefer next_run_at (unchanged during retries, keeping runId stable), falling back to retry_at / now. */
function resolveScheduledAt(automation: SparkAutomation, now: number): number {
  return automation.nextRunAt ?? automation.retryAt ?? now;
}

function buildRunId(automationId: string, scheduledAt: number): string {
  return `${automationId}:${scheduledAt}`;
}

async function tick(): Promise<void> {
  if (disposed || !schedulerReady || ticking) return;
  ticking = true;
  try {
    do {
      tickRequested = false;
      try {
        const now = Date.now();
        const claimed = await repo.claimDue(now);
        for (const automation of claimed) {
          await handleClaimed(automation, now);
        }
        const manualRuns = await repo.claimManualRuns(now);
        for (const manualRun of manualRuns) {
          await handleClaimedManual(manualRun.automation, manualRun.run);
        }
        const offPeakClaimed = await offPeakRepo.claimDue(now);
        for (const task of offPeakClaimed) {
          await handleOffPeakClaimed(task, now);
        }
        // keep-awake: report the executing count; main uses it plus settings to decide powerSaveBlocker.
        await reportOffPeakActiveCount();
      } catch (error) {
        log("error", `tick failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      // A manual-run wakeup may overlap the current tick; dropping it directly because ticking=true would make
      // the user still wait for the next 20-second poll. Record it as pending and run it right after this round completes.
    } while (tickRequested && !disposed);
  } finally {
    ticking = false;
  }
}

function requestTick(): void {
  if (disposed) return;
  if (!schedulerReady || ticking) {
    tickRequested = true;
    return;
  }
  void tick();
}

async function handleClaimed(automation: SparkAutomation, now: number): Promise<void> {
  const scheduledAt = resolveScheduledAt(automation, now);
  const runId = buildRunId(automation.automationId, scheduledAt);
  const workspaceKey = resolveWorkspaceKey({
    workspacePath: automation.workspacePath,
    workspaceIdentity: automation.workspaceIdentity,
  });
  const isRetry = automation.dispatchAttempts > 0;

  // misfire: first round (not a retry) with the scheduled trigger time far earlier than now -> judged a missed window, skipped without catch-up.
  const missed =
    !isRetry && automation.nextRunAt != null && automation.nextRunAt <= now - MISFIRE_GRACE_MS;
  if (missed) {
    // A pure one-shot task (like a minute scheduleRule built from delayMinutes) that misses its window:
    // generic recompute would give the next period of anchorAt + k*interval, letting a "run only once" reminder keep executing
    // in later periods. One-shot semantics is a fixed target moment; once missed it is terminal, and no new execution promise may be scheduled.
    const finalize = isOneShotAutomation(automation);
    const nextRunAt = finalize ? null : computeAutomationNextRunAt(automation, now);
    await repo.skipAndReschedule({
      automationId: automation.automationId,
      runId,
      workspaceKey,
      scheduledAt,
      reason: "computer_asleep_or_app_not_running",
      nextRunAt,
      finalize,
    });
    log(
      "info",
      `skip missed window automation=${automation.automationId} scheduledAt=${scheduledAt}${finalize ? " finalized=one-shot" : ""}`,
    );
    return;
  }

  // Normal dispatch: first write/update the run ledger (claimed), then send the request back to main.
  await repo.upsertRunClaimed({
    runId,
    automationId: automation.automationId,
    workspaceKey,
    scheduledAt,
    trigger: "schedule",
    // The original intent is passed in the dispatch request and the first valid choice is fixed by the target Host; it is not frozen early here.
  });
  inFlight.set(runId, {
    automationId: automation.automationId,
    workspaceKey,
    trigger: "schedule",
  });
  const run = await repo.getRun(runId);
  postDispatchRequest(automation, runId, run?.modelSelection);
}

function postDispatchRequest(
  automation: SparkAutomation,
  runId: string,
  fixedSelection?: SparkAutomationRun["modelSelection"],
): void {
  const request: SchedulerToMainMessage = {
    type: "cron-dispatch-request",
    automationId: automation.automationId,
    runId,
    prompt: automation.prompt,
    ...(automation.targetTaskId ? { targetTaskId: automation.targetTaskId } : {}),
    ...((fixedSelection ?? automation.modelSelection)
      ? { modelSelection: fixedSelection ?? automation.modelSelection }
      : {}),
    ...(automation.mode ? { mode: automation.mode } : {}),
    workspacePath: automation.workspacePath,
    projectId: automation.projectId,
    hostId: automation.hostId,
    additionalDirectories: automation.additionalDirectories,
    ...(automation.workspaceIdentity ? { workspaceIdentity: automation.workspaceIdentity } : {}),
  };
  parentPort?.postMessage(request);
}

async function handleClaimedManual(
  automation: SparkAutomation,
  run: SparkAutomationRun,
): Promise<void> {
  inFlight.set(run.runId, {
    automationId: automation.automationId,
    workspaceKey: resolveWorkspaceKey({
      workspacePath: automation.workspacePath,
      workspaceIdentity: automation.workspaceIdentity,
    }),
    trigger: "manual",
  });
  postDispatchRequest(automation, run.runId, run.modelSelection);
}

/** Executing-count reporting (keep-awake): message only on value change, reducing noise. */
let lastOffPeakActiveCount = -1;
async function reportOffPeakActiveCount(): Promise<void> {
  try {
    const count = await offPeakRepo.countActive();
    if (count === lastOffPeakActiveCount) return;
    lastOffPeakActiveCount = count;
    const msg: SchedulerToMainMessage = { type: "offpeak-active-count", count };
    parentPort?.postMessage(msg);
  } catch (error) {
    log(
      "warn",
      `off-peak active count report failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

// ---- Off-peak task dispatch ----

/**
 * Dispatch an off-peak task after claiming. A task in backoff releases its claim immediately and waits for the next round (in-process backoff table; two writes
 * of claim+release per round, negligible under WAL with few tasks - if backed-off tasks ever scale up, sink backoff into claimDue).
 */
async function handleOffPeakClaimed(task: SparkOffPeakTask, now: number): Promise<void> {
  const retryAt = offPeakRetryAt.get(task.offPeakTaskId) ?? 0;
  if (retryAt > now) {
    await offPeakRepo.releaseClaim(task.offPeakTaskId, { now });
    return;
  }
  if (!task.modelSelection) {
    // The repository claims only schedulable=1 tasks, and clearing the Selection synchronously writes schedulable=0,
    // so this is theoretically unreachable; the guard stays so a "pending repair" task is never dispatched as a model-less run.
    await offPeakRepo.releaseClaim(task.offPeakTaskId, { now });
    log(
      "warn",
      `off-peak task claimed without model selection, released task=${task.offPeakTaskId}`,
    );
    return;
  }
  offPeakInFlight.add(task.offPeakTaskId);
  const request: SchedulerToMainMessage = {
    type: "offpeak-dispatch-request",
    offPeakTaskId: task.offPeakTaskId,
    prompt: task.prompt,
    permissionMode: task.permissionMode,
    modelSelection: task.modelSelection,
    ...(task.conversationId ? { conversationId: task.conversationId } : {}),
    ...(task.sessionId ? { sessionId: task.sessionId } : {}),
    ...(task.serverTicketId ? { serverTicketId: task.serverTicketId } : {}),
    workspacePath: task.workspacePath,
    projectId: task.projectId,
    hostId: task.hostId,
    additionalDirectories: task.additionalDirectories,
    ...(task.workspaceIdentity ? { workspaceIdentity: task.workspaceIdentity } : {}),
  };
  parentPort?.postMessage(request);
  log("info", `off-peak dispatch requested task=${task.offPeakTaskId}`);
}

async function settleDispatchResult(
  msg: Extract<MainToSchedulerMessage, { type: "cron-dispatch-result" }>,
): Promise<void> {
  const context = inFlight.get(msg.runId);
  inFlight.delete(msg.runId);
  const now = Date.now();
  // Recover the automationId from the runId (fallback when context is lost, e.g. a late report after a scheduler restart).
  const automationId = context?.automationId ?? msg.runId.split(":")[0]!;
  const workspaceKey = context?.workspaceKey;
  const trigger: SparkAutomationTrigger =
    context?.trigger ?? (msg.runId.includes(":manual:") ? "manual" : "schedule");
  const settleManualClaim = async (ok: boolean): Promise<void> => {
    await settleManualClaimForDispatchResult({
      repo,
      automationId,
      runId: msg.runId,
      workspaceKey,
      ok,
      logError: (message) => log("error", message),
    });
  };

  if (msg.ok) {
    if (trigger === "manual") {
      await repo.markManualRunDispatched({
        runId: msg.runId,
        sessionId: msg.sessionId ?? null,
        dispatchedAt: now,
      });
      await settleManualClaim(true);
      return;
    }
    await repo.markRunDispatch({
      runId: msg.runId,
      dispatchStatus: "dispatched",
      sessionId: msg.sessionId ?? null,
    });
    const automation = await repo.get(automationId);
    const nextRunAt = automation ? computeAutomationNextRunAt(automation, now) : null;
    await repo.markDispatched(automationId, { dispatchedAt: now, nextRunAt });
    return;
  }

  await repo.markRunDispatch({
    runId: msg.runId,
    dispatchStatus: "failed_to_dispatch",
    error: msg.error ?? "dispatch failed",
  });
  if (trigger === "manual") {
    await settleManualClaim(false);
    return;
  }
  const kind = msg.failureKind ?? "transient";
  await repo.markDispatchFailed(automationId, {
    failedAt: now,
    error: msg.error ?? "dispatch failed",
    kind,
    // After transient failures hit the cap, a recurring task skips to the next normal next_run_at.
    nextRunAt: await repo
      .get(automationId)
      .then((automation) => (automation ? computeAutomationNextRunAt(automation, now) : null)),
  });
}

async function dispose(): Promise<void> {
  if (disposed) return;
  disposed = true;
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
  resourceTelemetry?.stop();
  resourceTelemetry = null;
  // Release this process's still-in-flight claims, avoiding the next start waiting for CLAIM_STALE to reclaim them.
  for (const [, context] of inFlight) {
    try {
      if (context.trigger === "manual") {
        await repo.releaseManualClaim(context.automationId, context.workspaceKey);
      } else {
        await repo.releaseClaim(context.automationId);
      }
    } catch {
      // Ignore: the exit path is best effort.
    }
  }
  inFlight.clear();
  for (const offPeakTaskId of offPeakInFlight) {
    try {
      await offPeakRepo.releaseClaim(offPeakTaskId);
    } catch {
      // Ignore: the exit path is best effort.
    }
  }
  offPeakInFlight.clear();
  try {
    repo.close();
  } catch {
    // Ignore.
  }
  try {
    offPeakRepo.close();
  } catch {
    // Ignore.
  }
  process.exit(0);
}

parentPort?.on("message", (event: Electron.MessageEvent) => {
  const msg = event.data as MainToSchedulerMessage;
  if (!msg || typeof msg !== "object") return;
  if (msg.type === "scheduler-dispose") {
    void dispose();
    return;
  }
  if (msg.type === "cron-dispatch-result") {
    void settleDispatchResult(msg)
      .then(() => {
        // A manual run may be temporarily unclaimable while the same automation already has a dispatch in flight.
        // Tick proactively after the previous round's settlement releases the single-flight lock, avoiding another 20-second poll wait.
        requestTick();
      })
      .catch((error) => {
        log(
          "error",
          `settle dispatch result failed runId=${msg.runId}: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    return;
  }
  if (msg.type === "offpeak-dispatch-result") {
    offPeakInFlight.delete(msg.offPeakTaskId);
    void settleOffPeakDispatchResult(
      {
        repo: offPeakRepo,
        retryAt: offPeakRetryAt,
        retryAttempts: offPeakRetryAttempts,
        now: Date.now,
        log,
      },
      msg,
    ).catch((error) => {
      log(
        "error",
        `settle off-peak dispatch result failed task=${msg.offPeakTaskId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
    return;
  }
  if (msg.type === "scheduler-wake") {
    log("info", `manual run wake requested automation=${msg.automationId}`);
    requestTick();
  }
});

async function main(): Promise<void> {
  await repo.ensureReady();
  // Off-peak task interruption recovery: the scheduler is an app singleton started before any dispatch - a
  // running row in the DB at this moment must be leftover from the previous app instance, safe to set back to queued (session kept for resume).
  try {
    const recovered = await offPeakRepo.recoverInterrupted(Date.now());
    if (recovered > 0) {
      log("info", `off-peak recovered ${recovered} interrupted task(s) back to queued`);
    }
  } catch (error) {
    log(
      "error",
      `off-peak recoverInterrupted failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  schedulerReady = true;
  log("info", "cron scheduler started");
  requestTick();
  pollTimer = setInterval(requestTick, POLL_INTERVAL_MS);
  // Resource telemetry: self-sample CPU / memory every 60 seconds and send to main (only this process can read its heap).
  resourceTelemetry = startSchedulerResourceTelemetry({
    postMessage: (message) => parentPort?.postMessage(message),
  });
}

void main().catch((error) => {
  log(
    "error",
    `scheduler bootstrap failed: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exit(1);
});
