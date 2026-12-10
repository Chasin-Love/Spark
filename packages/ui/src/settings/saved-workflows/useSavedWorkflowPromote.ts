// Initiation orchestration of "Promote to global".
//
// Project tier -> global tier is not moving a file: most project workflows reference this repo's paths / commands / conventions, and moving them byte for byte yields a
// global definition that necessarily breaks in other projects. This step is a model **summary**: the GUI creates a new session in that project, and the first user
// message is the summary prompt (`createSession.firstInput`, sent automatically), and the model reads the file, extracts parameters, and saves a copy through SaveWorkflow
// (`scope: "global"`); the source file is untouched, and the confirmation window still runs.
//
// Why it does not go through `onCreateViaChat` of "Revise / Create via chat": that path only prefills the composer draft and does not send,
// while here the user clicked an action and should not have to press send again. Why it does not go through the direct launcher: it sends a
// startSavedWorkflow command (running a workflow), while what must be sent here is an ordinary user input. A create carrying firstInput
// is either accepted as a whole or rejected, with no intermediate state of "session created, message not sent", so no take-back logic is needed.
import { useCallback, useRef, useState } from "react";
import { createCommandEnvelope } from "@/v4/commandFactory.js";
import type { WorkspaceConnectionAgentService } from "@/v4/workspaceConnectionRegistry.js";
import { logger } from "@/logger.js";
import { buildSavedWorkflowPromotePrompt } from "@/settings/saved-workflows/savedWorkflowLaunchPrompt.js";
import {
  acquireLaunchLease,
  launchWorkspaceId,
  type SavedWorkflowLaunchTarget,
} from "@/settings/saved-workflows/useSavedWorkflowLauncher.js";

/** The project tier being promoted: its name and path go into the prompt (the model reads the file itself), and the locale selects the English or Chinese text. */
interface SavedWorkflowPromoteRequest {
  name: string;
  path: string;
  locale: string;
}

type SavedWorkflowPromoteResult =
  | { ok: true; sessionId: string }
  | {
      ok: false;
      /** The raw fault code / ACK state; used for logs and the toast fallback text. */
      code: string;
      /** The human-readable server reason (shown first when present). */
      message?: string;
    };

interface UseSavedWorkflowPromoteResult {
  promote: (
    target: SavedWorkflowLaunchTarget,
    request: SavedWorkflowPromoteRequest,
  ) => Promise<SavedWorkflowPromoteResult>;
  /** Initiating: the card / detail menu is disabled, to prevent repeated clicks. */
  pending: boolean;
}

/**
 * The carrier `agentService` = the agent service resolved for that project (the project group already has it); `onNavigate` switches to the new session after
 * accepted (shared with direct launch through `onNavigateToLaunchedRun`). The runtime default model / mode is used, and the composer
 * draft config is not reused - the same trade-off as direct launch.
 */
export function useSavedWorkflowPromote(params: {
  agentService: WorkspaceConnectionAgentService;
  onNavigate?: (target: SavedWorkflowLaunchTarget, sessionId: string) => void;
}): UseSavedWorkflowPromoteResult {
  const { agentService, onNavigate } = params;
  const [pending, setPending] = useState(false);
  // Synchronous source of truth to prevent re-entry within the same frame (setPending is asynchronous, and state alone cannot block a double click).
  const pendingRef = useRef(false);

  const promote = useCallback(
    async (
      target: SavedWorkflowLaunchTarget,
      request: SavedWorkflowPromoteRequest,
    ): Promise<SavedWorkflowPromoteResult> => {
      if (pendingRef.current) {
        return { ok: false, code: "promote_in_flight" };
      }
      pendingRef.current = true;
      setPending(true);
      const lease = acquireLaunchLease(target, agentService);
      try {
        const ack = await lease.transport.sendCommand(
          createCommandEnvelope({
            type: "createSession",
            payload: {
              workspaceId: launchWorkspaceId(target),
              firstInput: { text: buildSavedWorkflowPromotePrompt(request) },
            },
            sessionId: null,
          }),
          { projectId: target.projectId },
        );
        if (ack.status !== "accepted" || ack.result?.type !== "createSession") {
          logger.warn("[saved-workflow-promote] createSession(firstInput) was rejected", {
            workspacePath: target.workspacePath,
            name: request.name,
            status: ack.status,
            reasonCode: ack.reasonCode ?? null,
          });
          return {
            ok: false,
            code: ack.reasonCode ?? ack.status,
            ...(ack.message ? { message: ack.message } : {}),
          };
        }
        onNavigate?.(target, ack.result.sessionId);
        return { ok: true, sessionId: ack.result.sessionId };
      } catch (thrown) {
        return {
          ok: false,
          code: "exception",
          message: thrown instanceof Error ? thrown.message : String(thrown),
        };
      } finally {
        lease.release();
        pendingRef.current = false;
        setPending(false);
      }
    },
    [agentService, onNavigate],
  );

  return { promote, pending };
}
