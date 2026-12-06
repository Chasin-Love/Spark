// v124 (idea 5): the conversation side of "restore files and chat". A per-step file
// restore undoes the actions after one checkpoint; the matching chat rollback truncates
// everything after that checkpoint's message, so the anchor is the NEXT active message.
// Own code; warn never block: no anchor means the chat stays as it is, never an error.

import type { CheckpointCreatedPayload, MessageId } from "../deps.js";

/**
 * The truncation anchor for a per-step restore: the active message right after the
 * anchor checkpoint's message. rewindConversationToMessage removes the anchor and
 * everything after it, so anchoring on the next message keeps the restored step's
 * message as the last one. Undefined when the checkpoint is unknown or its message
 * is already the last one (nothing to roll back).
 */
export function conversationRewindAnchorAfterCheckpoint(
  checkpoints: readonly CheckpointCreatedPayload[],
  orderedMessageIds: readonly string[],
  afterCheckpointId: string,
): MessageId | undefined {
  const checkpoint = checkpoints.find(
    (candidate) => candidate.checkpointId === afterCheckpointId,
  );
  if (!checkpoint) return undefined;
  const messageId = String(checkpoint.messageId);
  const index = orderedMessageIds.indexOf(messageId);
  if (index < 0 || index + 1 >= orderedMessageIds.length) return undefined;
  return orderedMessageIds[index + 1] as MessageId;
}

/**
 * v126: the text to re-show after a files-and-chat restore. Only a user anchor makes sense to
 * re-propose (run / edit / skip); assistant or tool anchors return undefined and no card shows.
 * Joins the anchor message's text parts in order; empty text means no card.
 */
export function rewoundUserPromptFromMessages(
  messages: readonly {
    info: { id: unknown; role?: string };
    parts: readonly { type: string; text?: string }[];
  }[],
  anchorMessageId: string,
): string | undefined {
  const anchor = messages.find((message) => String(message.info.id) === anchorMessageId);
  if (!anchor || anchor.info.role !== "user") return undefined;
  const text = anchor.parts
    .filter((part) => part.type === "text" && typeof part.text === "string")
    .map((part) => part.text!)
    .join("\n")
    .trim();
  return text.length > 0 ? text : undefined;
}
