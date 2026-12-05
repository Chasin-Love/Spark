/**
 * Detection and report of a background subagent with no progress for a long time (apps/spark-cli/docs/design/v2/tool/07-subagent.md
 * "Background Agent no-progress reminder").
 *
 * The runtime only "detects and reports"; whether to stop or keep waiting is decided by the main agent: there is no one-size-fits-all timeout.
 * - Progress = a new model request or reply, a tool call starting or ending. The per-second ToolCallProgress heartbeat of Bash does not count:
 *   a stuck command keeps sending heartbeats too; streaming tokens alone do not count either (the model stream has its own idle timeout).
 * - Activity is recorded only on the task snapshot of RuntimeTaskRegistry (the only owner), and TaskOutput reads the same one.
 * - The clock holds only each Agent's reminder count, and everything else is derived from the snapshot; the first reminder comes after firstAfterMs without progress,
 *   and after that each interval doubles (capped at maxIntervalMs). If the model does not stop it, that is "keep waiting"; after new progress the count resets to zero.
 */
import { SessionEventType, type SessionEvent } from "@spark/contracts";
import { escapeXml, truncateTaskNotification } from "../runtime-task/notification.js";
import type {
  RuntimeTaskRegistry,
  RuntimeTaskSnapshot,
  SubagentActivitySnapshot,
  SubagentRunningToolActivity,
} from "../runtime-task/registry.js";

export type { SubagentActivitySnapshot, SubagentRunningToolActivity };

export const DEFAULT_BACKGROUND_SUBAGENT_STALL_FIRST_MS = 15 * 60_000;
export const DEFAULT_BACKGROUND_SUBAGENT_STALL_MAX_INTERVAL_MS = 4 * 60 * 60_000;
const TOOL_SUMMARY_MAX_CHARS = 200;
/** Task description in the reminder (shared by XML, body and round title): the description of the Agent input has no hard upper limit. */
const DESCRIPTION_MAX_CHARS = 200;
/** Number of in-flight tools listed in the reminder; the rest give only a count, so the reminder does not grow without bound when many tools run in parallel. */
const RUNNING_TOOLS_MAX = 5;
/**
 * Maximum delay of setTimeout (2^31-1 ms, about 24.8 days). Beyond it Node changes it to 1 ms and warns: the threshold being configured very large
 * (for example trying to "turn off" reminders with a large value), the clock becomes a busy loop waking every millisecond (!3563 review round 2 SG-01).
 * Wait in segments for farther deadlines: fire() first checks whether it is really due, and if not, schedules the next segment.
 */
export const MAX_TIMER_DELAY_MS = 2_147_483_647;

/**
 * Fold one child event into the Agent's activity snapshot; events that are not progress are not written to the registry.
 * `executionId` is the execution that emitted the event: after the same agentId is resumed as a new execution by SendMessage, late events of the old execution
 * must not rewrite the new execution's snapshot (!3563 review round 4 CR-01).
 */
export function noteSubagentActivity(
  registry: RuntimeTaskRegistry,
  agentId: string,
  event: SessionEvent,
  now: number = Date.now(),
  executionId?: string,
): void {
  const change = activityChange(event);
  if (!change) return;
  const belongs = (task: RuntimeTaskSnapshot) =>
    task.type === "local_agent" &&
    task.status === "running" &&
    (executionId === undefined ||
      task.executionId === undefined ||
      task.executionId === executionId);
  const current = registry.get(agentId);
  // Late events after the final state no longer rewrite the snapshot (update would trigger final-state waiters and subscribers again).
  if (!current || !belongs(current)) return;
  registry.update(agentId, (task) => {
    if (!belongs(task)) return task;
    const previous = task.activity ?? {
      lastProgressAt: now,
      runningTools: [],
      waitingForPermission: false,
      pendingPermissionToolCallIds: [],
    };
    return { ...task, activity: change(previous, now) };
  });
}

type ActivityChange = (previous: SubagentActivitySnapshot, now: number) => SubagentActivitySnapshot;

function activityChange(event: SessionEvent): ActivityChange | undefined {
  const payload = (event.payload ?? {}) as Record<string, unknown>;
  const toolCallId = typeof payload.toolCallId === "string" ? payload.toolCallId : undefined;
  const requestId = typeof payload.requestId === "string" ? payload.requestId : undefined;
  switch (event.type) {
    case SessionEventType.ModelRequest:
    case SessionEventType.ModelComplete:
      return (previous, now) => ({ ...previous, lastProgressAt: now });
    case SessionEventType.ToolCallScheduled:
    case SessionEventType.ToolCallStarted: {
      if (!toolCallId) return undefined;
      const toolName = typeof payload.toolName === "string" ? payload.toolName : undefined;
      const summary =
        event.type === SessionEventType.ToolCallScheduled
          ? toolInputSummary(payload.input)
          : undefined;
      return (previous, now) => {
        const existing = previous.runningTools.find((tool) => tool.toolCallId === toolCallId);
        const started = event.type === SessionEventType.ToolCallStarted;
        const tool: SubagentRunningToolActivity = {
          toolCallId,
          toolName: toolName ?? existing?.toolName ?? "tool",
          // Queue time does not count as execution time: when Started arrives, reset to the moment execution really begins.
          startedAt: started ? now : (existing?.startedAt ?? now),
          ...((summary ?? existing?.summary) ? { summary: summary ?? existing?.summary } : {}),
        };
        return {
          ...previous,
          lastProgressAt: started ? now : previous.lastProgressAt,
          runningTools: [
            ...previous.runningTools.filter((item) => item.toolCallId !== toolCallId),
            tool,
          ],
        };
      };
    }
    case SessionEventType.ToolCallResult:
    case SessionEventType.ToolCallError:
      if (!toolCallId) return undefined;
      return (previous, now) => ({
        ...withEnded(withPendingPermission(previous, toolCallId, false), { toolCallId }),
        lastProgressAt: now,
        runningTools: previous.runningTools.filter((tool) => tool.toolCallId !== toolCallId),
      });
    case SessionEventType.PermissionRequested:
      if (!toolCallId) return (previous) => ({ ...previous, waitingForPermission: true });
      return (previous) =>
        // The publish of an approval request may arrive later than the end event after timeout or cancel: an approval or tool call that already ended is no longer left pending.
        permissionAlreadyEnded(previous, toolCallId, requestId)
          ? previous
          : withPendingPermission(previous, toolCallId, true);
    case SessionEventType.PermissionResolved:
    case SessionEventType.PermissionDenied:
      // The timer restarts from the moment an approval ends, and time waiting for a human does not count as no progress. Counted per tool call: while another parallel approval
      // is still pending it is still waiting for a human (!3563 review SG-02).
      if (!toolCallId) {
        return (previous, now) => ({
          ...previous,
          lastProgressAt: now,
          waitingForPermission: false,
        });
      }
      return (previous, now) => ({
        ...withEnded(withPendingPermission(previous, toolCallId, false), {
          // After a rejection the tool call does not run; without a requestId the end is recorded per tool call.
          ...(requestId ? { requestId } : { toolCallId }),
          ...(event.type === SessionEventType.PermissionDenied ? { toolCallId } : {}),
        }),
        lastProgressAt: now,
      });
    default:
      return undefined;
  }
}

const ENDED_IDS_KEPT = 64;

function permissionAlreadyEnded(
  previous: SubagentActivitySnapshot,
  toolCallId: string,
  requestId: string | undefined,
): boolean {
  return (
    (previous.endedToolCallIds ?? []).includes(toolCallId) ||
    (requestId !== undefined && (previous.endedPermissionRequestIds ?? []).includes(requestId))
  );
}

function withEnded(
  previous: SubagentActivitySnapshot,
  ended: { requestId?: string; toolCallId?: string },
): SubagentActivitySnapshot {
  const remember = (list: string[] | undefined, id: string | undefined) =>
    id === undefined
      ? list
      : [...(list ?? []).filter((item) => item !== id), id].slice(-ENDED_IDS_KEPT);
  const endedPermissionRequestIds = remember(previous.endedPermissionRequestIds, ended.requestId);
  const endedToolCallIds = remember(previous.endedToolCallIds, ended.toolCallId);
  return {
    ...previous,
    ...(endedPermissionRequestIds ? { endedPermissionRequestIds } : {}),
    ...(endedToolCallIds ? { endedToolCallIds } : {}),
  };
}

function withPendingPermission(
  previous: SubagentActivitySnapshot,
  toolCallId: string,
  pending: boolean,
): SubagentActivitySnapshot {
  const others = (previous.pendingPermissionToolCallIds ?? []).filter((id) => id !== toolCallId);
  const pendingPermissionToolCallIds = pending ? [...others, toolCallId] : others;
  return {
    ...previous,
    pendingPermissionToolCallIds,
    waitingForPermission: pendingPermissionToolCallIds.length > 0,
  };
}

function toolInputSummary(input: unknown): string | undefined {
  if (input === null || typeof input !== "object") return undefined;
  const record = input as Record<string, unknown>;
  const value = ["command", "description", "file_path", "path", "pattern", "url", "prompt"]
    .map((key) => record[key])
    .find(
      (candidate): candidate is string => typeof candidate === "string" && candidate.trim() !== "",
    );
  if (!value) return undefined;
  return singleLine(value, TOOL_SUMMARY_MAX_CHARS);
}

function singleLine(value: string, maxChars: number): string {
  const line = value.replace(/\s+/g, " ").trim();
  return line.length > maxChars ? `${line.slice(0, maxChars - 1)}…` : line;
}

/** Task description used in reminders and round titles: single line, with an upper limit. */
export function backgroundSubagentStallDescription(description: string): string {
  return singleLine(description, DESCRIPTION_MAX_CHARS) || "Subagent";
}

export interface BackgroundSubagentStallReminder {
  agentId: string;
  /** The execution when the reminder was generated (a SendMessage resume switches to a new one); used at dequeue time to judge whether the reminder is stale. */
  executionId?: string;
  description: string;
  parentToolCallId?: string;
  runningForMs: number;
  noProgressForMs: number;
  lastProgressAt: number;
  runningTools: Array<SubagentRunningToolActivity & { runningForMs: number }>;
  nextReportInMs: number;
  ordinal: number;
}

export interface BackgroundSubagentStallClockHost {
  now(): number;
  /** Running background Agents (with rewind branches already filtered out). */
  liveAgents(): readonly RuntimeTaskSnapshot[];
  remind(reminder: BackgroundSubagentStallReminder): void;
  setTimer(callback: () => void, delayMs: number): () => void;
}

export interface BackgroundSubagentStallClockOptions {
  firstAfterMs?: number;
  maxIntervalMs?: number;
}

interface StallState {
  reminders: number;
  lastReminderAt?: number;
  /** The progress time seen at the last reminder; reset to zero once progress advances. */
  progressAt: number;
}

export class BackgroundSubagentStallClock {
  private readonly firstAfterMs: number;
  private readonly maxIntervalMs: number;
  private readonly states = new Map<string, StallState>();
  private cancelTimer: (() => void) | undefined;

  constructor(
    private readonly host: BackgroundSubagentStallClockHost,
    options: BackgroundSubagentStallClockOptions = {},
  ) {
    this.firstAfterMs = positiveOr(
      options.firstAfterMs,
      DEFAULT_BACKGROUND_SUBAGENT_STALL_FIRST_MS,
    );
    this.maxIntervalMs = Math.max(
      this.firstAfterMs,
      positiveOr(options.maxIntervalMs, DEFAULT_BACKGROUND_SUBAGENT_STALL_MAX_INTERVAL_MS),
    );
  }

  /** Called after the registry changes: sync running Agents and align the timer to the nearest due time. */
  reconcile(): void {
    const live = new Map(this.host.liveAgents().map((task) => [task.taskId, task]));
    for (const agentId of this.states.keys()) {
      if (!live.has(agentId)) this.states.delete(agentId);
    }
    for (const task of live.values()) {
      const progressAt = progressTime(task);
      const state = this.states.get(task.taskId);
      if (!state || progressAt > state.progressAt) {
        this.states.set(task.taskId, { reminders: 0, progressAt });
      }
    }
    this.schedule(live);
  }

  dispose(): void {
    this.cancelTimer?.();
    this.cancelTimer = undefined;
    this.states.clear();
  }

  private intervalAfter(reminders: number): number {
    return Math.min(this.firstAfterMs * 2 ** reminders, this.maxIntervalMs);
  }

  private dueAt(state: StallState): number {
    return state.lastReminderAt === undefined
      ? state.progressAt + this.firstAfterMs
      : state.lastReminderAt + this.intervalAfter(state.reminders);
  }

  private schedule(live: ReadonlyMap<string, RuntimeTaskSnapshot>): void {
    this.cancelTimer?.();
    this.cancelTimer = undefined;
    let next: number | undefined;
    for (const [agentId, state] of this.states) {
      if (live.get(agentId)?.activity?.waitingForPermission) continue;
      const due = this.dueAt(state);
      next = next === undefined ? due : Math.min(next, due);
    }
    if (next === undefined) return;
    const delayMs = Math.min(MAX_TIMER_DELAY_MS, Math.max(0, next - this.host.now()));
    this.cancelTimer = this.host.setTimer(() => this.fire(), delayMs);
  }

  private fire(): void {
    this.cancelTimer = undefined;
    const now = this.host.now();
    const live = new Map(this.host.liveAgents().map((task) => [task.taskId, task]));
    for (const [agentId, state] of this.states) {
      const task = live.get(agentId);
      if (!task || task.activity?.waitingForPermission || this.dueAt(state) > now) continue;
      state.reminders += 1;
      state.lastReminderAt = now;
      const lastProgressAt = progressTime(task);
      this.host.remind({
        agentId,
        ...(task.executionId ? { executionId: task.executionId } : {}),
        description: task.description,
        ...(task.parentToolCallId ? { parentToolCallId: String(task.parentToolCallId) } : {}),
        runningForMs: Math.max(0, now - task.startedAt.getTime()),
        noProgressForMs: Math.max(0, now - lastProgressAt),
        lastProgressAt,
        runningTools: (task.activity?.runningTools ?? []).map((tool) => ({
          ...tool,
          runningForMs: Math.max(0, now - tool.startedAt),
        })),
        nextReportInMs: this.intervalAfter(state.reminders),
        ordinal: state.reminders,
      });
    }
    this.schedule(live);
  }
}

function progressTime(task: RuntimeTaskSnapshot): number {
  return task.activity?.lastProgressAt ?? task.startedAt.getTime();
}

/**
 * Whether a queued reminder still holds when dequeued (!3563 review round 3 SG-01). When the parent session is busy the reminder waits until the turn ends;
 * during that time the Agent may have finished, made new progress, entered approval, or been resumed as a new execution by SendMessage, and "no progress"
 * is no longer true, so delivery would mislead the main agent (even into a TaskStop on an Agent waiting for a human). Drop it on any mismatch.
 */
export function isBackgroundSubagentStallReminderCurrent(
  task: RuntimeTaskSnapshot | undefined,
  stall: { lastProgressAt?: number; executionId?: string },
): boolean {
  if (!task || task.type !== "local_agent" || task.status !== "running") return false;
  if (task.activity?.waitingForPermission) return false;
  if (stall.executionId !== undefined && task.executionId !== stall.executionId) return false;
  if (stall.lastProgressAt !== undefined && progressTime(task) !== stall.lastProgressAt)
    return false;
  return true;
}

function positiveOr(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
}

const SYSTEM_NOTIFICATION_BANNER = [
  "[SYSTEM NOTIFICATION - NOT USER INPUT]",
  "This is an automated status report about a background agent, NOT a message from the user.",
  "Do NOT interpret this as user acknowledgement, confirmation, or response to any pending question.",
  "",
] as const;

/**
 * Report body for the model. Deliberately not `<task-notification>`: the App reads that tag with a tool-use-id as an Agent final state,
 * and an unknown status would land as "completed". The wording must let the model judge, and not push it to stop a reasonable long task hastily.
 */
export function formatBackgroundSubagentStallNotification(
  reminder: BackgroundSubagentStallReminder,
): string {
  // description, tool names and summaries come from Agent inputs and tool inputs generated by the child model: escape them in both the XML block and the body,
  // limit the description length, and truncate the whole by the standard notification limit (!3563 review round 3 SG-02).
  const description = escapeXml(backgroundSubagentStallDescription(reminder.description));
  const agentId = escapeXml(reminder.agentId);
  const tools = [...reminder.runningTools].sort((a, b) => b.runningForMs - a.runningForMs);
  const listed = tools.slice(0, RUNNING_TOOLS_MAX);
  const lines: string[] = [
    ...SYSTEM_NOTIFICATION_BANNER,
    "<background-agent-stall>",
    `  <task-id>${agentId}</task-id>`,
    `  <description>${description}</description>`,
    `  <running-for-ms>${Math.floor(reminder.runningForMs)}</running-for-ms>`,
    `  <no-progress-for-ms>${Math.floor(reminder.noProgressForMs)}</no-progress-for-ms>`,
    `  <last-progress-at>${new Date(reminder.lastProgressAt).toISOString()}</last-progress-at>`,
  ];
  for (const tool of listed) {
    lines.push(
      `  <running-tool name="${escapeXml(tool.toolName)}" running-for-ms="${Math.floor(tool.runningForMs)}">${escapeXml(tool.summary ?? "")}</running-tool>`,
    );
  }
  if (tools.length > listed.length) {
    lines.push(`  <more-running-tools>${tools.length - listed.length}</more-running-tools>`);
  }
  lines.push(
    `  <next-report-in-ms>${Math.floor(reminder.nextReportInMs)}</next-report-in-ms>`,
    "</background-agent-stall>",
    "",
    `Background agent "${description}" (${agentId}) has been running for ${minutes(reminder.runningForMs)} and has made no progress for ${minutes(reminder.noProgressForMs)}: no new model request and no tool call has finished.`,
  );
  const [longest] = tools;
  if (longest) {
    lines.push(
      `It is inside ${escapeXml(longest.toolName)}, which has been running for ${minutes(longest.runningForMs)}${longest.summary ? `: ${escapeXml(longest.summary)}` : ""}.`,
    );
  }
  lines.push(
    "This is a status report, not a failure. Test suites, builds, simulations and polling loops with sleep often run this long or longer.",
    `If that fits what the agent is doing, do nothing and end your turn; if it is still quiet, the next report comes in about ${minutes(reminder.nextReportInMs)}.`,
    "Stop it with TaskStop only if you have a concrete reason to think it is stuck (for example, it waits for input that will never arrive). TaskOutput with block=false shows its current activity. Tell the user if they are waiting on it.",
  );
  return truncateTaskNotification(lines.join("\n"));
}

function minutes(ms: number): string {
  const value = Math.max(1, Math.round(ms / 60_000));
  if (value < 120) return `${value} minute${value === 1 ? "" : "s"}`;
  const hours = Math.round((value / 60) * 10) / 10;
  return `${hours} hours`;
}
