/**
 * A standard provider-tool-rounds call example: after the server finishes a built-in tool, the settled rounds are written as replay entries.
 */
import type { ModelToolCall } from "@spark/contracts";
import type { RuntimeMessageEntry } from "../../agent/message-history.js";
import {
  createProviderToolRoundEntries,
  providerToolOutputText,
  type ProviderToolRound,
} from "./contract.js";

/** One round = the body before the call + the server-side tool call + the result; replayed as assistant(text, tool_use) + tool(result).*/
export function exampleReplayProviderToolRound(
  toolCall: ModelToolCall,
  assistantMessageId: string,
): RuntimeMessageEntry[] {
  const round: ProviderToolRound = {
    messageId: assistantMessageId,
    reasoning: [],
    text: "图片已上传，现在用视觉分析工具识别文字。",
    toolCall,
    result: {
      output: providerToolOutputText([{ type: "text", text: "Order Console" }]),
      isError: false,
    },
  };
  return createProviderToolRoundEntries([round]);
}
