import { permissionGrantMode } from "@spark/shared/forge-protocol-v4";
// The permission/background command group: resolveInteraction / cancelBackgroundWork.
// - resolveInteraction: a forward command closing a reverse request (permission/AskUserQuestion), delivered through
//   host.interactions (V4InteractionRegistry) to the deferred waiting on the broker side.
// - cancelBackgroundWork: the optional core capability cancelBackgroundTask, driven directly (workId == taskId).
import type {
  CommandEnvelope,
  CommandPayloadMap,
  CommandResult,
  SavedWorkflowStartRejectionReason,
  WorkflowRunSettingsRejectionReason,
} from "@spark/shared/forge-protocol-v4";
import {
  BACKGROUND_WORK_CANCEL_REJECTED_FAULT_PREFIX,
  SAVED_WORKFLOW_START_REJECTED_FAULT_PREFIX,
  WORKFLOW_RUN_RESUME_REJECTED_FAULT_PREFIX,
  WORKFLOW_RUN_SETTINGS_REJECTED_FAULT_PREFIX,
} from "@spark/shared/forge-protocol-v4";
import { requireRecord } from "../record-access.js";
import type { V4CommandCoreHost } from "../types.js";

/**
 * Capability-unsupported error: thrown when the session runtime does not implement the optional capability (compare the old server-operations.ts
 * cancelBackgroundTask ProtocolRequestError -32031 semantics). The v4 side no longer uses JSON-RPC
 * error codes, switching to a structured Error with reasonCode (the fault namespace), and the gateway closes the ACK from it.
 */
export class V4CapabilityUnsupportedError extends Error {
  readonly reasonCode = "fault.command.capabilityUnsupported";

  constructor(capability: string, sessionId: string) {
    super(`capability not supported by this session runtime: ${capability} (session ${sessionId})`);
    this.name = "V4CapabilityUnsupportedError";
  }
}

/**
 * resolveInteraction: delivers the answer to the waiting reverse request (the interaction-broker race deferred).
 *
 * Semantic fidelity (survey conclusion):
 * - A miss (delivered === false; the interaction was already answered/cancelled/unknown id) closes as idempotent success, never throwing -
 *   multi-end first-come-first-served makes a late answer a harmless idempotent operation; throwing failed would mislead the client.
 * - No requireRecord: a late answer may arrive after the session already closed/deleted, and must be equally harmless;
 *   the registry addresses globally by interactionId, not depending on record existence.
 */
async function resolveInteraction(
  host: V4CommandCoreHost,
  envelope: CommandEnvelope,
): Promise<CommandResult | undefined> {
  const payload = envelope.payload as CommandPayloadMap["resolveInteraction"];
  const mode = permissionGrantMode(payload.answer.optionId);
  const delivered = mode
    ? ((await host.interactions?.resolvePermissionMode(
        payload.interactionId,
        envelope.sessionId!,
        mode,
      )) ?? false)
    : (host.interactions?.resolve(
        payload.interactionId,
        payload.answer,
        envelope.sessionId,
        envelope.pluginDiscoveryUi === true,
      ) ?? false);
  // A miss also returns accepted; only an actually submitted authorization can ground a new-session default permission.
  if (delivered && mode) {
    return {
      type: "resolveInteraction",
      resolvedBy: { clientId: envelope.clientId, optionId: payload.answer.optionId },
    };
  }
  if (!delivered) {
    host.logger?.info?.("v4 resolveInteraction no pending interaction (idempotent)", {
      event: "forge_protocol.v4.interaction_already_resolved",
      interactionId: payload.interactionId,
      sessionId: envelope.sessionId,
    });
  }
  return undefined;
}

async function snoozeInteractionAutoResolution(
  host: V4CommandCoreHost,
  envelope: CommandEnvelope,
): Promise<CommandResult | undefined> {
  const payload = envelope.payload as CommandPayloadMap["snoozeInteractionAutoResolution"];
  const snoozed = (await host.interactions?.snoozeAutoResolution(payload.interactionId)) ?? false;
  if (!snoozed) {
    host.logger?.info?.("v4 snoozeInteractionAutoResolution no active countdown (idempotent)", {
      event: "forge_protocol.v4.interaction_auto_resolution_already_snoozed",
      interactionId: payload.interactionId,
      sessionId: envelope.sessionId,
    });
  }
  return undefined;
}

export class V4WorkspaceHookReviewRejectedError extends Error {
  constructor(readonly reasonCode: string) {
    super(`Workspace Hook review command rejected: ${reasonCode}`);
    this.name = "V4WorkspaceHookReviewRejectedError";
  }
}

async function respondWorkspaceHookReview(
  host: V4CommandCoreHost,
  envelope: CommandEnvelope,
): Promise<CommandResult | undefined> {
  const payload = envelope.payload as CommandPayloadMap["respondWorkspaceHookReview"];
  const record = requireWorkspaceHookReviewRecord(host, envelope, payload.sessionId);
  const result = await record.app.respondWorkspaceHookReview(payload);
  if (!result.accepted) throw new V4WorkspaceHookReviewRejectedError(result.reasonCode);
  return undefined;
}

async function toggleWorkspaceHookReviewItem(
  host: V4CommandCoreHost,
  envelope: CommandEnvelope,
): Promise<CommandResult | undefined> {
  const payload = envelope.payload as CommandPayloadMap["toggleWorkspaceHookReviewItem"];
  const record = requireWorkspaceHookReviewRecord(host, envelope, payload.sessionId);
  const result = await record.app.toggleWorkspaceHookReviewItem(payload);
  if (!result.accepted) throw new V4WorkspaceHookReviewRejectedError(result.reasonCode);
  return undefined;
}

async function revokeWorkspaceHookTrust(
  host: V4CommandCoreHost,
  envelope: CommandEnvelope,
): Promise<CommandResult | undefined> {
  const payload = envelope.payload as CommandPayloadMap["revokeWorkspaceHookTrust"];
  const record = requireWorkspaceHookReviewRecord(host, envelope, payload.sessionId);
  const result = await record.app.revokeWorkspaceHookTrust(payload);
  if (!result.accepted) throw new V4WorkspaceHookReviewRejectedError(result.reasonCode);
  return undefined;
}

/**
 * Soft gate: opens the review flow on demand.
 *
 * Called when the user clicks "go review". Through controller.requestReview -> openOrReuseFlow +
 * superviseFlow. Idempotently reuses an already-active flow. A safe no-op with no pending items.
 */
async function requestWorkspaceHookReview(
  host: V4CommandCoreHost,
  envelope: CommandEnvelope,
): Promise<CommandResult | undefined> {
  const payload = envelope.payload as CommandPayloadMap["requestWorkspaceHookReview"];
  const record = requireWorkspaceHookReviewRecord(host, envelope, payload.sessionId);
  const result = await record.app.requestWorkspaceHookReview({
    workspaceIdentity: payload.workspaceIdentity,
    bundleDigest: payload.bundleDigest,
  });
  if (!result.accepted) throw new V4WorkspaceHookReviewRejectedError(result.reasonCode);
  return undefined;
}

function requireWorkspaceHookReviewRecord(
  host: V4CommandCoreHost,
  envelope: CommandEnvelope,
  payloadSessionId: string,
) {
  if (envelope.sessionId !== payloadSessionId) {
    throw new V4WorkspaceHookReviewRejectedError("workspace_hooks_snapshot_mismatch");
  }
  return requireRecord(host, envelope.sessionId);
}

/**
 * The business rejection of cancelBackgroundWork: core explicitly answers "nothing was cancelled" (a reason is present).
 *
 * When an old run is mistakenly left in running by cold replay, the detail page Cancel is clickable,
 * but the command reaches core and finds no such task (`background_task_not_found`); the old handler dropped the structured result wholesale,
 * returning accepted, so to the user "clicking does nothing". The core reason is the single authority; here only a prefix move.
 */
class V4BackgroundWorkCancelRejectedError extends Error {
  readonly reasonCode: string;
  constructor(reason: string, workId: string) {
    super(`background work ${workId} was not cancelled: ${reason}`);
    this.name = "V4BackgroundWorkCancelRejectedError";
    this.reasonCode = `${BACKGROUND_WORK_CANCEL_REJECTED_FAULT_PREFIX}${reason.replace(/^background_task_/, "")}`;
  }
}

/**
 * cancelBackgroundWork: workId == the old taskId, passed straight to core.
 * - cancelBackgroundTask is a SparkApp optional capability: missing -> throw capability-unsupported (see above).
 * - core returns `reason` (not found / already terminated / type unsupported) -> ACK with the reasonCode
 *   `fault.command.backgroundWorkCancelRejected.<reason>`; only a real cancellation or an absent return value (stub host) is accepted.
 * - No legacy broadcast needed: the BackgroundTask* (Started/Updated/Completed) lifecycle events
 *   are emitted by core directly, and the v4 projection (product-projection backgroundWorks) closes on its own -
 *   compare the old op afterStateMutation("background_task_cancelled"); the v4 side has no such obligation.
 */
async function cancelBackgroundWork(
  host: V4CommandCoreHost,
  envelope: CommandEnvelope,
): Promise<CommandResult | undefined> {
  const payload = envelope.payload as CommandPayloadMap["cancelBackgroundWork"];
  const record = requireRecord(host, envelope.sessionId);
  if (!record.app.cancelBackgroundTask) {
    throw new V4CapabilityUnsupportedError("cancelBackgroundTask", record.app.sessionId);
  }
  // Note: the method must be called through app (no destructuring; the implementation may depend on this binding).
  const result = await record.app.cancelBackgroundTask(payload.workId);
  if (result?.reason !== undefined) {
    throw new V4BackgroundWorkCancelRejectedError(result.reason, payload.workId);
  }
  return undefined;
}

class V4SubagentStopRejectedError extends Error {
  readonly reasonCode: string;
  constructor(reason: string, taskId: string) {
    super(`subagent ${taskId} was not stopped: ${reason}`);
    this.name = "V4SubagentStopRejectedError";
    this.reasonCode = `fault.command.subagentStopRejected.${reason.replace(/^background_task_/, "")}`;
  }
}

async function stopSubagent(
  host: V4CommandCoreHost,
  envelope: CommandEnvelope,
): Promise<CommandResult | undefined> {
  const payload = envelope.payload as CommandPayloadMap["stopSubagent"];
  const record = requireRecord(host, envelope.sessionId);
  if (!record.app.runtime?.stopBackgroundTask) {
    throw new V4CapabilityUnsupportedError("stopBackgroundTask", record.app.sessionId);
  }
  const result = await record.app.runtime.stopBackgroundTask(payload.taskId, {
    expectedExecutionId: payload.executionId,
    initiator: "user",
    strict: true,
  });
  if (!result.ok) throw new V4SubagentStopRejectedError(result.reason, payload.taskId);
  return undefined;
}

/**
 * resumeWorkflowRun: workId == runId, passed straight to the app capability.
 * - Capability absent (journal unavailable / port has no resume) -> capability-unsupported error (same semantics as cancel).
 * - Business rejection (not_found / not_resumable / already_running / script_missing /
 *   script_mismatch / compile_failed) ACKs with the reasonCode `fault.command.workflowRunResumeRejected.<reason>`
 *   - the gateway passes domain errors carrying reasonCode through verbatim, and the UI routes by the vocabulary; error text is never used for judgment.
 *   The bounded diagnostics of compile_failed reach `ack.message` via `error.message` (same convention as startSavedWorkflow).
 */
class V4WorkflowRunResumeRejectedError extends Error {
  readonly reasonCode: string;
  constructor(reason: string, message?: string) {
    super(message ?? `workflow run resume rejected: ${reason}`);
    this.name = "V4WorkflowRunResumeRejectedError";
    this.reasonCode = `${WORKFLOW_RUN_RESUME_REJECTED_FAULT_PREFIX}${reason}`;
  }
}

async function resumeWorkflowRun(
  host: V4CommandCoreHost,
  envelope: CommandEnvelope,
): Promise<CommandResult | undefined> {
  const payload = envelope.payload as CommandPayloadMap["resumeWorkflowRun"];
  const record = requireRecord(host, envelope.sessionId);
  if (!record.app.resumeWorkflowRun) {
    throw new V4CapabilityUnsupportedError("resumeWorkflowRun", record.app.sessionId);
  }
  // Note: the method must be called through app (no destructuring; the implementation may depend on this binding).
  const result = await record.app.resumeWorkflowRun({
    workId: payload.workId,
    ...(payload.name === undefined ? {} : { name: payload.name }),
  });
  if (!result.ok) throw new V4WorkflowRunResumeRejectedError(result.reason, result.message);
  return undefined;
}

/**
 * startSavedWorkflow: the hub directly starts a saved workflow.
 * - Capability absent (no dwf port / stub host) -> capability-unsupported error (same semantics as the resume family); the GUI shows
 *   "the current agent does not support direct start" verbatim and reclaims the empty session.
 * - Business rejection (invalid_name / not_found / invalid_args / compile_failed / session_busy / start_failed)
 *   ACKs with the reasonCode `fault.command.savedWorkflowStartRejected.<reason>`; `message` carries
 *   human-readable diagnostics (compile diagnostics merged then bounded-truncated) for inline display in the argument window. The gateway passes domain errors carrying reasonCode
 *   through verbatim and folds `error.message` into `ack.message`; the UI routes by the vocabulary - error text is never used for flow judgment.
 * - Success ACKs ACK.result with `{ type: "startSavedWorkflow", runId, toolCallId }` (linking the tool card -> detail page).
 * Note: a non-input command (no queueing, no baseRevision), same class as resume / cancel, registered in the interaction-background group.
 */
class V4SavedWorkflowStartRejectedError extends Error {
  readonly reasonCode: string;
  constructor(reason: SavedWorkflowStartRejectionReason, message?: string) {
    // message goes directly into ack.message (gateway convention: error.message closes into the ACK); when absent, give a readable fallback.
    super(message ?? `saved workflow start rejected: ${reason}`);
    this.name = "V4SavedWorkflowStartRejectedError";
    this.reasonCode = `${SAVED_WORKFLOW_START_REJECTED_FAULT_PREFIX}${reason}`;
  }
}

async function startSavedWorkflow(
  host: V4CommandCoreHost,
  envelope: CommandEnvelope,
): Promise<CommandResult | undefined> {
  const payload = envelope.payload as CommandPayloadMap["startSavedWorkflow"];
  const record = requireRecord(host, envelope.sessionId);
  if (!record.app.startSavedWorkflow) {
    throw new V4CapabilityUnsupportedError("startSavedWorkflow", record.app.sessionId);
  }
  // Note: the method must be called through app (no destructuring; the implementation may depend on this binding).
  const result = await record.app.startSavedWorkflow({
    name: payload.name,
    ...(payload.scope === undefined ? {} : { scope: payload.scope }),
    ...(payload.args === undefined ? {} : { args: payload.args }),
  });
  if (!result.ok) throw new V4SavedWorkflowStartRejectedError(result.reason, result.message);
  return { type: "startSavedWorkflow", runId: result.runId, toolCallId: result.toolCallId };
}

/**
 * amendWorkflowRunSettings: the "settings" of a run card / detail page. workId == runId; the tri-state of both settings passes through to runtime verbatim.
 * - Capability absent (no dwf port, or the port lacks amend / getScript) -> capability-unsupported error; the popup shows "not supported".
 * - Business rejection ACKs with `fault.command.workflowRunSettingsRejected.<reason>`; `message` carries diagnostics
 *   (compile diagnostics / model resolution diagnostics / start failure reason); on rejection the old run keeps running as is.
 * - Success ACKs ACK.result with `{ type, runId, toolCallId, supersededRunId? }` - the two linking keys of the new run,
 *   which the detail page uses to switch the tab to the new run.
 */
class V4WorkflowRunSettingsRejectedError extends Error {
  readonly reasonCode: string;
  constructor(reason: WorkflowRunSettingsRejectionReason, message?: string) {
    super(message ?? `workflow run settings rejected: ${reason}`);
    this.name = "V4WorkflowRunSettingsRejectedError";
    this.reasonCode = `${WORKFLOW_RUN_SETTINGS_REJECTED_FAULT_PREFIX}${reason}`;
  }
}

async function amendWorkflowRunSettings(
  host: V4CommandCoreHost,
  envelope: CommandEnvelope,
): Promise<CommandResult | undefined> {
  const payload = envelope.payload as CommandPayloadMap["amendWorkflowRunSettings"];
  const record = requireRecord(host, envelope.sessionId);
  if (!record.app.amendWorkflowRunSettings) {
    throw new V4CapabilityUnsupportedError("amendWorkflowRunSettings", record.app.sessionId);
  }
  // Note: the method must be called through app (no destructuring; the implementation may depend on this binding).
  const result = await record.app.amendWorkflowRunSettings({
    runId: payload.workId,
    ...(payload.subagentModel === undefined ? {} : { subagentModel: payload.subagentModel }),
    ...(payload.maxConcurrency === undefined ? {} : { maxConcurrency: payload.maxConcurrency }),
  });
  if (!result.ok) throw new V4WorkflowRunSettingsRejectedError(result.reason, result.message);
  return {
    type: "amendWorkflowRunSettings",
    runId: result.runId,
    toolCallId: result.toolCallId,
    ...(result.supersededRunId === undefined ? {} : { supersededRunId: result.supersededRunId }),
  };
}

export const interactionBackgroundHandlers = {
  resolveInteraction,
  respondWorkspaceHookReview,
  toggleWorkspaceHookReviewItem,
  revokeWorkspaceHookTrust,
  requestWorkspaceHookReview,
  snoozeInteractionAutoResolution,
  cancelBackgroundWork,
  stopSubagent,
  resumeWorkflowRun,
  startSavedWorkflow,
  amendWorkflowRunSettings,
};
