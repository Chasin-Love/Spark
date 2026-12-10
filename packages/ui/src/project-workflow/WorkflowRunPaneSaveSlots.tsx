// Wiring of "Save / Run again" on the run side panel status header (docs/dynamic-workflow/transcript-and-notifications.md
// 「Saving the run, and running it again」）。
//
// Shares the same controller as the completion card (mounted via `WorkflowRunSaveSlotsBoundary`), so the same run says
// the same thing in both places; the side panel adds only two things: candidates are built from the **parent session's** row window, and that user message is also sent into the parent session.
// This only builds the host descriptor and does not call the slot hook directly: the controller needs to look up the agent, and a host without a service context should not mount it.
// Split out of WorkflowRunSidePane.tsx (the max-lines 400-line gate).
import { useCallback, useMemo, type ReactNode } from "react";
import type { ConversationRow, WorkflowRunState } from "@spark/shared/forge-protocol-v4";
import {
  WorkflowRunSaveSlotsBoundary,
  type WorkflowRunSaveSlots,
  type WorkflowRunSaveSlotsHost,
} from "@/project-workflow/WorkflowRunSaveControls.js";
import type { WorkflowRunSidePaneTab } from "@/lib/workspaceSidePane.js";
import { logger } from "@/logger.js";
import { createCommandEnvelope } from "@/v4/commandFactory.js";
import { buildWorkflowSaveCandidatesByRunId } from "@/v4/workflowRunCardJoin.js";
import { useDynamicWorkflowAvailability } from "@/hooks/useDynamicWorkflowAvailability.js";
import { useV4Conversation } from "@/v4/V4ConversationContext.js";

interface WorkflowRunPaneSaveParams {
  /** The parent session's row window: SaveWorkflow candidates that claimed this run in the transcript are read from here. */
  rows: readonly ConversationRow[] | undefined;
  run: WorkflowRunState | undefined;
  tab: WorkflowRunSidePaneTab;
}

/** The two slots of the side panel status header: build the host descriptor, then mount the controller through the service boundary (hands over null when there is no service context). */
export function WorkflowRunPaneSaveSlots({
  children,
  ...params
}: WorkflowRunPaneSaveParams & {
  children: (slots: WorkflowRunSaveSlots | null) => ReactNode;
}) {
  const host = useWorkflowRunPaneSaveHost(params);
  return <WorkflowRunSaveSlotsBoundary host={host}>{children}</WorkflowRunSaveSlotsBoundary>;
}

function useWorkflowRunPaneSaveHost(params: WorkflowRunPaneSaveParams): WorkflowRunSaveSlotsHost {
  const { rows, run, tab } = params;
  // The gray-release gate (docs/dynamic-workflow/launch.md "Gray release") is the same one as Resume; the command goes through the session connection
  // where the side panel lives (the same sendCommand as Stop / Resume).
  const { enabled } = useDynamicWorkflowAvailability();
  const { sendCommand } = useV4Conversation();
  const candidates = useMemo(
    () => buildWorkflowSaveCandidatesByRunId(rows).get(tab.runId),
    [rows, tab.runId],
  );
  const sendLead = useCallback(
    async (text: string) => {
      // Send into the **parent session**: this run is one thing in that conversation, and distilling and saving this round should also land there.
      const ack = await sendCommand(
        createCommandEnvelope({
          type: "sendText",
          payload: { text },
          sessionId: tab.parentSessionId,
        }),
      );
      if (ack.status !== "accepted") {
        logger.warn("[workflow-run] The message handing the save-and-distill request to Spark was rejected", {
          reasonCode: ack.reasonCode ?? null,
          runId: tab.runId,
          status: ack.status,
        });
        // Throw back to the popover: it uses this to stay where it is and make the button clickable again, rather than pretending it has already been handed off.
        throw new Error(ack.reasonCode ?? ack.status);
      }
    },
    [sendCommand, tab.parentSessionId, tab.runId],
  );
  return {
    sessionId: tab.parentSessionId,
    workspacePath: tab.workspacePath,
    ...(tab.workspaceIdentity === undefined ? {} : { workspaceIdentity: tab.workspaceIdentity }),
    ...(tab.remoteSessionId === undefined ? {} : { remoteSessionId: tab.remoteSessionId }),
    runId: tab.runId,
    // The name takes the display name frozen on the tab: when the projection is absent (the run was evicted / cold start) it is the only remaining source.
    ...(tab.workflowName?.trim() ? { runName: tab.workflowName.trim() } : {}),
    ...(candidates === undefined ? {} : { candidates }),
    // The verb is given only to completed runs - "Save" says "what this finished run produced is worth keeping", and a run still going has no such
    // conclusion to draw. The chip is not affected by this gate: it says whether that file exists on disk.
    canSave: enabled && run?.status === "completed",
    sendLead,
    // All buttons on the side panel status header carry a word (Configure / Resume / Stop), and this one does too.
    verbWord: "never",
  };
}
