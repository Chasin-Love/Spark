import type { BotTopicHistoryBatch, SparkPromptFileAttachment } from "@spark/shared";

/**
 * Write one topic increment as a text/plain attachment sent with the user message; return undefined when there is no message and no gap.
 * Each entry of the resource index (A1, A2...) at the attachment's end is a ReadTopicResource input object. Pure function, no IO.
 */
export type CreateTopicHistoryAttachment = (
  batch: BotTopicHistoryBatch,
  inputId: string,
  title: string,
) => SparkPromptFileAttachment | undefined;
