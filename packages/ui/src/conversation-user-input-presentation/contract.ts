import type { ConversationUserInputBubble } from "@/v4/ConversationUserInputBubble.js";

/** The presentation input takes the actual component as its sole type source, and the caller keeps holding the message state. */
export type ConversationUserInputPresentationProps = Parameters<
  typeof ConversationUserInputBubble
>[0];
