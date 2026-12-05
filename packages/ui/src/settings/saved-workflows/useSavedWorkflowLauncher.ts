// Direct-launch orchestration of the hub's "Run".
// No longer synthesize conversation text: create an empty session in the target project -> send it a startSavedWorkflow command ->
// if accepted navigate to the new session (the launch card is already at the top); if rejected / thrown delete the empty session and return the error to the caller
// (inline in the argument window / toast), and the user stays in the hub. "Failure happens before the session exists" (invariant 2): when createSession
// is rejected, no start is sent and no session is left; when start is rejected, deleteSession immediately takes back the empty session just created.
import { useCallback, useRef, useState } from "react";
import {
  SAVED_WORKFLOW_START_REJECTED_FAULT_PREFIX,
  savedWorkflowStartRejectionReasonSchema,
  type CommandAck,
  type SavedWorkflowStartRejectionReason,
} from "@spark/shared/zcode-protocol-v4";
import { createCommandEnvelope } from "@/v4/commandFactory.js";
import {
  acquireWorkspaceConnection,
  type WorkspaceConnectionAgentService,
} from "@/v4/workspaceConnectionRegistry.js";
import { logger } from "@/logger.js";

/** Target project coordinates (the project the workflow belongs to, never the active project; invariant 7); remoteSessionId decides the connection endpoint. */
export interface SavedWorkflowLaunchTarget {
  projectId?: string | null;
  hostId?: string;
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string;
}

/** Launch request: name is guaranteed by the resolution result (invariant 6), scope directs the lookup, and args have been collected by the argument window. */
interface SavedWorkflowLaunchRequest {
  name: string;
  scope: "project" | "global";
  args: Record<string, unknown>;
}

/** Error reason = rejection vocabulary ∪ capability absent ∪ fallback; maps directly to the i18n key `workflows.hub.launch.error.<reason>`. */
export type SavedWorkflowLaunchErrorReason =
  | SavedWorkflowStartRejectionReason
  | "unsupported"
  | "generic";

export interface SavedWorkflowLaunchError {
  reason: SavedWorkflowLaunchErrorReason;
  /** The raw fault code / ACK state; used only for logs and troubleshooting, not shown directly. */
  code: string;
  /** The human-readable server reason (already bounded-truncated after compile diagnostics are merged); when present it is shown in an inline mono block. */
  message?: string;
}

type SavedWorkflowLaunchResult =
  | { ok: true; sessionId: string; runId: string; toolCallId: string }
  | { ok: false; error: SavedWorkflowLaunchError };

interface UseSavedWorkflowLauncherResult {
  launch: (
    target: SavedWorkflowLaunchTarget,
    request: SavedWorkflowLaunchRequest,
  ) => Promise<SavedWorkflowLaunchResult>;
  /** Launching: the argument window main button is loading + disabled, to prevent repeated clicks. */
  pending: boolean;
  /** The latest launch failure (cleared on success / before a new launch). */
  error: SavedWorkflowLaunchError | null;
  clearError: () => void;
}

// The fault code the v4 handler returns when the capability is absent (no dwf port) (interaction-background.ts).
const CAPABILITY_UNSUPPORTED_FAULT = "fault.command.capabilityUnsupported";

/** The workspaceId of createSession matches the conversation connection rule: identity first, otherwise the path. */
export function launchWorkspaceId(target: SavedWorkflowLaunchTarget): string {
  return target.workspaceIdentity?.trim() || target.workspacePath;
}

/**
 * Get the connection lease by target project (remoteSessionId decides the endpoint). Shared by the direct launcher and "Promote to global"
 * (useSavedWorkflowPromote): both create a session in the target project, only the first command differs.
 */
export function acquireLaunchLease(
  target: SavedWorkflowLaunchTarget,
  agentService: WorkspaceConnectionAgentService,
) {
  return acquireWorkspaceConnection(
    {
      workspacePath: target.workspacePath,
      ...(target.workspaceIdentity ? { workspaceIdentity: target.workspaceIdentity } : {}),
      ...(target.remoteSessionId ? { remoteSessionId: target.remoteSessionId } : {}),
    },
    agentService,
  );
}

/** Map a rejected ACK to a structured error: capability absent -> unsupported; rejection vocabulary -> the corresponding reason; the rest -> generic. */
function mapLaunchError(ack: CommandAck): SavedWorkflowLaunchError {
  const code = ack.reasonCode ?? ack.status;
  const message = ack.message;
  if (ack.reasonCode === CAPABILITY_UNSUPPORTED_FAULT) {
    return { reason: "unsupported", code, ...(message ? { message } : {}) };
  }
  if (ack.reasonCode?.startsWith(SAVED_WORKFLOW_START_REJECTED_FAULT_PREFIX)) {
    const suffix = ack.reasonCode.slice(SAVED_WORKFLOW_START_REJECTED_FAULT_PREFIX.length);
    const parsed = savedWorkflowStartRejectionReasonSchema.safeParse(suffix);
    if (parsed.success) return { reason: parsed.data, code, ...(message ? { message } : {}) };
  }
  // An unknown fault / one outside the rejection vocabulary (including new codes met by an old client) is shown as a generic error.
  return { reason: "generic", code, ...(message ? { message } : {}) };
}

/**
 * Hub launcher hook. The carrier `agentService` is resolved by the calling group (project group = the resolved service of the target project;
 * global group = the local base service, with the target = the local project selected in "Run in"). `onNavigate` switches to the new session after
 * accepted (a mirror of `handleSelectTaskInChat`, including `showChatMainView`).
 */
export function useSavedWorkflowLauncher(params: {
  agentService: WorkspaceConnectionAgentService;
  onNavigate?: (target: SavedWorkflowLaunchTarget, sessionId: string) => void;
}): UseSavedWorkflowLauncherResult {
  const { agentService, onNavigate } = params;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<SavedWorkflowLaunchError | null>(null);
  // Synchronous source of truth for pending: prevents repeated triggering within the same frame (setPending is asynchronous, and state alone cannot block it).
  const pendingRef = useRef(false);

  const clearError = useCallback(() => setError(null), []);

  const launch = useCallback(
    async (
      target: SavedWorkflowLaunchTarget,
      request: SavedWorkflowLaunchRequest,
    ): Promise<SavedWorkflowLaunchResult> => {
      if (pendingRef.current) {
        return { ok: false, error: { reason: "generic", code: "launch_in_flight" } };
      }
      pendingRef.current = true;
      setPending(true);
      setError(null);

      const workspaceId = launchWorkspaceId(target);
      const lease = acquireLaunchLease(target, agentService);

      const deleteCreatedSession = (sessionId: string) => {
        void lease.transport
          .sendCommand(createCommandEnvelope({ type: "deleteSession", payload: {}, sessionId }))
          .then((ack) => {
            if (ack.status !== "accepted" && ack.status !== "noop") {
              logger.warn("[saved-workflow-launch] Reclaiming the empty session was rejected", {
                sessionId,
                status: ack.status,
                reasonCode: ack.reasonCode ?? null,
              });
            }
          })
          .catch(() => {
            // A failed cleanup is harmless: the in-memory session disappears when the CLI exits, and it will not appear in the transcript either (no rows at all).
          });
      };

      let createdSessionId: string | null = null;
      try {
        // (1) Empty session: no firstInput, no config, using the runtime default model / mode (the composer draft config is not reused).
        const createAck = await lease.transport.sendCommand(
          createCommandEnvelope({
            type: "createSession",
            payload: { workspaceId },
            sessionId: null,
          }),
          { projectId: target.projectId },
        );
        if (createAck.status !== "accepted" || createAck.result?.type !== "createSession") {
          // The session was not created: no start is sent, no session is left, generic error.
          logger.warn("[saved-workflow-launch] createSession was rejected", {
            workspaceId,
            status: createAck.status,
            reasonCode: createAck.reasonCode ?? null,
          });
          const err: SavedWorkflowLaunchError = {
            reason: "generic",
            code: createAck.reasonCode ?? createAck.status,
            ...(createAck.message ? { message: createAck.message } : {}),
          };
          setError(err);
          return { ok: false, error: err };
        }
        createdSessionId = createAck.result.sessionId;

        // (2) startSavedWorkflow: name / scope directed lookup + arguments; with no arguments the args key is not carried.
        const startAck = await lease.transport.sendCommand(
          createCommandEnvelope({
            type: "startSavedWorkflow",
            payload: {
              name: request.name,
              scope: request.scope,
              ...(Object.keys(request.args).length > 0 ? { args: request.args } : {}),
            },
            sessionId: createdSessionId,
          }),
        );
        if (startAck.status === "accepted" && startAck.result?.type === "startSavedWorkflow") {
          // accepted: the launch card is already at the top of the new session, switch over to bring it alive (with no navigation carrier it launches silently and does not switch pages).
          onNavigate?.(target, createdSessionId);
          return {
            ok: true,
            sessionId: createdSessionId,
            runId: startAck.result.runId,
            toolCallId: startAck.result.toolCallId,
          };
        }
        // Launch rejected / failed: take back the empty session just created (invariant 2), and return the reason to the argument window / toast.
        deleteCreatedSession(createdSessionId);
        const err = mapLaunchError(startAck);
        setError(err);
        return { ok: false, error: err };
      } catch (thrown) {
        if (createdSessionId) deleteCreatedSession(createdSessionId);
        const err: SavedWorkflowLaunchError = {
          reason: "generic",
          code: "exception",
          message: thrown instanceof Error ? thrown.message : String(thrown),
        };
        setError(err);
        return { ok: false, error: err };
      } finally {
        lease.release();
        pendingRef.current = false;
        setPending(false);
      }
    },
    [agentService, onNavigate],
  );

  return { launch, pending, error, clearError };
}
