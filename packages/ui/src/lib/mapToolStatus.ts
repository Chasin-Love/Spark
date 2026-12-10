/**
 * mapToolStatus — maps ChatToolCall.status to the ToolPart["state"] the ai-elements Tool component expects.
 *
 * Reason: ai-elements' Tool component uses ai-sdk's ToolUIPart/DynamicToolUIPart state enum,
 * while our Spark Agent layer uses custom state strings. This mapping bridges the two.
 */
import type { ToolPart } from "../components/ai-elements/tool.js";

const statusMap: Record<string, ToolPart["state"]> = {
  pending: "input-streaming",
  in_progress: "input-available",
  completed: "output-available",
  failed: "output-error",
  stopped: "output-error",
  denied: "output-denied", // todo Spark schema 定义里没这个字段
};

export function mapToolStatus(status: string): ToolPart["state"] {
  return statusMap[status] ?? "input-streaming";
}
