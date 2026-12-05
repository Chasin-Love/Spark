import { createTopicHistoryAttachment } from "#src/bots/topicHistoryAttachment.js";
import type { CreateTopicHistoryAttachment } from "#src/bots/topic-history-attachment/contract.js";

/** The caller depends only on the attachment result and never parses the body format. */
export const exampleCreateTopicHistoryAttachment: CreateTopicHistoryAttachment =
  createTopicHistoryAttachment;
