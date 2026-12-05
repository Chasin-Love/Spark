import {
  SessionEventType,
  type DynamicWorkflowRunProgressPayload,
  type TraceContext,
} from "../deps.js";
import {
  formatWorkflowEscalationNotification,
  formatWorkflowStallNotification,
} from "../../runtime-task/notification.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { noteWorkflowReminderRunEvent } from "./dynamic-workflow-blocked-reminder.js";
import { notifyHoleReached } from "./dynamic-workflow-run-hole-notification.js";

/**
 * Append one workflow-run progress event to the **parent session** (a run has no session of its own).
 *
 * This is an **out-of-turn append**: the run executes in the background, and when the event arrives the parent session may be mid-turn or fully idle.
 * Both must land, and this path already supports both - the BackgroundTask* path uses it (inside core, via
 * the tool executor's emitEvent). The dwf event source is bootstrap's run service, which cannot reach
 * AgentRuntimeInternal, so this public method is needed; {@link recordTargetChanged} is the same-shaped precedent.
 *
 * Deliberately uses `rootTraceContext` rather than the current turn's trace: turnId is therefore empty and the event does not claim any turn.
 * The cold-recovery merge reinserts in-memory events carrying a turnId at the tail of their 'owning unfinished turn', but a run event
 * belongs to the run and to no turn - claiming one would make it appear at the end of an already-finished conversation turn after cold recovery.
 */
export async function recordDynamicWorkflowRunProgress(
  this: AgentRuntimeInternal,
  input: DynamicWorkflowRunProgressPayload & { traceContext?: TraceContext },
): Promise<void> {
  const { traceContext: provided, ...payload } = input;
  const traceContext = provided ?? this.rootTraceContext;
  await this.appendEvent(
    this.createEvent(
      SessionEventType.DynamicWorkflowRunProgress,
      payload satisfies DynamicWorkflowRunProgressPayload,
      traceContext,
    ),
    traceContext,
  );
  // The open set changed (question / answer / reaching a gap / completion): this run's 'owed a decision' reminder count restarts. Before the notification below,
  // so that when the session is idle the idle clock zeroes first and is then stopped by the turn the notification wakes.
  noteWorkflowReminderRunEvent(this, payload);
  notifyEscalationRaised.call(this, payload, traceContext);
  notifyRunStalled.call(this, payload, traceContext);
  // Gap (dynamic-workflow-run-hole-notification.ts): a snapshot must be read once to fill in the type / draft / surrounding phases, so it is
  // the only async one of the three; the event is already persisted, and waiting only waits for the notification to enqueue.
  await notifyHoleReached.call(this, payload, traceContext);
}

/** The run-level stall event kind (the engine's `RunEvent.type`).*/
const RUN_STALLED_EVENT_TYPE = "run-stalled";

/**
 * `run-stalled` -> one model-visible in-run notification. Same layer and same three disciplines as {@link notifyEscalationRaised}:
 * exactly one notification per event (the driver sends each stall segment only once, and only a successful reset re-arms the next);
 * no nagging (a stall needs nothing from the main agent); never throw - a malformed payload is skipped with one log line.
 */
function notifyRunStalled(
  this: AgentRuntimeInternal,
  payload: DynamicWorkflowRunProgressPayload,
  traceContext: TraceContext,
): void {
  if (payload.eventType !== RUN_STALLED_EVENT_TYPE) return;
  const sinceMs = payload.payload.sinceMs;
  if (typeof sinceMs !== "number" || !Number.isFinite(sinceMs) || sinceMs < 0) {
    this.logger?.warn?.("Dynamic workflow stall notification skipped: malformed payload", {
      event: "dynamic_workflow.stall.notification_skipped",
      module: "core.runtime",
      runId: payload.runId,
      sequence: payload.sequence,
    });
    return;
  }
  const runLabel = this.runtimeTaskRegistry.get(payload.runId)?.description ?? payload.runId;
  const reason = stringField(payload.payload, "reason");
  const capValue = payload.payload.cap;
  const cap =
    typeof capValue === "number" && Number.isFinite(capValue) && capValue >= 0
      ? Math.floor(capValue)
      : undefined;
  this.enqueueBackgroundTaskNotification({
    originMeta: {
      backgroundSource: "workflow",
      title: runLabel,
      workId: payload.runId,
      workflowNotification: {
        kind: "stall",
        sinceMs: Math.floor(sinceMs),
        ...(reason === undefined ? {} : { reason: reason.slice(0, 64) }),
        ...(cap === undefined ? {} : { cap }),
      },
    },
    taskId: payload.runId,
    text: formatWorkflowStallNotification({
      runLabel,
      runId: payload.runId,
      sinceMs,
      ...(reason === undefined ? {} : { reason }),
      ...(cap === undefined ? {} : { cap }),
    }),
    traceContext,
  });
}

/** The escalation Q&A event kind (the engine's `RunEvent.type`, arriving via the progress payload's `eventType`).*/
const ESCALATION_RAISED_EVENT_TYPE = "escalation-raised";

/**
 * `escalation-raised` -> one model-visible in-run notification.
 *
 * Why at this layer instead of a new port: the progress sink already delivers every RunEvent here, and this is the **only** place
 * that sees both run events and the AgentRuntime. Another port would only route the same fact two ways.
 *
 * Three disciplines:
 *   - **Exactly one notification per raised**; this one does not resend itself. If that turn was wasted (request failed, closed without an answer) or the notification
 *     was dropped (stale branch / shutdown), what takes over is another state-minted reminder
 *     (dynamic-workflow-blocked-reminder.ts: the session is idle and the run still owes a decision), plus the
 *     GetWorkflowRun pendingQuestions, queryable any time - none of which is this notification sent again.
 *   - **`escalation-resolved` sends no notification**: the answerer is the main agent itself, and the receipt is already that tool call's result.
 *   - **Never throw**: this is an observation surface, and the run's truth is the journal. A malformed payload is skipped with one log line -
 *     it crossed a port boundary and was bounded and trimmed, so defensive reading is the treatment it deserves.
 */
function notifyEscalationRaised(
  this: AgentRuntimeInternal,
  payload: DynamicWorkflowRunProgressPayload,
  traceContext: TraceContext,
): void {
  if (payload.eventType !== ESCALATION_RAISED_EVENT_TYPE) return;

  const qid = stringField(payload.payload, "qid");
  const question = stringField(payload.payload, "question");
  if (qid === undefined || question === undefined) {
    this.logger?.warn?.("Dynamic workflow escalation notification skipped: malformed payload", {
      event: "dynamic_workflow.escalation.notification_skipped",
      module: "core.runtime",
      runId: payload.runId,
      sequence: payload.sequence,
    });
    return;
  }

  // The display-name fallback chain shares its source with the terminal-state notification: the registry entry's description (CreateWorkflow's name /
  // derived from the script's first line) -> runId. It deliberately does not query the port - the notification is produced synchronously, and this path does no I/O.
  const runLabel = this.runtimeTaskRegistry.get(payload.runId)?.description ?? payload.runId;
  const context = stringField(payload.payload, "context");
  // An anonymous actor has no actorName (the engine deliberately does not synthesize a fallback label; see RunEvent's comment): here it falls to
  // the structured ref `site@ordinal`, which locates the actor uniquely within the run and reads acceptably as a sentence. The notification text and the manifest
  // payload share this fallback chain - if each fell back on its own, the same actor would show two different names.
  const actor = stringField(payload.payload, "actorName") ?? actorRefLabel(payload.payload);
  // askedAt is epoch ms and may be absent (stringField cannot read a number, so it is read defensively and directly).
  const askedAt = payload.payload.askedAt;

  this.enqueueBackgroundTaskNotification({
    originMeta: {
      backgroundSource: "workflow",
      title: runLabel,
      // workId = runId: the same display anchor as this run's terminal-state notification, so both notifications land on the same background work item.
      workId: payload.runId,
      // The manifest payload (escalation judgment branch): the GUI collapses it to 'Subagent X has a question',
      // and expanding shows the full question. Minted and bounded at emission (question / context <=4000, synced with the shared schema).
      workflowNotification: {
        kind: "escalation",
        qid,
        actor,
        question: question.slice(0, WORKFLOW_ESCALATION_TEXT_MAX_CHARS),
        ...(context === undefined
          ? {}
          : { context: context.slice(0, WORKFLOW_ESCALATION_TEXT_MAX_CHARS) }),
        ...(typeof askedAt === "number" && Number.isFinite(askedAt) ? { askedAt } : {}),
      },
    },
    // taskId lets the notification inherit the run's branchGeneration (fencing for late notifications); the fallback is a snapshot query.
    taskId: payload.runId,
    text: formatWorkflowEscalationNotification({
      runLabel,
      runId: payload.runId,
      qid,
      actor,
      question,
      ...(context === undefined ? {} : { context }),
    }),
    traceContext,
  });
}

/** The bound on question / context in the manifest payload (shared schema: <=4000 chars).*/
const WORKFLOW_ESCALATION_TEXT_MAX_CHARS = 4_000;

/** `{siteId, ordinal}` -> `site@ordinal` (the shape of the engine's `refToString`); when unreadable, say 'unknown actor'.*/
function actorRefLabel(payload: Record<string, unknown>): string {
  const actor = payload.actor;
  if (typeof actor === "string") return actor;
  if (typeof actor !== "object" || actor === null) return "unknown actor";
  const siteId = stringField(actor as Record<string, unknown>, "siteId");
  const ordinal = (actor as Record<string, unknown>).ordinal;
  if (siteId === undefined || typeof ordinal !== "number") return "unknown actor";
  return `${siteId}@${ordinal}`;
}

function stringField(payload: Record<string, unknown>, key: string): string | undefined {
  const value = payload[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}
