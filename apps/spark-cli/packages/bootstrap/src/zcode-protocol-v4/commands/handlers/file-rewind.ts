import type {
  CommandEnvelope,
  CommandPayloadMap,
  CommandResult,
} from "@spark/shared/zcode-protocol-v4";
import type { MessageId, TurnId } from "@spark/contracts";
import { requireRecord } from "../record-access.js";
import type { V4CommandCoreHost } from "../types.js";
import { V4RowTranslationError } from "./fork-edit-retry.js";

async function applyFileRewind(
  host: V4CommandCoreHost,
  envelope: CommandEnvelope,
): Promise<CommandResult | undefined> {
  const payload = envelope.payload as CommandPayloadMap["applyFileRewind"];
  const record = requireRecord(host, envelope.sessionId);
  const resolution = host.resolveRowActionTarget?.(
    record.app.sessionId,
    payload.target,
    "applyFileRewind",
  );
  if (!resolution?.ok) {
    throw new V4RowTranslationError("applyFileRewind", payload.target.rowId);
  }
  const targetMessageIds = (resolution.messageIds ?? []) as MessageId[];
  const targetTurnId = resolution.row.turnId as TurnId;
  // v120: afterCheckpointId restores the workspace to just after one action of the turn;
  // the runtime slices by checkpoint id because event order is authoritative there.
  const afterCheckpointId = payload.afterCheckpointId;
  // v124: rollbackConversation (only with afterCheckpointId) rolls the chat back to the step
  // inside the same atomic commit; a failed chat rewind compensates the files.
  const rollbackConversation = payload.rollbackConversation === true && afterCheckpointId !== undefined;
  const result = await record.app.runtime.applyWorkspaceFileRewind({
    targetMessageIds,
    ...(targetTurnId ? { targetTurnId } : {}),
    ...(afterCheckpointId ? { undoAfterCheckpointId: afterCheckpointId } : {}),
    ...(rollbackConversation ? { rewindConversationAfterCheckpoint: afterCheckpointId } : {}),
  });
  if (rollbackConversation && result.applied) {
    await host.afterLegacyStateMutation?.(record, "session_rewound");
  }
  return {
    type: "applyFileRewind",
    applied: result.applied,
    preview: result.preview,
    response: result.response,
    ...(result.rewoundPrompt ? { rewoundPrompt: result.rewoundPrompt } : {}),
  };
}

export const fileRewindHandlers = { applyFileRewind };
