/**
 * bot-topic-history-attachment module manifest (architecture-governance managed module).
 * Layer: app. When changing requires, update architecture-policy.yaml in sync (the checker validates the two match).
 */
export const botTopicHistoryAttachmentModule = {
  id: "bot-topic-history-attachment",
  requires: ["shared"],
  provides: ["bot-topic-history-attachment"],
  publicEntrypoints: ["../topicHistoryAttachment.ts", "contract.ts"],
} as const;
