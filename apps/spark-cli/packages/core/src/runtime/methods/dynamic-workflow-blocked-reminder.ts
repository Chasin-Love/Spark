// ============================================================
// The 'run still owes a decision and the main agent is idle' reminder: runtime-side hosting and wiring
// ============================================================
// docs/dynamic-workflow/transcript-and-notifications.md 'Reminding an idle main agent'. The rules (idle clock,
// twice, who grants a new pair) live in the clock in runtime-task/workflow-blocked-reminder.ts; this file does only two things:
//
//   1. Wire the four things the clock needs onto the runtime: in-flight runs from the task registry, the open set from the port snapshot
//      (`pendingQuestions` and `waiting`'s `holes` - the same projection GetWorkflowRun reads), idle or not from the
//      command queue, and sending via the existing background-notification entry (same queue, ledger, branch fence and shutdown drop; no new delivery path).
//   2. Each wiring point is one line at the caller: command start and a run's open-set event each have a function here; queue-drain (the idle edge) and
//      user steer call the clock directly, in runtime-command-queue.ts and steering.ts respectively.
//
// Difference from `run-stalled`: a stall is the run's own fact, found by the driver's clock and journaled; the 'idle' here is the **parent session's**
// fact, which neither the run nor the journal knows, so it is not a run event and does not survive a process restart - with the process gone, an in-flight run
// settles as interrupted, and resume makes every open decision reappear with its own notification.

import type { RuntimeCommand } from "../command-queue.js";
import type { DynamicWorkflowRunProgressPayload } from "../deps.js";
import type { AgentRuntimeInternal } from "../internal.js";
import {
  WorkflowBlockedReminderClock,
  type WorkflowBlockedReminder,
  type WorkflowOpenDecisions,
} from "../../runtime-task/workflow-blocked-reminder.js";
import { formatWorkflowBlockedNotification } from "../../runtime-task/workflow-notification-copy.js";

/** A workflow run's type in the task registry.*/
const WORKFLOW_RUN_TASK_TYPE = "local_dynamic_workflow";
/** The registry's 'still in flight' status words.*/
const RUNNING_TASK_STATUS = "running";

/** The four events that change a run's open set (the engine's `RunEvent.type`).*/
const OPEN_SET_EVENT_TYPES: ReadonlySet<string> = new Set([
  "escalation-raised",
  "escalation-resolved",
  "hole-reached",
  "hole-filled",
]);

/** Build this runtime's reminder clock (called once in the constructor).*/
export function createWorkflowBlockedReminder(
  runtime: AgentRuntimeInternal,
): WorkflowBlockedReminderClock {
  return new WorkflowBlockedReminderClock({
    isIdle: () => !runtime.shuttingDown && !runtime.hasActiveOrQueuedTurnWork(),
    liveRunIds: () => liveWorkflowRunIds(runtime),
    onReadError: (runId, error) => {
      runtime.logger?.warn?.("Dynamic workflow blocked reminder: snapshot read failed", {
        errorMessage: error instanceof Error ? error.message : String(error),
        event: "dynamic_workflow.blocked.snapshot_failed",
        module: "core.runtime",
        runId,
      });
    },
    readOpen: (runId) => readOpenDecisions(runtime, runId),
    remind: (reminder) => {
      enqueueBlockedReminder(runtime, reminder);
    },
  });
}

/**
 * This session's in-flight workflow runs. The registry is per-runtime, so everything seen here was launched by this session; runs on rewound-away
 * branches do not count - their notifications are dropped by the entry's branch fence, and reminding about them would only burn a count for nothing.
 */
function liveWorkflowRunIds(runtime: AgentRuntimeInternal): string[] {
  const live: string[] = [];
  for (const task of Object.values(runtime.runtimeTaskRegistry.all())) {
    if (task.type !== WORKFLOW_RUN_TASK_TYPE || task.status !== RUNNING_TASK_STATUS) continue;
    if ((task.branchGeneration ?? runtime.branchGeneration) !== runtime.branchGeneration) continue;
    live.push(task.taskId);
  }
  return live;
}

async function readOpenDecisions(
  runtime: AgentRuntimeInternal,
  runId: string,
): Promise<WorkflowOpenDecisions | undefined> {
  const snapshot = await runtime.dynamicWorkflowRunPort?.getTask(runId);
  if (snapshot === undefined) return undefined;
  const questions = snapshot.pendingQuestions ?? [];
  const holes = (snapshot.holes ?? []).filter((hole) => hole.state === "waiting");
  if (questions.length + holes.length === 0) return undefined;
  return {
    questions,
    holes,
    ...(snapshot.scriptPath === undefined ? {} : { draftPath: snapshot.scriptPath }),
  };
}

function enqueueBlockedReminder(
  runtime: AgentRuntimeInternal,
  reminder: WorkflowBlockedReminder,
): void {
  const { runId, open, now } = reminder;
  // The display-name fallback chain shares its source with the other run notifications: registry entry's description -> runId.
  const runLabel = runtime.runtimeTaskRegistry.get(runId)?.description ?? runId;
  const sinceMs = Math.max(
    0,
    ...open.questions.map((question) => Math.floor(now - question.askedAt)),
    ...open.holes.map((hole) => (hole.since === undefined ? 0 : Math.floor(now - hole.since))),
  );
  // Kept even in production: each stalled run gets at most two per idle stretch, and 'reminded' must be visible in the logs when something goes wrong.
  runtime.logger?.info?.("Dynamic workflow blocked reminder sent", {
    event: "dynamic_workflow.blocked.reminder_sent",
    holes: open.holes.length,
    module: "core.runtime",
    ordinal: reminder.ordinal,
    questions: open.questions.length,
    runId,
    sinceMs,
  });
  runtime.enqueueBackgroundTaskNotification({
    originMeta: {
      backgroundSource: "workflow",
      title: runLabel,
      // workId = runId: the same display anchor as this run's other notifications.
      workId: runId,
      // The payload carries only counts and the longest wait: each decision's full text lives on its own notification row, not repeated here.
      // Its own key rather than a kind of `workflowNotification`: that union is a closed set on the wire, and one more member would make
      // clients that do not know it reject the whole frame (the reason is recorded on contracts' WorkflowBlockedMeta).
      workflowBlocked: {
        questions: open.questions.length,
        holes: open.holes.length,
        sinceMs,
      },
    },
    // taskId lets the notification inherit the run's branchGeneration (fencing for late notifications).
    taskId: runId,
    text: formatWorkflowBlockedNotification({
      runLabel,
      runId,
      ordinal: reminder.ordinal,
      total: reminder.total,
      now,
      questions: open.questions,
      holes: open.holes,
      ...(open.draftPath === undefined ? {} : { draftPath: open.draftPath }),
    }),
    traceContext: runtime.rootTraceContext,
  });
}

/**
 * The command queue starts running a command (or a batch of notifications): the clock stops. A prompt with a synthetic source (reminder injections, goal continuation, etc.) is not
 * the user speaking; only a source-less prompt is one the user typed himself, and it grants every run a new pair of reminders.
 */
export function noteWorkflowReminderCommandStarted(
  runtime: AgentRuntimeInternal,
  command: RuntimeCommand,
): void {
  const clock = runtime.workflowBlockedReminder;
  if (clock === undefined) return;
  clock.sessionBusy();
  if (command.mode === "prompt" && command.options?.inputSource === undefined) clock.userSpoke();
}

/** One run progress event: the four open-set-changing kinds grant that run a new pair of reminders; the rest are ignored.*/
export function noteWorkflowReminderRunEvent(
  runtime: AgentRuntimeInternal,
  payload: DynamicWorkflowRunProgressPayload,
): void {
  if (!OPEN_SET_EVENT_TYPES.has(payload.eventType)) return;
  runtime.workflowBlockedReminder?.openSetChanged(payload.runId);
}
