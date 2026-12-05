import {
  createMessageId,
  createSessionId,
  STREAM_RECOVERY_DISCARDED_ERROR_NAME,
  traceContextToLogContext,
} from "../deps.js";
import type { MessageId, MessageWithParts, SessionId, TraceContext } from "../deps.js";
import type { BackgroundResultOriginMeta, ToolStateCompleted } from "@spark/contracts";
import { previousRuntimeExitHeadline, previousRuntimeExitReason } from "../../context/branding.js";
import { createRuntimeCommandId, type TaskNotificationRuntimeCommand } from "../command-queue.js";
import { runtimeInputMetadata } from "../../agent/runtime-input-presentation.js";
import type { AgentRuntimeInternal } from "../internal.js";
import type { SealBackgroundTaskNotificationsInput } from "../types.js";
import { shouldSuppressSealedSubagentBashNotification } from "../../runtime-task/notification-policy.js";
import { joinTaskNotificationBatch } from "../../runtime-task/notification.js";
import { formatLocalAgentTaskNotification } from "../../subagent/completion-notification.js";
import {
  hasStructuredSubagentFacts,
  readLegacySubagentRunMetadata,
  readSubagentRunMetadata,
  type SubagentRunMetadata,
} from "../../subagent/runner.js";
import { isSubagentDispatchToolName } from "../../tool/compat.js";
import { isBackgroundSubagentStallReminderCurrent } from "../../subagent/background-stall.js";

export function enqueueBackgroundTaskNotification(
  this: AgentRuntimeInternal,
  notification: {
    originMeta?: BackgroundResultOriginMeta;
    taskId?: string;
    text: string;
    toolName?: string;
    traceContext: TraceContext;
  },
): void {
  if (this.shuttingDown) {
    // Defends the direct-call path: during session teardown only task-state settlement is allowed; no new model turns may start.
    this.logger?.info?.("Dropped background task notification during runtime shutdown", {
      ...traceContextToLogContext(notification.traceContext),
      event: "runtime.background_task_notification.shutdown_dropped",
      module: "core.runtime",
      taskId: notification.taskId,
      toolName: notification.toolName,
    });
    return;
  }
  const task = notification.taskId ? this.runtimeTaskRegistry.get(notification.taskId) : undefined;
  const branchGeneration = task?.branchGeneration ?? this.branchGeneration;
  if (branchGeneration !== this.branchGeneration) {
    this.logger?.debug("Dropped stale-branch background task notification", {
      ...traceContextToLogContext(notification.traceContext),
      branchGeneration,
      currentBranchGeneration: this.branchGeneration,
      event: "runtime.background_task_notification.stale_branch_dropped",
      module: "core.runtime",
      taskId: notification.taskId,
    });
    return;
  }
  const commandId = createRuntimeCommandId();
  this.enqueueRuntimeCommand({
    branchGeneration,
    createdAt: new Date(),
    id: commandId,
    mode: "task-notification",
    priority: "next",
    source: "background_task",
    originMeta: notification.originMeta,
    taskId: notification.taskId,
    text: notification.text,
    toolName: notification.toolName,
    traceContext: notification.traceContext,
  });
  // The wake is recorded in the ledger (admitted). The runtime command queue is pure memory; the ledger is the only
  // durable trace - after a crash restart the background child is already dead and the notification unrecoverable, so resume settles leftover
  // admitted entries as discarded(session_resumed) (leaves a trace, never silent, same semantics).
  const admission = this.sessionStore?.saveSessionInput?.({
    id: String(commandId),
    sessionID: this.sessionId,
    kind: "backgroundNotification",
    delivery: "queue",
    payload: {
      text: notification.text,
      ...(notification.taskId ? { taskId: notification.taskId } : {}),
      ...(notification.originMeta ? { originMeta: notification.originMeta } : {}),
    },
  });
  if (admission) {
    rememberBackgroundNotificationAdmission(this, String(commandId), admission);
    void this.trackResidencyBlockingWork(admission).catch((error) => {
      this.logger?.warn("Failed to admit background notification to ledger", {
        ...traceContextToLogContext(notification.traceContext),
        errorMessage: error instanceof Error ? error.message : String(error),
        event: "session_input.admit_failed",
        module: "core.runtime",
        status: "failed",
      });
    });
  }
}

export function sealBackgroundTaskNotifications(
  this: AgentRuntimeInternal,
  input: SealBackgroundTaskNotificationsInput,
): void {
  if (this.config.taskType !== "subagent_child") return;
  this.backgroundTaskNotificationsSealed = true;
  this.backgroundTaskNotificationSealReason = input.reason;
  this.logger?.info?.("Subagent runtime background task notifications sealed", {
    ...traceContextToLogContext(input.traceContext ?? this.rootTraceContext),
    event: "runtime.background_task_notifications.sealed",
    module: "core.runtime",
    reason: input.reason,
  });
}

export async function persistBackgroundTaskNotificationCommand(
  this: AgentRuntimeInternal,
  command: TaskNotificationRuntimeCommand,
): Promise<MessageId> {
  const persisted = await persistBackgroundTaskNotificationBatch.call(this, [command], true);
  return persisted.messageId;
}

export interface PersistedBackgroundTaskNotificationBatch {
  /** Present only when the whole batch shares one source; a mixed or missing source cannot be inferred from the representative task.*/
  backgroundSource?: BackgroundResultOriginMeta["backgroundSource"];
  messageId: MessageId;
  originMeta?: BackgroundResultOriginMeta;
  text: string;
}

const MAX_BACKGROUND_RESULT_TITLES = 3;

function resolveBackgroundTaskNotificationSource(
  commands: readonly [TaskNotificationRuntimeCommand, ...TaskNotificationRuntimeCommand[]],
): BackgroundResultOriginMeta["backgroundSource"] | undefined {
  // A no-progress reminder is not a background result: it must not record this turn as 'woken by subagent completion'
  // (message_source=background_subagent). A reminder-only batch carries no source (review !3563 SG-01).
  const results = commands.filter((command) => command.originMeta?.subagentStall === undefined);
  const source = results[0]?.originMeta?.backgroundSource;
  if (!source || results.some((command) => command.originMeta?.backgroundSource !== source)) {
    // The display metadata keeps only the representative task; the first item's source must not be taken as the whole batch's causal source;
    // a mixed or missing source is left blank, so notification arrival order cannot change message_source.
    return undefined;
  }
  return source;
}

export function resolveBackgroundTaskNotificationOriginMeta(
  commands: readonly [TaskNotificationRuntimeCommand, ...TaskNotificationRuntimeCommand[]],
): BackgroundResultOriginMeta | undefined {
  // Single item: originMeta passes through wholesale, and the workflowNotification payload rides free (the manifest render's only data source).
  if (commands.length === 1) return commands[0].originMeta;

  const originMetas: BackgroundResultOriginMeta[] = [];
  for (const command of commands) {
    const originMeta = command.originMeta;
    if (!originMeta?.workId.trim() || !originMeta.title.trim()) return undefined;
    originMetas.push(originMeta);
  }

  const representative = originMetas[0];
  if (!representative) return undefined;
  const visibleTitles = originMetas
    .slice(0, MAX_BACKGROUND_RESULT_TITLES)
    .map((originMeta) => originMeta.title.trim());
  const remainingCount = originMetas.length - visibleTitles.length;
  const title = [...visibleTitles, ...(remainingCount > 0 ? [`+${remainingCount}`] : [])].join(
    " · ",
  );

  // After several notifications share one turn, dropping originMeta directly would degrade background results to
  // ordinary assistant rendering. Here the first task's display anchor is reused and only the title is synthesized; no batch schema is introduced.
  //
  // The workflowNotification payload is **deliberately not synthesized**: a manifest corresponds one-turn-to-one-card, and under batching that relation fails - falsely reporting the first item's
  // payload is worse than degrading the whole turn to a bare title line. Only the three base fields {backgroundSource, title, workId} are kept,
  // and the whole turn falls back to the current title line.
  return {
    backgroundSource: representative.backgroundSource,
    title,
    workId: representative.workId,
  };
}

const TASK_NOTIFICATION_OPEN = "<task-notification>";

/**
 * Standard `<task-notification>` items come first; other bodies such as no-progress reminders and in-run workflow notifications come after (each keeping
 * its original order). Fix reason: the App and the V4 product projection parse terminal states one by one only when the whole input segment starts with `<task-notification>`;
 * if the merged batch's first item is a reminder, the other agents' terminal states in the same batch never reach their tool rows.
 * The display originMeta (title order, the representative task's workId) is taken in the same order, so the title never starts with 'no progress'
 * while the body leads with a terminal state.
 */
function orderTaskNotificationsForParsing(
  commands: readonly [TaskNotificationRuntimeCommand, ...TaskNotificationRuntimeCommand[]],
): [TaskNotificationRuntimeCommand, ...TaskNotificationRuntimeCommand[]] {
  const isNotification = (command: TaskNotificationRuntimeCommand) =>
    command.text.trimStart().startsWith(TASK_NOTIFICATION_OPEN);
  return [
    ...commands.filter(isNotification),
    ...commands.filter((command) => !isNotification(command)),
  ] as [TaskNotificationRuntimeCommand, ...TaskNotificationRuntimeCommand[]];
}

export async function persistBackgroundTaskNotificationBatch(
  this: AgentRuntimeInternal,
  commands: readonly [TaskNotificationRuntimeCommand, ...TaskNotificationRuntimeCommand[]],
  midTurn = false,
): Promise<PersistedBackgroundTaskNotificationBatch> {
  const firstCommand = commands[0];
  const backgroundSource = resolveBackgroundTaskNotificationSource(commands);
  const ordered = orderTaskNotificationsForParsing(commands);
  const originMeta = resolveBackgroundTaskNotificationOriginMeta(ordered);
  const texts = ordered.map((command) => command.text);
  // The turn's input text is still joined with "\n\n", and the App parses the task cards one by one from it.
  const text = joinTaskNotificationBatch(texts);
  // Fix reason: the batch used to be stored as one joined string, and at projection time each item's boundary was guessed from the <task-notification> prefix;
  // in-run workflow notifications do not start with it and were merged into the previous notification's wrapper. Each notification of an idle batch is now one text block
  // of the same message; both what the model sees and what cold recovery reads back are wrapped by block, with no guessed boundaries. Mid-turn notifications enqueue one by one, never batched.
  const blocks = !midTurn && texts.length > 1 ? texts : undefined;
  await this.ensureContextInitialized(firstCommand.traceContext);
  const messageID = createMessageId();
  const inputPresentation = midTurn ? "task_notification_steer" : "task_notification";
  this.messageHistory.addUser(
    blocks ? blocks.map((block) => ({ type: "text" as const, text: block })) : text,
    runtimeInputMetadata(inputPresentation),
  );
  await this.persistSyntheticUserNoticeForSession({
    messageID,
    metadata: {
      inputPresentation,
      ...(originMeta ? { originMeta } : {}),
      visibility: "model-only",
    },
    sessionId: this.sessionId,
    source: "background_task",
    text: blocks ?? text,
    traceContext: firstCommand.traceContext,
    visibility: "model-only",
  });
  // The outer drain used to persist item by item and start a model turn per item, linearly inflating the
  // request count with the pending count. The whole batch writes one synthetic message while still settling ledger identity per item.
  for (const command of commands) {
    await this.sessionStore
      ?.markSessionInputPromoted?.({
        id: String(command.id),
        sessionID: this.sessionId,
        promotedMessageID: messageID,
      })
      .catch((error) => {
        this.logger?.warn("Failed to mark background notification promoted", {
          ...traceContextToLogContext(command.traceContext),
          commandId: command.id,
          errorMessage: error instanceof Error ? error.message : String(error),
          event: "session_input.promote_mark_failed",
          module: "core.runtime",
          status: "failed",
        });
      });
  }
  return {
    ...(backgroundSource ? { backgroundSource } : {}),
    messageId: messageID,
    ...(originMeta ? { originMeta } : {}),
    text,
  };
}

/**
 * Recording (saveSessionInput) is async, and when a dequeue discards it the write may not be finished: wait for it first, then settle, otherwise the settle misses and
 * the admitted entry written later stays in the ledger forever. Recorded per runtime, deleted once recording completes; does not grow with the session.
 */
const backgroundNotificationAdmissions = new WeakMap<object, Map<string, Promise<unknown>>>();

function rememberBackgroundNotificationAdmission(
  runtime: AgentRuntimeInternal,
  commandId: string,
  admission: Promise<unknown>,
): void {
  let admissions = backgroundNotificationAdmissions.get(runtime);
  if (!admissions) {
    admissions = new Map();
    backgroundNotificationAdmissions.set(runtime, admissions);
  }
  const pending = admission.catch(() => undefined);
  admissions.set(commandId, pending);
  void pending.then(() => {
    if (admissions.get(commandId) === pending) admissions.delete(commandId);
  });
}

/**
 * A notification discarded on dequeue must be settled in the ledger as discarded (review !3563 round 4 CR-02): the in-memory command is gone, and the leftover
 * admitted entry would be treated by the session-resident pool as unprocessed input, blocking the idle-time plugin auto-reload until the next resume settles it.
 * Settling counts as resident blocking work, so the session is not misjudged idle before it finishes.
 */
function settleDroppedBackgroundNotification(
  runtime: AgentRuntimeInternal,
  command: TaskNotificationRuntimeCommand,
  reason: string,
): void {
  const settle = runtime.sessionStore?.settleSessionInput;
  if (!settle) return;
  const commandId = String(command.id);
  const work = (async () => {
    // The dequeue can happen in the same synchronous slice as the enqueue (when idle, enqueue starts a turn immediately), when enqueue has not yet called
    // saveSessionInput: yield a microtask so the enqueue's sync slice finishes and the recording registers before the read.
    await Promise.resolve();
    await backgroundNotificationAdmissions.get(runtime)?.get(commandId);
    await settle.call(runtime.sessionStore, {
      id: commandId,
      sessionID: runtime.sessionId,
      status: "discarded",
      reason,
    });
  })();
  const tracked = runtime.trackResidencyBlockingWork?.(work) ?? work;
  void tracked.catch((error: unknown) => {
    runtime.logger?.warn("Failed to settle dropped background notification", {
      ...traceContextToLogContext(command.traceContext),
      commandId,
      errorMessage: error instanceof Error ? error.message : String(error),
      event: "session_input.settle_failed",
      module: "core.runtime",
      reason,
      status: "failed",
    });
  });
}

export function shouldSuppressTaskNotificationRuntimeCommand(
  this: AgentRuntimeInternal,
  command: TaskNotificationRuntimeCommand,
): boolean {
  const registryTask = command.taskId ? this.runtimeTaskRegistry.get(command.taskId) : undefined;
  // A no-progress reminder is already stale at dequeue (the agent finished, has new progress, is awaiting approval, or recovered into a new execution): discard it.
  // The terminal-state notification arrives separately, so the model never reads an outdated 'no progress' first.
  const stall = command.originMeta?.subagentStall;
  if (stall !== undefined && !isBackgroundSubagentStallReminderCurrent(registryTask, stall)) {
    this.logger?.info?.("Dropped stale background subagent stall reminder", {
      ...traceContextToLogContext(command.traceContext),
      commandId: command.id,
      event: "runtime.background_task_notification.stall_reminder_stale",
      module: "core.runtime",
      taskId: command.taskId,
      taskStatus: registryTask?.status,
    });
    settleDroppedBackgroundNotification(this, command, "subagent_stall_reminder_stale");
    return true;
  }
  if (
    !shouldSuppressSealedSubagentBashNotification({
      isSubagentChildRuntime: this.config.taskType === "subagent_child",
      notificationSealed: this.backgroundTaskNotificationsSealed,
      registryTask,
      toolName: command.toolName,
    })
  ) {
    return false;
  }

  this.logger?.info?.("Suppressed sealed subagent background Bash notification", {
    ...traceContextToLogContext(command.traceContext),
    commandId: command.id,
    event: "runtime.background_task_notification.suppressed",
    module: "core.runtime",
    reason: this.backgroundTaskNotificationSealReason,
    taskId: command.taskId,
    toolName: command.toolName,
  });
  settleDroppedBackgroundNotification(this, command, "subagent_notifications_sealed");
  return true;
}

const previousRuntimeExitReasonText = () => previousRuntimeExitReason();
const BACKGROUND_LAUNCH_ACK_PREFIX = "Async agent launched successfully.";
// Only the task-id inside a `<task-notification>` block counts: a no-progress reminder (`<background-agent-stall>`) carries the same
// task-id, but it is not a terminal-state notification, and an agent that got a reminder before the crash must not count as 'already notified'.
const TASK_NOTIFICATION_ID_PATTERN =
  /<task-notification>(?:(?!<\/task-notification>)[\s\S])*?<task-id>([^<]+)<\/task-id>/g;

interface PreviousRuntimeBackgroundLaunch {
  agentId: string;
  childSessionId: string;
  /** An old part's receipt may have no output_file line (the parent agent had no Read / Bash).*/
  outputFile?: string;
  /** Read metadata.json in the output directory: new parts read by the recorded outputFile; old parts are found by the original logic.*/
  readRun: () => Promise<SubagentRunMetadata | undefined>;
}

/**
 * The identity, child and output file of a background-launched agent part; returns undefined when not background-launched.
 *
 * Fix reason (2026-11-10): background launch used to be judged by the launch-receipt prefix, with agentId and
 * output_file taken from the receipt text by regex; when the parent agent had no Read / Bash the receipt carried no output_file line and the directory could only be guessed from the current config. New parts read
 * only the structured facts the Agent tool settles into part.metadata; the receipt text is not parsed.
 *
 * Fix reason (2026-11-11): accepting only structured fields skipped every old part written before the upgrade. In a session left by a v3.18.0 crash and opened after the upgrade,
 * the child-session directory would show this agent as finished by the old logic, while the model never got the 'interrupted' reminder and would wait for its report forever.
 * An old part without structured fields reads the receipt by the original logic, exactly as before those fields were introduced; old and new verdicts share the child-session directory query with
 * hasStructuredSubagentFacts。
 */
function previousRuntimeBackgroundLaunch(
  partMetadata: Record<string, unknown> | undefined,
  state: ToolStateCompleted,
  legacyOutputRoot: { outputRootDir?: string; parentSessionId: string },
): PreviousRuntimeBackgroundLaunch | undefined {
  if (hasStructuredSubagentFacts(partMetadata)) {
    if (partMetadata.background !== true) return undefined;
    const { agentId, childSessionId, outputFile } = partMetadata;
    return {
      agentId,
      childSessionId,
      outputFile,
      readRun: () => readSubagentRunMetadata({ agentId, outputFile }),
    };
  }
  const output = state.output;
  if (typeof output !== "string" || !output.startsWith(BACKGROUND_LAUNCH_ACK_PREFIX)) {
    return undefined;
  }
  const agentId = output.match(/(?:^|\n)agentId:\s*([^\s(]+)/)?.[1];
  if (!agentId) return undefined;
  // take to end of line: the Windows user directory can contain spaces.
  const outputFile = output.match(/(?:^|\n)output_file:[ \t]*([^\r\n]+)/)?.[1]?.trim();
  const metadata = { ...partMetadata, ...state.metadata };
  const childSessionId =
    typeof metadata.childSessionId === "string"
      ? metadata.childSessionId
      : createSessionId(`subagent_${agentId}`);
  return {
    agentId,
    childSessionId,
    outputFile,
    readRun: () => readLegacySubagentRunMetadata({ agentId, outputFile, ...legacyOutputRoot }),
  };
}

/**
 * Summarize the agents that were still running in the background when the previous runtime process exited and never handed back results, into the reminder body for the model.
 *
 * Background: a workspace's parent session and all its background agents run in one process; when the process crashes (e.g. system OOM),
 * the children end with it and no task-notification is sent; the model only saw 'started in the background' and would wait forever or investigate on its own.
 * Here the parent session reconciles on recovery: the background launch predates this process's start, this process's registry lacks the task, the transcript
 * has no notification for it, metadata.json in the output directory still says running, the child wrote nothing after this process started, and the child
 * has no terminal state - only then is it judged interrupted.
 *
 * Fix reason (review !3562 CR-01): on normal shutdown the runtime stops background agents uniformly, and a failed agent already has a terminal state;
 * its notification just was not delivered before the shutdown or crash. Looking only at 'was the notification delivered' would report these too as 'process exited unexpectedly', covering up
 * the real stopper and error cause. The persistent fact that tells the two apart is metadata.json: SubagentStopped lives only in the process-memory
 * event store, which a new process cannot read.
 *
 * Notifications are deduped by 'latest run' (review !3562 round 2 CR-02): SendMessage resumes with the same agentId,
 * and the previous run's completion notification is still in the transcript; only a notification later than resumedAt in metadata.json counts as this
 * run already notified, otherwise a post-resume run's crash would be masked by the old notification.
 * The body reuses the standard local_agent notification (status=failed), persisted and delivered as a task_status reminder before the next turn's request;
 * the recovery itself starts no new turn, opening the old session costs no tokens, and nothing is redispatched while memory is still tight.
 */
export async function collectPreviousRuntimeAgentInterruptions(
  this: AgentRuntimeInternal,
  messages: readonly MessageWithParts[],
  runtimeStartedAt: number = performance.timeOrigin,
): Promise<string | undefined> {
  if (!this.sessionStore) return undefined;
  // taskId -> write time of the latest notification (including the reminder this reconciliation persists itself).
  const lastNotifiedAt = new Map<string, number>();
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type !== "text") continue;
      for (const match of part.text.matchAll(TASK_NOTIFICATION_ID_PATTERN)) {
        const taskId = match[1]?.trim();
        if (!taskId) continue;
        lastNotifiedAt.set(
          taskId,
          Math.max(lastNotifiedAt.get(taskId) ?? 0, message.info.time.created),
        );
      }
    }
  }

  const notifications: string[] = [];
  for (const message of messages) {
    if (message.info.role !== "assistant") continue;
    for (const part of message.parts) {
      if (part.type !== "tool" || !isSubagentDispatchToolName(part.tool)) continue;
      if (part.state.status !== "completed") continue;
      const launch = previousRuntimeBackgroundLaunch(part.metadata, part.state, {
        outputRootDir: this.config.subagents?.outputRootDir,
        parentSessionId: this.sessionId,
      });
      if (!launch || part.state.time.start >= runtimeStartedAt) continue;
      const { agentId, childSessionId, outputFile } = launch;
      if (this.runtimeTaskRegistry.get(agentId)) continue;
      // A terminal state is written (completed, failed, stopped, including the uniform stop on normal shutdown): not crash-interrupted.
      // When metadata.json is unreadable (old version, directory cleaned), fall back to judging by the child session below.
      const run = await launch.readRun();
      // Already notified: the notification is later than the latest resume (with no resume record, any notification counts).
      const notifiedAt = lastNotifiedAt.get(agentId);
      if (
        notifiedAt !== undefined &&
        (run?.resumedAt === undefined || notifiedAt >= run.resumedAt)
      ) {
        continue;
      }
      if (run !== undefined && run.status !== "running") continue;
      const child = await this.sessionStore.getSession(childSessionId as SessionId);
      // The child still wrote to disk after this process started: another process is running it; not a leftover.
      if (!child || child.time.updated >= runtimeStartedAt) continue;
      if (childHasTerminalOutcome(await this.sessionStore.messages({ sessionID: child.id }))) {
        continue;
      }
      const input = part.state.input as Record<string, unknown>;
      notifications.push(
        formatLocalAgentTaskNotification({
          agentId,
          description:
            typeof input.description === "string" && input.description.trim()
              ? input.description
              : "Subagent",
          error: previousRuntimeExitReasonText(),
          outputFile: outputFile ?? "",
          parentToolCallId: part.callID,
          status: "failed",
        }),
      );
    }
  }
  if (notifications.length === 0) return undefined;
  return [
    previousRuntimeExitHeadline(),
    `${notifications.length === 1 ? "This background agent was" : "These background agents were"} still running and stopped with it. ${notifications.length === 1 ? "It" : "They"} will not report back.`,
    "Before relaunching, check what each agent already changed, then decide whether the work still needs to run. Tell the user if they are waiting on it.",
    "",
    ...notifications,
  ].join("\n");
}

/**
 * Same verdict as the sessions query (subagent-session-query.ts's lastChildOutcome): a last assistant message
 * carrying an error (failed, cancelled), or one with no tool calls that completed, is a terminal state. A half reply voided by stream recovery does not count;
 * the child session resends from the anchor. On process crash the last message stops at a tool call or mid-stream output, with no error and no completion marker.
 */
function childHasTerminalOutcome(messages: readonly MessageWithParts[]): boolean {
  const last = messages.findLast((message) => message.info.role === "assistant");
  if (!last || last.info.role !== "assistant") return false;
  if (last.info.error) return last.info.error.name !== STREAM_RECOVERY_DISCARDED_ERROR_NAME;
  if (last.parts.some((part) => part.type === "tool")) return false;
  return Boolean(last.info.time.completed || last.info.finish);
}
