import {
  createMessageId,
  createModelId,
  createModelProviderId,
  createPartId,
  modelMessageContentToText,
  traceContextToLogContext,
  type MessageId,
  type MessageProjectionAnchor,
  type MessageWithParts,
  type Model,
  type TraceContext,
} from "@spark/contracts";
import {
  INTERRUPT_MARKER_SOURCE,
  OUTPUT_TOKEN_CONTINUATION_SOURCE,
  isRuntimeAttachmentEntry,
  type RuntimeMessageEntry,
  type RuntimeMessageMetadata,
} from "../../agent/message-history.js";
import type { AgentRuntimeInternal } from "../internal.js";

/** The hidden record of ordinary user text: the body is the message text itself, not a system-reminder attachment.*/
const PLAIN_TEXT_REMINDER_SOURCES: ReadonlySet<string> = new Set([
  INTERRUPT_MARKER_SOURCE,
  OUTPUT_TOKEN_CONTINUATION_SOURCE,
]);

/**
 * Ordinary collection and compact share hidden-reminder persistence; the body and the runtime metadata go into the same text part.
 * Returns a timestamped entry: the row's time.created equals the entry time, the caller commits this copy, and cold recovery reads back the same entry as live.
 */
export async function persistRuntimeReminderMessage<T extends RuntimeMessageEntry>(
  this: AgentRuntimeInternal,
  entry: T,
  traceContext: TraceContext,
  options: RuntimeReminderMessageOptions = {},
): Promise<T> {
  const timed: T =
    entry.time === undefined ? { ...entry, time: options.created ?? this.now().getTime() } : entry;
  if (!this.sessionStore) return timed;
  const record = buildRuntimeReminderMessage(this, timed, options);
  if (!record) return timed;
  try {
    await this.persistMessage(record.info, traceContext);
    for (const part of record.parts) await this.persistPart(part, traceContext);
    return timed;
  } catch (error) {
    await removeRuntimePersistenceMessagesBestEffort.call(this, [record.info.id], traceContext);
    throw error;
  }
}

interface RuntimeReminderMessageOptions {
  created?: number;
  model?: Model;
  anchor?: MessageProjectionAnchor;
}

/** Only builds the hidden-reminder record, does not write it; compact uses this to hand the whole group of records to one transaction.*/
export function buildRuntimeReminderMessage(
  runtime: AgentRuntimeInternal,
  entry: RuntimeMessageEntry,
  options: RuntimeReminderMessageOptions = {},
): MessageWithParts | undefined {
  if (!entry.metadata) return;
  // The interruption marker and Continue are ordinary user text, not system-reminder attachments; the body takes the message text.
  const content = isRuntimeAttachmentEntry(entry)
    ? entry.content
    : entry.metadata.toolSearchAnnouncement ||
        PLAIN_TEXT_REMINDER_SOURCES.has(entry.metadata.source)
      ? modelMessageContentToText(entry.message.content)
      : undefined;
  if (content === undefined) return;

  // When the entry already carries a time, the row uses the same time, so cold recovery reads back the same entry time as live.
  const created = options.created ?? entry.time ?? Date.now();
  const messageID = createMessageId();
  return {
    info: {
      id: messageID,
      sessionID: runtime.sessionId,
      role: "user",
      time: { created },
      agent: runtime.config.agentName ?? "spark-agent",
      metadata: reminderPartMetadata(entry.metadata),
      modelSelection: resolvePersistedReminderModel(runtime, options.model),
      ...(options.anchor ? { anchor: options.anchor } : {}),
      semantics: {
        origin: "agent_runtime",
        kind: "system_reminder",
        source: entry.metadata.source,
        uiVisibility: "hidden",
        providerVisibility: "visible",
        transcriptVisibility: "hidden",
      },
      synthetic: true,
      // The tool list and system prompt are written only on the user-input record: hidden reminders are numerous, and storing a copy on each would bloat the database with duplicates.
      visibility: "model-only",
    },
    parts: [
      {
        id: createPartId(),
        sessionID: runtime.sessionId,
        messageID,
        type: "text",
        text: content,
        synthetic: true,
        time: { start: created, end: created },
        metadata: reminderPartMetadata(entry.metadata),
      },
    ],
  };
}

export function resolvePersistedReminderModel(runtime: AgentRuntimeInternal, model?: Model) {
  if (model) return { providerId: model.providerId, modelId: model.modelId };
  const selection = runtime.getSessionModelSelection();
  return selection
    ? {
        providerId: createModelProviderId(selection.providerId),
        modelId: createModelId(selection.modelId),
      }
    : undefined;
}

export async function removeRuntimePersistenceMessagesBestEffort(
  this: AgentRuntimeInternal,
  messageIds: readonly MessageId[],
  traceContext: TraceContext,
): Promise<void> {
  if (!this.sessionStore) return;
  for (const rollbackMessageId of new Set(messageIds)) {
    try {
      await this.sessionStore.removeMessage({
        sessionID: this.sessionId,
        messageID: rollbackMessageId,
      });
    } catch (cleanupError) {
      this.logger?.warn("Runtime message persistence cleanup failed", {
        ...traceContextToLogContext(traceContext),
        errorMessage: cleanupError instanceof Error ? cleanupError.message : String(cleanupError),
        event: "runtime.persistence.cleanup_failed",
        messageId: rollbackMessageId,
        module: "core.runtime",
      });
    }
  }
}

function reminderPartMetadata(runtimeMessage: RuntimeMessageMetadata): Record<string, unknown> {
  return { runtimeMessage, source: runtimeMessage.source, visibility: "model-only" };
}
