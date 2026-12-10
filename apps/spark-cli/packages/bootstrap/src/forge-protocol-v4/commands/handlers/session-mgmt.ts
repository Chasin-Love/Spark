// The session-management command group: createSession / renameSession / deleteSession.
// One file per command group: handler pure function (host, envelope) -> CommandResult|undefined,
// decision logic driving core directly, environment capabilities through host hooks (see the transition annotations in ../types.ts).
import type {
  CommandEnvelope,
  CommandPayloadMap,
  CommandResult,
} from "@spark/shared/forge-protocol-v4";
import { mapAttachmentRefsToTurnAttachments } from "../attachment-refs.js";
import { inputIntentMetadata } from "../input-intent.js";
import { commandAdmissionOf } from "../executor.js";
import { startPromptTurn } from "../prompt-turn.js";
import { requireRecord } from "../record-access.js";
import type { V4CommandCoreHost } from "../types.js";
import { applyRequestedSessionConfig } from "./model-config.js";
import {
  hasPromptInput,
  resolveSubmittedExecutionState,
  V4InputAdmissionRejectedError,
} from "../input-admission.js";

/**
 * createSession: the nativization of the last item of the fallback surface.
 * Semantic decisions (held by the native layer):
 * - draft semantics: a new session is always deferred (never entering sqlite), promoted to
 *   immediate by prompt-turn at the first send - the record creation hook always passes deferred; promotion logic is not in the hook.
 * - firstInput optional: when present, submitted through the native prompt turn (the same write path as sendText -
 *   the three semantics draft promotion/submit-and-return/ready boundary come for free), no longer through the old sendPrompt op.
 * - workspaceId: local workspace = workspacePath (the local fallback of the Workspace Identity constraint);
 *   a remote identity (remote:ssh/wsl/docker:...) is parsed uniformly by host.createSessionRecord through
 *   @spark/shared parseRemoteWorkspaceIdentity (cross-workspace split panes).
 * Execution side (transition hook): record build/event wiring/catalog sync/failure cleanup are entangled with the old host,
 * walking host.createSessionRecord (see ../types.ts).
 */
async function createSession(
  host: V4CommandCoreHost,
  envelope: CommandEnvelope,
): Promise<CommandResult | undefined> {
  const payload = envelope.payload as CommandPayloadMap["createSession"];
  if (!host.createSessionRecord) {
    throw new Error("v4 createSession requires host.createSessionRecord capability");
  }
  // "worktree already created" only describes the worktree the cwd points at; with no cwd there is no directory to bind.
  if (payload.worktreeCreation && !payload.cwd) {
    throw new V4InputAdmissionRejectedError("proto.invalidPayload", "worktreeCreation requires cwd");
  }
  // A completely empty firstInput must be rejected before creating the record, avoiding a failed request leaving an invalid deferred session.
  if (
    payload.firstInput &&
    !hasPromptInput(payload.firstInput.text, payload.firstInput.attachments)
  ) {
    throw new V4InputAdmissionRejectedError("proto.invalidPayload", "input must not be empty");
  }
  const { sessionId } = await host.createSessionRecord({
    ...(payload.sessionId ? { sessionId: payload.sessionId } : {}),
    ...(payload.additionalDirectories
      ? { additionalDirectories: payload.additionalDirectories }
      : {}),
    workspaceId: payload.workspaceId,
    ...(payload.cwd ? { cwd: payload.cwd } : {}),
    ...(payload.permissionScope ? { permissionScope: payload.permissionScope } : {}),
    mcpServers: payload.mcpServers,
    offPeakToolEnabled: payload.offPeakToolEnabled,
    dynamicWorkflowEnabled: payload.dynamicWorkflowEnabled,
    dynamicWorkflowMode: payload.dynamicWorkflowMode,
  });
  if (payload.worktreeCreation) {
    // Persisted and projected after the first-turn-persisted session, before TurnStarted (docs/git/worktree.md section 6.6.4).
    requireRecord(host, sessionId).app.runtime.recordPendingWorktreeCreation(
      payload.worktreeCreation,
    );
  }
  // createSession.config consumption - the draft-state UI pre-selections (model/thinking depth/
  // mode) are applied and re-emitted before the first send, so the first turn already uses the chosen config. Must happen before firstInput.
  // Ordinary config keeps the existing warn degradation; Guarded is an explicit authorization choice whose failure must not execute with the default mode.
  if (payload.config) {
    const record = requireRecord(host, sessionId);
    try {
      await applyRequestedSessionConfig(host, record, payload.config);
    } catch (error) {
      if (payload.config.mode === "guarded" || payload.firstInput?.mode === "guarded") {
        // Root cause: the old catch swallowed a mode-apply failure and still submitted the first turn, so Guarded silently degraded.
        try {
          await host.deleteSession?.(sessionId);
        } catch (closeError) {
          host.logger?.warn?.("v4 guarded draft cleanup failed", { sessionId, closeError });
        }
        throw error;
      }
      host.logger?.warn?.("v4 createSession config apply failed; session keeps runtime defaults", {
        error: error instanceof Error ? error.message : String(error),
        sessionId,
      });
    }
  }
  let firstInput:
    | {
        delivery: "startNow" | "queue" | "guide";
        inputId: string;
        messageId?: string;
      }
    | undefined;
  if (payload.firstInput) {
    // The attachment command side: firstInput.attachments (AttachmentRef -> TurnAttachment) travels with the first send.
    const record = requireRecord(host, sessionId);
    const admission = commandAdmissionOf(envelope);
    const durableAdmission =
      (await host.admitInputCommand?.(envelope, sessionId, admission)) ?? null;
    try {
      const attachments = await mapAttachmentRefsToTurnAttachments(
        record.app,
        payload.firstInput.attachments,
      );
      const intent = inputIntentMetadata(envelope, {
        text: payload.firstInput.text,
        requestedDelivery: "startNow",
        attachmentRefs: payload.firstInput.attachments,
        ...resolveSubmittedExecutionState(record, payload.firstInput),
        // The first message shares the same source contract as sendText: injected by the Host when an extension builds the session, persisted and projected with the intent.
        ...(payload.firstInput.source ? { source: payload.firstInput.source } : {}),
      });
      const started = await startPromptTurn(host, record, {
        content: payload.firstInput.text,
        inputId: envelope.commandId,
        intent,
        ...(attachments ? { attachments } : {}),
      });
      firstInput = {
        delivery: started.admission.kind === "queued" ? "queue" : "startNow",
        inputId: envelope.commandId,
        ...(started.messageId ? { messageId: started.messageId } : {}),
      };
    } catch (error) {
      if (durableAdmission) {
        try {
          await host.cancelInputCommand?.(
            sessionId,
            admission.queueItemId,
            "fault.command.inputRejected",
          );
        } catch (cancelError) {
          // A cancel-ledger failure must not override the real first-send failure; otherwise the client gets the wrong failure reason,
          // while admission can still close as discarded on a restart query, never misjudged as success.
          host.logger?.warn?.("v4 createSession first input cancellation failed", {
            cancelError: cancelError instanceof Error ? cancelError.message : String(cancelError),
            inputError: error instanceof Error ? error.message : String(error),
            queueItemId: admission.queueItemId,
            sessionId,
          });
        }
      }
      throw error;
    }
  }
  return { type: "createSession", sessionId, ...(firstInput ? { input: firstInput } : {}) };
}

/**
 * renameSession: an explicit user rename -> core runtime.setCustomSessionTitle.
 * - The stickiness of titleSource=custom (auto title generation is short-circuited by custom_title from then on) is guaranteed by core
 *   (core/src/runtime/methods/session-title.ts); the handler does not re-implement it.
 * - traceContext passes through the session root traceContext (record narrow-view field): the rename belongs to the task chain
 *   of that session; no new trace is started (observability discipline).
 * - No legacy broadcast: core emits SessionTitleUpdated, closed through the gateway projection,
 *   and v4 consumers sense the title change from it.
 */
async function renameSession(
  host: V4CommandCoreHost,
  envelope: CommandEnvelope,
): Promise<CommandResult | undefined> {
  const payload = envelope.payload as CommandPayloadMap["renameSession"];
  const record = requireRecord(host, envelope.sessionId);
  // Note: the method must be called through runtime (no destructuring; the implementation depends on this binding, see the mounting in methods/index.ts).
  await record.app.runtime.setCustomSessionTitle({
    title: payload.title,
    traceContext: record.traceContext,
  });
  return undefined;
}

/** The CLI persists the soft delete first, then closes the running instance; the body is kept, and later cold seeds do not revive the session. */
async function deleteSession(
  host: V4CommandCoreHost,
  envelope: CommandEnvelope,
): Promise<CommandResult | undefined> {
  const record = requireRecord(host, envelope.sessionId);
  if (!host.deleteSession) {
    // Closing must not silently degrade: a missing hook means incomplete binder wiring, fail directly (ACK failed).
    throw new Error("v4 deleteSession requires host.deleteSession capability");
  }
  await host.deleteSession(record.app.sessionId);
  return undefined;
}

async function discardSharedContext(
  host: V4CommandCoreHost,
  envelope: CommandEnvelope,
): Promise<CommandResult | undefined> {
  const payload = envelope.payload as CommandPayloadMap["discardSharedContext"];
  const sessionId = envelope.sessionId;
  if (!sessionId || !host.discardSharedContext) {
    throw new Error("v4 discardSharedContext requires a session-scoped storage capability");
  }
  const updated = await host.discardSharedContext(sessionId, payload.contextId);
  if (!updated)
    throw new V4InputAdmissionRejectedError(
      "fault.command.inputRejected",
      "shared context is not pending",
    );
  return undefined;
}

export const sessionMgmtHandlers = {
  createSession,
  renameSession,
  deleteSession,
  discardSharedContext,
};
