/** The presentation-layer ownership of composing the user message body; it owns no message or queue state. */
export const conversationUserInputPresentationModule = {
  id: "conversation-user-input-presentation",
  requires: ["ui", "shared", "image-preview-editor"],
  provides: ["conversation-user-input-presentation"],
  publicEntrypoints: ["contract.ts", "../v4/ConversationUserInputBubble.tsx"],
} as const;
