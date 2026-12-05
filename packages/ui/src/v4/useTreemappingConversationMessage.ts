// The data source of TreemappingPane is the v4 conversation projection rows.
// Treemapping consumes only "the toolCalls of one assistant output turn + whether it is still streaming", and here the
// ToolCallRows of the last assistant turn in the snapshot rows are adapted back to the old TaskChatMessage shape,
// reusing the existing parsing rules of treemappingActivity, without reviving zcodeChatMessages.
//
// TreemappingPane hangs in the side pane (outside V4ConversationProvider), so it holds its own
// SessionDataLayer; the pane is currently hidden from the sidebar by default (workspaceSidePane sanitize filters out the
// treemapping tab), and this subscription is established only when the pane is really mounted.
import { useEffect, useMemo, useState } from "react";
import type { ConversationRow, ToolCallRow } from "@spark/shared/zcode-protocol-v4";
import type { TaskChatMessage } from "@/lib/taskChatMessageTypes.js";
import { useServices } from "@/hooks/useServices.js";
import { createAgentConversationTransport } from "@/v4/agentConversationTransport.js";
import { SessionDataLayer, type SessionLease } from "@/v4/sessionDataLayer.js";
import { useConversationProjection } from "@/v4/useConversationProjection.js";
import { toolCallRowToLegacyNode } from "@/v4/toolCallRowAdapter.js";

const ASSISTANT_TURN_ROW_KINDS = new Set<ConversationRow["kind"]>([
  "assistantText",
  "reasoning",
  "toolCall",
  "subagent",
]);

/** Pick the last assistant turn from the rows window, and adapt it to the old TaskChatMessage shape. */
export function buildTreemappingMessageFromRows(
  rows: readonly ConversationRow[],
): TaskChatMessage | null {
  let lastAssistantTurnId: string | null = null;
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]!;
    if (ASSISTANT_TURN_ROW_KINDS.has(row.kind)) {
      lastAssistantTurnId = row.turnId;
      break;
    }
  }
  if (lastAssistantTurnId === null) {
    return null;
  }

  const turnRows = rows.filter((row) => row.turnId === lastAssistantTurnId);
  const toolCallRows = turnRows.filter(
    (row): row is ToolCallRow => row.kind === "toolCall",
  );
  const streaming = turnRows.some(
    (row) =>
      ((row.kind === "assistantText" || row.kind === "reasoning") &&
        row.state === "streaming") ||
      (row.kind === "toolCall" &&
        (row.status === "inputStreaming" || row.status === "running")),
  );

  return {
    id: `v4-turn-${lastAssistantTurnId}`,
    role: "assistant",
    content: "",
    timestamp: 0,
    streaming: streaming || undefined,
    toolCalls: toolCallRows.map((row) => toolCallRowToLegacyNode(row).toolCall),
  };
}

/**
 * Subscribe to the v4 conversation projection of the given session, returning the synthesized assistant message that Treemapping needs.
 * When sessionId is empty it does not subscribe, and returns null.
 */
export function useTreemappingConversationMessage(params: {
  sessionId: string | null;
  workspacePath: string;
  workspaceIdentity?: string;
}): TaskChatMessage | null {
  const { sessionId, workspacePath, workspaceIdentity } = params;
  const { sparkAgentService } = useServices();
  const layer = useMemo(
    () =>
      new SessionDataLayer({
        transport: createAgentConversationTransport(sparkAgentService, {
          workspacePath,
          workspaceIdentity,
        }),
      }),
    [sparkAgentService, workspacePath, workspaceIdentity],
  );
  useEffect(() => {
    return () => layer.dispose();
  }, [layer]);

  const [lease, setLease] = useState<SessionLease | null>(null);
  useEffect(() => {
    if (!sessionId) {
      setLease(null);
      return;
    }
    const nextLease = layer.acquire(sessionId);
    setLease(nextLease);
    return () => {
      nextLease.release();
    };
  }, [layer, sessionId]);

  const state = useConversationProjection(lease);
  const rows = state.snapshot?.rows.window;
  return useMemo(
    () => (rows ? buildTreemappingMessageFromRows(rows) : null),
    [rows],
  );
}
