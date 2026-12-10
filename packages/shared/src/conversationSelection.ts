import { z } from "zod";
export const CONVERSATION_SELECTION_MAX_TEXT_LENGTH = 8_000;
export const CONVERSATION_SELECTION_MAX_COUNT = 8;
export const CONVERSATION_SELECTION_MAX_TOTAL_LENGTH = 16_000;
export const CONVERSATION_SELECTION_MAX_COMMENT_LENGTH = 2_000;
export const CONVERSATION_SELECTION_MAX_AGENT_LENGTH = 200;

export const conversationQuoteSchema = z.object({
  text: z.string().max(CONVERSATION_SELECTION_MAX_TEXT_LENGTH),
  path: z.string().optional(),
  senderName: z.string().optional(),
  senderId: z.string().optional(),
  messageId: z.string().optional(),
  sentAt: z.string().datetime({ offset: true }).optional(),
  // The user's annotation on this selection; written only by the 'annotate' action, and absent for an ordinary quote.
  comment: z.string().max(CONVERSATION_SELECTION_MAX_COMMENT_LENGTH).optional(),
  // When the selection comes from sub-agent output, record the agent type, so the model can tell the main conversation from the sub-agent's answer.
  agent: z.string().max(CONVERSATION_SELECTION_MAX_AGENT_LENGTH).optional(),
});
export const conversationQuotesSchema = z
  .array(conversationQuoteSchema)
  .max(CONVERSATION_SELECTION_MAX_COUNT)
  .refine(
    (quotes) =>
      quotes.reduce((sum, quote) => sum + quote.text.length, 0) <=
      CONVERSATION_SELECTION_MAX_TOTAL_LENGTH,
  );
export type ConversationSelectionText = z.infer<typeof conversationQuoteSchema>;

export function buildPromptWithConversationSelections(
  visibleContent: string,
  references: readonly ConversationSelectionText[],
): string {
  if (references.length === 0) return visibleContent;
  // A file selection once sent only the body text, so the model and history lost the file source; only the path is kept, and internal identity fields are not sent.
  const block = [
    "# userselect:",
    "```userselect",
    JSON.stringify(
      references.map(({ text, path, comment, agent }) => ({
        ...(path?.trim() ? { path } : {}),
        text,
        ...(agent ? { agent } : {}),
        ...(comment?.trim() ? { comment } : {}),
      })),
    ),
    "```",
  ].join("\n");
  return visibleContent ? `${visibleContent}\n\n${block}` : block;
}
