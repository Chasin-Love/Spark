/**
 * Business telemetry for edit-and-resend / session rollback / file-only undo (docs/monitoring/conversation-telemetry-v4.md
 * "edit-and-resend and rollback"). It outputs only low-cardinality enums, counts and command IDs, without body text, paths or error raw text.
 */

export const CONVERSATION_REWIND_EVENT = "conversation_rewind";

export type ConversationRewindAction = "edit_resend" | "file_only";

/** Reads only the row fields telemetry needs; a structural type avoids depending on the full V4 row union. */
export interface ConversationRewindRowLike {
  kind: string;
  rowId: number;
  turnId: string;
  sourceCommandId?: string;
  state?: string;
  fileChanges?: { files: number };
}

/** The state of the rolled-back turn before the command was sent; it must be taken before dispatch, since after the ACK the rows have been truncated. */
export interface ConversationRewindTarget {
  targetMessageId: string;
  targetTurnState: string;
  targetTurnFiles: string;
  discardedTurns: number;
}

const TURN_STATES = new Set(["running", "completedSuccess", "completedInterrupted", "failed"]);

const EDIT_BLOCKED_REASONS: Readonly<Record<string, string>> = {
  "guard.workspaceRewindUnsafeFiles": "unsafe_files",
  "guard.workspaceRewindIgnoredFiles": "ignored_files",
  "guard.workspaceRewindUnavailable": "unavailable",
  "guard.workspaceRewindApplyConflict": "apply_conflict",
};

const ACK_STATUSES = new Set(["accepted", "duplicate", "rejected", "stale", "failed", "noop"]);

export function resolveConversationRewindTarget(
  rows: readonly ConversationRewindRowLike[],
  targetRowId: number,
): ConversationRewindTarget {
  const turnId = rows.find((row) => row.rowId === targetRowId)?.turnId;
  const header =
    turnId === undefined
      ? undefined
      : rows.find((row) => row.kind === "turnHeader" && row.turnId === turnId);
  if (!header) {
    return {
      targetMessageId: "",
      targetTurnState: "unknown",
      targetTurnFiles: "",
      discardedTurns: 0,
    };
  }
  const files = header.fileChanges?.files;
  return {
    targetMessageId: header.sourceCommandId ?? "",
    targetTurnState: header.state && TURN_STATES.has(header.state) ? header.state : "unknown",
    targetTurnFiles:
      typeof files === "number" && Number.isInteger(files) && files >= 0 ? String(files) : "",
    // An edit truncates the target turn and all turns after it (background results, goal continuation turns).
    discardedTurns: rows.filter((row) => row.kind === "turnHeader" && row.rowId >= header.rowId)
      .length,
  };
}

export interface ConversationRewindAckLike {
  status: string;
  result?: {
    type: string;
    disposition?: string;
    reasonCode?: string;
    applied?: boolean;
    preview?: { safeFiles: readonly unknown[] };
  };
}

function rewindOutcome(
  action: ConversationRewindAction,
  ack: ConversationRewindAckLike,
): { result: "accepted" | "blocked" | "rejected"; blockedReason: string; restoredFiles: string } {
  if (ack.status !== "accepted" && ack.status !== "duplicate") {
    return { result: "rejected", blockedReason: "", restoredFiles: "" };
  }
  const result = ack.result;
  if (action === "edit_resend") {
    if (result?.type === "editUserQuery" && result.disposition === "blocked") {
      return {
        result: "blocked",
        blockedReason: EDIT_BLOCKED_REASONS[result.reasonCode ?? ""] ?? "other",
        restoredFiles: "",
      };
    }
    return { result: "accepted", blockedReason: "", restoredFiles: "" };
  }
  // ACK accepted only means the command was taken; applied=false means the file state has changed and nothing was really undone.
  if (result?.type === "applyFileRewind" && result.applied === true) {
    return {
      result: "accepted",
      blockedReason: "",
      restoredFiles: String(result.preview?.safeFiles.length ?? 0),
    };
  }
  return { result: "blocked", blockedReason: "not_applied", restoredFiles: "" };
}

export function buildConversationRewindTelemetryEvent(input: {
  action: ConversationRewindAction;
  sessionId: string;
  /** The command ID of this editUserQuery / applyFileRewind; for an edit-and-resend it is the message_id of the new turn. */
  commandId: string;
  target: ConversationRewindTarget;
  workspaceMode?: "preserve" | "rewind";
  ack: ConversationRewindAckLike;
}): {
  elementName: typeof CONVERSATION_REWIND_EVENT;
  eventRegion: "chat";
  eventType: "result";
  eventExtraDetail: Record<string, string>;
  talkId: string;
  messageId: string;
} {
  const outcome = rewindOutcome(input.action, input.ack);
  const isEdit = input.action === "edit_resend";
  return {
    elementName: CONVERSATION_REWIND_EVENT,
    eventRegion: "chat",
    eventType: "result",
    talkId: input.sessionId,
    messageId: input.commandId,
    eventExtraDetail: {
      action: input.action,
      workspace_mode: isEdit ? (input.workspaceMode ?? "preserve") : "",
      result: outcome.result,
      ack_status: ACK_STATUSES.has(input.ack.status) ? input.ack.status : "other",
      blocked_reason: outcome.blockedReason,
      target_message_id: input.target.targetMessageId,
      target_turn_state: input.target.targetTurnState,
      target_turn_files: input.target.targetTurnFiles,
      discarded_turns: isEdit ? String(input.target.discardedTurns) : "",
      restored_files: outcome.restoredFiles,
    },
  };
}
