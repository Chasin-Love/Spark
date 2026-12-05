/** References and trusted-source explanations for model input; owns neither the input queue nor message delivery.*/
export const conversationQuoteContextModule = {
  id: "conversation-quote-context",
  requires: ["spark-cli"],
  provides: ["conversation-quote-context"],
  publicEntrypoints: ["contract.ts", "../helpers/conversation-quotes.ts"],
} as const;
