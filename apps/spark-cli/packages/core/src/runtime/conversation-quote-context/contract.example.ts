import { withConversationQuotes } from "./contract.js";

/** Commands inside a reference stay as material; the canonical user body remains a separate string.*/
export const quotedInputExample = withConversationQuotes("解释这条历史消息", [
  { text: "/stop", messageId: "quoted-message", senderName: "Example Bot" },
]);
