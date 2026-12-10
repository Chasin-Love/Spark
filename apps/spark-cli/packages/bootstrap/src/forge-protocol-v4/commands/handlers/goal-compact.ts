// The goal/compact command group: compact / sendGoalCommand / pauseGoal / resumeGoal.
// Semantics moved from the old server-operations compactSession/goalSession/continueGoalAfterChange;
// decision logic (compact dedup / active turn barrier / goal continuation) drives core directly, never through old-protocol ops.
//
// Mapping to the old-protocol path (fidelity baseline):
// - compactSession（server-operations.ts:1805）→ compact
// - goalSession action:"set" (:1919, with duplicate set converging to replace) -> sendGoalCommand
// - goalSession action:"resume"（:1980）→ resumeGoal
// - continueGoalAfterChange / runGoalContinuationInBackground (:2204-2269) -> group-private shared function
import type {
  CommandEnvelope,
  CommandPayloadMap,
  CommandResult,
} from "@spark/shared/forge-protocol-v4";
import type { SteerTurnOptions, SubmitPromptOptions } from "../../../app/types.js";
import { runWithSessionResidencyFinalization } from "../../../session-execution/index.js";
import { inputIntentMetadata } from "../input-intent.js";
import { MODEL_UNAVAILABLE_REASON_CODE, resolveModelUnavailableMessage } from "../prompt-turn.js";
import { requireRecord } from "../record-access.js";
import type { V4CommandCoreHost, V4SessionRecordView } from "../types.js";
import {
  applyHeldQueueDisposition,
  enqueueDeferredInputForBusyWork,
  resolveSubmittedExecutionState,
  V4InputAdmissionRejectedError,
} from "../input-admission.js";

/** The adjudication rejection of the goal/compact group (caught by the gateway into ACK failed, message passed through to the client). */
export class V4GoalCompactRejectedError extends Error {
  constructor(
    readonly reasonCode:
      | "activeTurn"
      | "compactOperationLock"
      | "restoreWarning"
      | "guard.planGoalMutuallyExclusive"
      | "emptyObjective"
      | typeof MODEL_UNAVAILABLE_REASON_CODE,
    message: string,
  ) {
    super(message);
    this.name = "V4GoalCompactRejectedError";
  }
}

// Before a manual compact truly registers in the background turn, the next command may already have completed admission.
// Looking only at runtime activeTurn leaves a very short duplicate-compact window; the controller WeakSet only fills the
// synchronous boundary of the operation lock, copying no queue or lifecycle business state.
const manualCompactControllers = new WeakSet<AbortController>();

/**
 * compact: manual context compaction, model selection pinned at the command receive boundary, no instructions variant.
 *
 * barrier semantics:
 * 1. running/goal verifier/goal continuation/tool work -> typed compact intent enters FIFO.
 * 2. held queue -> appended to the queue tail, never bypassing existing future intent.
 * 3. A running or queued compact already exists -> compactOperationLock, forbidding duplicate compaction.
 */
async function compact(
  host: V4CommandCoreHost,
  envelope: CommandEnvelope,
): Promise<CommandResult | undefined> {
  const record = requireRecord(host, envelope.sessionId);
  const activeTurn = record.app.runtime.getActiveTurnInfo();
  const activeController = record.activeAbortController;
  if (
    activeTurn?.kind === "compact" ||
    (activeController ? manualCompactControllers.has(activeController) : false) ||
    host.hasQueueItemKind?.(record.app.sessionId, "compact")
  ) {
    host.logger?.info?.("v4 compact already running or queued, rejected", {
      commandId: envelope.commandId,
      sessionId: record.app.sessionId,
      workspacePath: record.workspace.workspacePath,
    });
    throw new V4GoalCompactRejectedError(
      "compactOperationLock",
      "Compact is already running or queued",
    );
  }
  if (record.restoreWarning) {
    // The same gate as prompt-turn: a session whose recovery failed must not be silently continued (including a compact turn).
    throw new V4GoalCompactRejectedError("restoreWarning", record.restoreWarning.message);
  }

  // The old compact carried no selection, so menu B was ignored; old clients also pin the session selection here,
  // and cannot wait for model readiness or queue drain before reading the mutable Session. Takes only the model, not consuming draft mode/Plan.
  const payload = envelope.payload as CommandPayloadMap["compact"];
  const modelSelection = structuredClone(
    resolveSubmittedExecutionState(record, payload).modelSelection,
  );
  const routingMode = host.getInputRoutingMode?.(record.app.sessionId) ?? null;
  const busy = Boolean(record.activeAbortController) || Boolean(activeTurn);
  if (busy || routingMode === "enqueue" || routingMode === "guide" || routingMode === "choice") {
    const intent = inputIntentMetadata(envelope, {
      requestedDelivery: "queue",
      text: "/compact",
      modelSelection,
    });
    const queueOptions = {
      commandKind: "compact" as const,
      inputId: envelope.commandId,
      intent,
      queryId: envelope.commandId as NonNullable<SteerTurnOptions["queryId"]>,
    };
    if (await enqueueDeferredInputForBusyWork(record, "/compact", queueOptions)) {
      return undefined;
    }
    const queued = await record.app.steerTurn("/compact", {
      ...queueOptions,
      delivery: "queue",
    });
    if (queued.kind === "rejected") {
      throw new V4InputAdmissionRejectedError(
        queued.reason === "input_too_large"
          ? "proto.payloadTooLarge"
          : queued.reason === "empty_input"
            ? "proto.invalidPayload"
            : "fault.command.inputRejected",
        `compact input queue rejected: ${queued.reason}`,
      );
    }
    return undefined;
  }

  await startManualCompact(host, record, {
    inputId: envelope.commandId,
    intent: inputIntentMetadata(envelope, {
      requestedDelivery: "startNow",
      text: "/compact",
      modelSelection,
    }),
  });
  return undefined;
}

/** queue promotion and direct commands share this single manual compact start path. */
export async function startManualCompact(
  host: V4CommandCoreHost,
  record: V4SessionRecordView,
  params: {
    inputId: string;
    intent: NonNullable<SubmitPromptOptions["intent"]>;
    foregroundPromotionLeaseId?: string;
  },
): Promise<void> {
  if (record.restoreWarning) {
    throw new V4GoalCompactRejectedError("restoreWarning", record.restoreWarning.message);
  }
  // After cold recovery the user may trigger /compact directly (without sendText first), and a queued compact promotion also no longer passes
  // the sendText preflight; share the same model admission as sendText, rejecting before admission when the model is not in the Registry,
  // never letting Core modeling fail and end the compact with Registry internal copy.
  rejectUnavailableModel(record, params.intent.modelSelection);
  const abortController = new AbortController();
  // The real model request of a compact runs in the background, but Stop still interrupts it through
  // record.activeAbortController. Without registering the controller, a compacting request would run to its natural end.
  record.activeAbortController = abortController;
  manualCompactControllers.add(abortController);
  void runWithSessionResidencyFinalization(record, () =>
    runCompactTurnInBackground(host, record, {
      ...params,
      abortController,
    }),
  ).catch(() => {
    // A background compact error is reported degraded through the event stream (CompactStarted/terminal marker); the fallback prevents an unhandled rejection.
  });
}

async function runCompactTurnInBackground(
  host: V4CommandCoreHost,
  record: V4SessionRecordView,
  params: {
    abortController: AbortController;
    foregroundPromotionLeaseId?: string;
    inputId: string;
    intent: NonNullable<SubmitPromptOptions["intent"]>;
  },
): Promise<void> {
  const startedAt = Date.now();
  let mutationReason = "session_compacted";
  let lifecycleStatus: "success" | "failed" | "cancelled" = "success";
  host.logger?.info?.("v4 background compact started", {
    inputId: params.inputId,
    sessionId: record.app.sessionId,
    workspacePath: record.workspace.workspacePath,
  });
  try {
    await record.app.submitPrompt("/compact", {
      abortSignal: params.abortController.signal,
      inputId: params.inputId,
      intent: params.intent,
    });
  } catch (error) {
    lifecycleStatus = params.abortController.signal.aborted ? "cancelled" : "failed";
    mutationReason =
      lifecycleStatus === "cancelled" ? "session_compact_cancelled" : "session_compact_failed";
    if ((host.getQueueLength?.(record.app.sessionId) ?? 0) > 0) {
      try {
        // A queued compact is a FIFO barrier; if auto-drain continued after failure/Stop,
        // later text would bypass the user explicit maintenance intent. Switch to held, consistent with an ordinary Stop.
        await record.app.setQueueAutoDrain(false);
      } catch (holdError) {
        host.logger?.warn?.("v4 compact failed to hold following queue", {
          error: holdError instanceof Error ? holdError.message : String(holdError),
          inputId: params.inputId,
          sessionId: record.app.sessionId,
        });
      }
    }
    host.logger?.warn?.("v4 background compact failed", {
      durationMs: Date.now() - startedAt,
      error: error instanceof Error ? error.message : String(error),
      inputId: params.inputId,
      sessionId: record.app.sessionId,
      workspacePath: record.workspace.workspacePath,
    });
  } finally {
    if (params.foregroundPromotionLeaseId) {
      record.app.runtime.releaseForegroundPromotionLease(params.foregroundPromotionLeaseId);
    }
    manualCompactControllers.delete(params.abortController);
    if (record.activeAbortController === params.abortController) {
      // The ready boundary (key constraint): after compact ends, the active lock must be released before broadcasting;
      // otherwise a queued prompt or a later /compact briefly hits the old controller at the ready boundary.
      record.activeAbortController = undefined;
    }
  }
  try {
    // compact has no user message and cannot rely on SessionInputPromoted to unpin; whether the lifecycle
    // succeeds/fails/is cancelled, use the timeline command fact to prevent prompting the executed command for replay after a restart.
    await host.recordPersistentCommandFact?.(
      record.app.sessionId,
      "timeline",
      {
        commandId: params.inputId,
        status: "accepted",
        revisionAtDecision: 0,
      },
      { lifecycleStatus },
    );
  } catch (error) {
    // compact already executed; a dedup side-channel write failure must not disguise it as a model execution failure.
    host.logger?.warn?.("v4 compact persistent command fact failed", {
      commandId: params.inputId,
      error: error instanceof Error ? error.message : String(error),
      sessionId: record.app.sessionId,
    });
  }
  // The old-protocol path called afterStateMutation here -> replaced equivalently by a hook (deleted with the old broadcast).
  await host.afterLegacyStateMutation?.(record, mutationReason);
}

/**
 * sendGoalCommand: sets/updates the goal (the old goalSession action:"set").
 *
 * barrier semantics (fidelity from the old-protocol path + v4 queue additions):
 * 1. active turn -> enqueued as sendGoalCommand: /goal is a target-state write, not an ordinary prompt;
 *    running must not change target directly, but it must not be dropped either. The queue item must keep the command identity and execute at the ready boundary.
 * 2. Duplicate set converges to replace semantics (key constraint): `/goal new target` in the input box is the user
 *    explicitly submitting a new target; with an existing target, still requiring replace would make the user think the target changed while the database keeps
 *    the old one. Here, reading an existing target takes the replace path (the difference shows only in the broadcast reason).
 */
async function sendGoalCommand(
  host: V4CommandCoreHost,
  envelope: CommandEnvelope,
): Promise<CommandResult | undefined> {
  const payload = envelope.payload as CommandPayloadMap["sendGoalCommand"];
  const record = requireRecord(host, envelope.sessionId);
  const objective = payload.text.trim();
  if (objective.length === 0) {
    throw new V4GoalCompactRejectedError("emptyObjective", "Usage: /goal <objective>");
  }
  const submittedExecutionState = resolveSubmittedExecutionState(record, payload);
  if (submittedExecutionState.planEnabled) {
    throw new V4GoalCompactRejectedError(
      "guard.planGoalMutuallyExclusive",
      "Plan and Goal cannot be active at the same time.",
    );
  }
  const submissionIntent = (options: Parameters<typeof inputIntentMetadata>[1]) =>
    inputIntentMetadata(envelope, { ...options, ...submittedExecutionState });
  const routingMode = host.getInputRoutingMode?.(record.app.sessionId) ?? null;
  if (record.activeAbortController || routingMode === "enqueue" || routingMode === "guide") {
    // /goal is a target control command and cannot write target during an active turn;
    // but product semantics require running/compacting/goal verifier to be queueable. The busy projection may
    // precede controller registration, so consume inputRouting as well; commandKind keeps the control-command identity,
    // and later consumption walks sendGoalCommand instead of an ordinary user prompt.
    const queuedText = goalCommandQueueText(payload.displayText, objective);
    if (
      await enqueueDeferredInputForBusyWork(record, queuedText, {
        commandKind: "sendGoalCommand",
        inputId: envelope.commandId,
        queryId: envelope.commandId as SteerTurnOptions["queryId"],
        intent: submissionIntent({ requestedDelivery: "queue", text: objective }),
      })
    ) {
      return undefined;
    }
    const queued = await record.app.steerTurn(queuedText, {
      commandKind: "sendGoalCommand",
      inputId: envelope.commandId,
      queryId: envelope.commandId as SteerTurnOptions["queryId"],
      intent: submissionIntent({ requestedDelivery: "queue", text: objective }),
    });
    if (queued.kind === "rejected") {
      throw new V4InputAdmissionRejectedError(
        queued.reason === "input_too_large"
          ? "proto.payloadTooLarge"
          : queued.reason === "empty_input"
            ? "proto.invalidPayload"
            : "fault.command.inputRejected",
        `goal input queue rejected: ${queued.reason}`,
      );
    }
    return undefined;
  }
  await applyGoalCommand(host, record, {
    displayText: goalCommandQueueText(payload.displayText, objective),
    heldQueueDisposition: payload.heldQueueDisposition,
    expectedHeldQueueItemIds: payload.expectedHeldQueueItemIds,
    inputId: envelope.commandId,
    objective,
    intent: submissionIntent({ requestedDelivery: "startNow", text: objective }),
  });
  return undefined;
}

export async function applyGoalCommand(
  host: V4CommandCoreHost,
  record: V4SessionRecordView,
  params: {
    displayText?: string;
    heldQueueDisposition?: "clearQueueAndSend" | "keepQueueAndSend";
    expectedHeldQueueItemIds?: readonly string[];
    inputId: string;
    objective: string;
    foregroundPromotionLeaseId?: string;
    intent?: SteerTurnOptions["intent"];
  },
): Promise<void> {
  // A background continuation runs right after the goal write; model admission must precede held-queue adjudication and setTarget, avoiding changing the goal first and rejecting after.
  rejectUnavailableModel(
    record,
    params.intent?.modelSelection ?? record.app.runtime?.getSessionModelSelection?.(),
  );
  // held choice adjudication (same as sendText; sendGoalCommand).
  await applyHeldQueueDisposition(
    host,
    record,
    params.heldQueueDisposition,
    params.expectedHeldQueueItemIds,
  );
  const replacesExistingGoal = Boolean(await record.app.readTarget());
  // The Goal submission also froze execution state; close the explicitly cancelled Plan of this time first, never blocking the continuation by old Runtime state.
  if (params.intent?.planEnabled !== undefined) {
    if (params.intent.planEnabled)
      throw new V4GoalCompactRejectedError(
        "guard.planGoalMutuallyExclusive",
        "Plan and Goal cannot be active at the same time.",
      );
    await record.app.runtime.setExecutionState(
      { mode: params.intent.mode, planEnabled: false },
      record.traceContext,
    );
  }
  await record.app.setTarget({
    ...(params.displayText ? { displayText: params.displayText } : {}),
    objective: params.objective,
    status: "active",
    ...(params.intent ? { intent: params.intent } : {}),
  });
  await continueGoalAfterChange(host, record, {
    foregroundPromotionLeaseId: params.foregroundPromotionLeaseId,
    inputId: params.inputId,
    intent: params.intent,
    reason: replacesExistingGoal ? "goal_replaced" : "goal_set",
  });
}

export function parseGoalObjectiveFromCommandText(text: string): string {
  const trimmed = text.trim();
  const match = /^\/(?:goal|target)(?:\s+([\s\S]*))?$/i.exec(trimmed);
  if (!match) return trimmed;
  const args = match[1]?.trim() ?? "";
  return args.replace(/^replace\s+/i, "").trim();
}

function goalCommandQueueText(displayText: string | undefined, objective: string): string {
  const trimmed = displayText?.trim();
  return trimmed ? trimmed : `/goal ${objective}`;
}

/**
 * pauseGoal: independent target control, not reusing the generic stop queue hold/disposition.
 * The old V4 had only stop, so a goal could not be paused without an active controller, and the UI could not
 * accurately express the difference between "pause the goal" and "terminate this turn". Settle the target active run first, then terminate the current goal work.
 */
async function pauseGoal(
  host: V4CommandCoreHost,
  envelope: CommandEnvelope,
): Promise<CommandResult | undefined> {
  const record = requireRecord(host, envelope.sessionId);
  const target = await record.app.readTarget();
  if (!target || target.status !== "active") {
    return undefined;
  }

  const activeController = record.activeAbortController;
  const paused = await record.app.updateTargetStatus("paused");
  if (!paused) return undefined;

  activeController?.abort(new Error("v4 goal paused"));
  await host.afterLegacyStateMutation?.(record, "goal_paused");
  return undefined;
}

/**
 * resumeGoal: paused -> active (the inverse of stopPausesActiveGoalTarget).
 * No target -> idempotent success (the old-protocol path returned "No goal to resume." without changing state or throwing).
 */
async function resumeGoal(
  host: V4CommandCoreHost,
  envelope: CommandEnvelope,
): Promise<CommandResult | undefined> {
  const record = requireRecord(host, envelope.sessionId);
  if (record.activeAbortController) {
    // Same as sendGoalCommand: resume is a non-pause action of the old goalSession, rejected while running.
    throw new V4GoalCompactRejectedError(
      "activeTurn",
      "Cannot manage goals while a prompt is running",
    );
  }
  // Only skipping the continuation would still leave an active Goal + Plan; check before resuming the target, never write first and reject after.
  const planEnabled = record.app.runtime?.getPlanEnabled?.() ?? record.app.getMode?.() === "plan";
  if (planEnabled && (await record.app.readTarget())) {
    throw new V4GoalCompactRejectedError(
      "guard.planGoalMutuallyExclusive",
      "Plan and Goal cannot be active at the same time.",
    );
  }
  // After resuming, the goal continues with the session-resident model; model admission likewise precedes the state write.
  rejectUnavailableModel(record, record.app.runtime?.getSessionModelSelection?.());
  const target = await record.app.updateTargetStatus("active");
  if (!target) {
    host.logger?.info?.("v4 resumeGoal without target, noop", {
      commandId: envelope.commandId,
      sessionId: record.app.sessionId,
    });
    return undefined;
  }
  await continueGoalAfterChange(host, record, {
    inputId: envelope.commandId,
    reason: "goal_resumed",
  });
  return undefined;
}

/** The unified model-admission rejection inside the goal/compact group; the judgment body is the model admission in prompt-turn, exactly consistent with sendText. */
function rejectUnavailableModel(
  record: V4SessionRecordView,
  selection: Parameters<typeof resolveModelUnavailableMessage>[1],
): void {
  const message = resolveModelUnavailableMessage(record, selection);
  if (message) throw new V4GoalCompactRejectedError(MODEL_UNAVAILABLE_REASON_CODE, message);
}

/**
 * The continuation after a goal change (moved from the old continueGoalAfterChange, shared by set/resume):
 * in plan mode or with an existing active turn, no continuation (only persist the target; the user advances explicitly later);
 * otherwise lock -> background continueActiveTarget. Model admission completed before the goal write.
 */
async function continueGoalAfterChange(
  host: V4CommandCoreHost,
  record: V4SessionRecordView,
  params: {
    foregroundPromotionLeaseId?: string;
    inputId: string;
    intent?: SteerTurnOptions["intent"];
    reason: string;
  },
): Promise<void> {
  const isPlanMode = record.app.runtime?.getPlanEnabled?.() ?? record.app.getMode?.() === "plan";
  // continueActiveTarget is a required capability of App; whether it can continue depends only on the current mode and whether an active turn already exists.
  const canContinue = !isPlanMode && !record.activeAbortController;
  if (canContinue) {
    const abortController = new AbortController();
    record.activeAbortController = abortController;
    void runWithSessionResidencyFinalization(record, () =>
      runGoalContinuationInBackground(host, record, {
        abortController,
        foregroundPromotionLeaseId: params.foregroundPromotionLeaseId,
        inputId: params.inputId,
        intent: params.intent,
      }),
    ).catch(() => {
      // A background goal continuation failure is reported degraded through the event stream; the fallback prevents an unhandled rejection.
    });
  }
  // The old-protocol path ran afterStateMutation(goal_set/goal_replaced/goal_resumed) right after the continuation started
  // -> replaced equivalently by a hook; the v4 projection closes naturally through the TargetChanged event.
  await host.afterLegacyStateMutation?.(record, params.reason);
}

async function runGoalContinuationInBackground(
  host: V4CommandCoreHost,
  record: V4SessionRecordView,
  params: {
    abortController: AbortController;
    foregroundPromotionLeaseId?: string;
    inputId: string;
    intent?: SteerTurnOptions["intent"];
  },
): Promise<void> {
  let mutationReason = "goal_continuation_completed";
  try {
    await record.app.continueActiveTarget?.({
      abortSignal: params.abortController.signal,
      inputId: params.inputId,
      intent: params.intent,
      queryId: params.inputId as SubmitPromptOptions["queryId"],
    });
  } catch {
    mutationReason = "goal_continuation_failed";
  } finally {
    if (params.foregroundPromotionLeaseId) {
      record.app.runtime.releaseForegroundPromotionLease(params.foregroundPromotionLeaseId);
    }
    if (record.activeAbortController === params.abortController) {
      // The active lock should be released right after the continuation ends; broadcasting is only a later action,
      // and keeping the lock would misjudge consecutive /goal as an existing active turn.
      record.activeAbortController = undefined;
    }
  }
  await host.afterLegacyStateMutation?.(record, mutationReason);
}

export const goalCompactHandlers = { compact, pauseGoal, resumeGoal, sendGoalCommand };
