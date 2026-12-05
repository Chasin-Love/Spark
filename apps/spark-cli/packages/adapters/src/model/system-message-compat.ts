import {
  modelMessageContentToText,
  type ModelInputMessage,
} from "@spark/contracts";

export function normalizeOpenAiCompatibleSystemMessages(
  messages: readonly ModelInputMessage[],
): ModelInputMessage[] {
  let leadingSystemCount = 0;
  while (messages[leadingSystemCount]?.role === "system") {
    leadingSystemCount += 1;
  }

  if (leadingSystemCount <= 1) {
    return [...messages];
  }

  const leadingSystemMessages = messages.slice(0, leadingSystemCount);
  const lastLeadingSystem = leadingSystemMessages.at(-1);

  // Some legacy OpenAI-compatible chat templates accept only one leading system.
  // Core deliberately keeps multiple segments for the Anthropic cache boundary, so they merge in original order only at the compatible-protocol serialization boundary.
  // Spark by design: every subsequent block carries its own left boundary, and the adapter infers or fills in no whitespace.
  return [
    {
      role: "system",
      content: leadingSystemMessages
        .map((message) => modelMessageContentToText(message.content))
        .join(""),
      ...(lastLeadingSystem?.cacheControl
        ? { cacheControl: { ...lastLeadingSystem.cacheControl } }
        : {}),
    },
    ...messages.slice(leadingSystemCount),
  ];
}
