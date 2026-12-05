import {
  BackgroundSubagentStallClock,
  backgroundSubagentStallDescription,
  formatBackgroundSubagentStallNotification,
  type BackgroundSubagentStallReminder,
} from "../../subagent/background-stall.js";
import type { RuntimeTaskSnapshot } from "../../runtime-task/registry.js";
import type { AgentRuntimeInternal } from "../internal.js";

/**
 * The parent runtime's background-Agent stall clock (called once in the constructor). The clock derives running background Agents only from the registry,
 * realigning its timer after each registry change; reminders take the same background-notification queue as terminal-state notifications: open a turn when the parent session is idle,
 * insert mid-turn when busy.
 */
export function createSubagentStallReminder(
  runtime: AgentRuntimeInternal,
): BackgroundSubagentStallClock {
  const options = runtime.config.subagents;
  const clock = new BackgroundSubagentStallClock(
    {
      now: () => Date.now(),
      liveAgents: () => liveBackgroundAgents(runtime),
      remind: (reminder) => enqueueStallReminder(runtime, reminder),
      setTimer: (callback, delayMs) => {
        const handle = setTimeout(callback, delayMs);
        handle.unref?.();
        return () => clearTimeout(handle);
      },
    },
    {
      ...(options?.backgroundStallNotifyMs === undefined
        ? {}
        : { firstAfterMs: options.backgroundStallNotifyMs }),
      ...(options?.backgroundStallMaxIntervalMs === undefined
        ? {}
        : { maxIntervalMs: options.backgroundStallMaxIntervalMs }),
    },
  );
  runtime.runtimeTaskRegistry.subscribe?.(() => {
    if (runtime.shuttingDown) {
      clock.dispose();
      return;
    }
    clock.reconcile();
  });
  return clock;
}

function liveBackgroundAgents(runtime: AgentRuntimeInternal): RuntimeTaskSnapshot[] {
  return Object.values(runtime.runtimeTaskRegistry.all()).filter(
    (task) =>
      task.type === "local_agent" &&
      task.status === "running" &&
      task.isBackgrounded === true &&
      (task.parentSessionId === undefined || task.parentSessionId === runtime.sessionId) &&
      // For tasks on a branch that was rewound away, the notification is dropped by the entry's branch fence and no reminder fires.
      (task.branchGeneration ?? runtime.branchGeneration) === runtime.branchGeneration,
  );
}

function enqueueStallReminder(
  runtime: AgentRuntimeInternal,
  reminder: BackgroundSubagentStallReminder,
): void {
  runtime.logger?.info?.("Background subagent stall reminder sent", {
    agentId: reminder.agentId,
    event: "subagent.background.stall_reminder_sent",
    module: "core.runtime",
    noProgressForMs: reminder.noProgressForMs,
    nextReportInMs: reminder.nextReportInMs,
    ordinal: reminder.ordinal,
    runningTools: reminder.runningTools.map((tool) => tool.toolName),
  });
  runtime.enqueueBackgroundTaskNotification({
    originMeta: {
      backgroundSource: "subagent",
      // The title comes from the CLI, and the App shows it as-is as the background-result turn's title; it carries no subagentResult and does not change the Agent card state.
      title: `${backgroundSubagentStallDescription(reminder.description)} — no progress for ${Math.max(1, Math.round(reminder.noProgressForMs / 60_000))} min`,
      workId: reminder.agentId,
      subagentStall: {
        noProgressForMs: Math.floor(reminder.noProgressForMs),
        lastProgressAt: reminder.lastProgressAt,
        ...(reminder.executionId ? { executionId: reminder.executionId } : {}),
      },
    },
    // taskId lets the reminder inherit that Agent's branchGeneration (fencing for late notifications).
    taskId: reminder.agentId,
    text: formatBackgroundSubagentStallNotification(reminder),
    traceContext: runtime.rootTraceContext,
  });
}
