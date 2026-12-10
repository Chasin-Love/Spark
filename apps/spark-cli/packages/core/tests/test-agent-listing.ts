import { modelMessageContentToText } from "@spark/contracts";

/** Queue/trace fixtures match responses by task body; the directory's original request is verified by the agent-listing dedicated test.*/
export function withoutAgentListingMessages<T extends { content?: unknown; role?: string }>(
  messages: readonly T[],
): T[] {
  return messages.filter((message) => {
    if (message.role !== "user") return true;
    const text = modelMessageContentToText(message.content as never);
    return !/^<system-reminder>\n(?:Available agent types for the Agent tool:|New agent types are now available for the Agent tool:|The following agent types are no longer available:)/u.test(
      text,
    );
  });
}
