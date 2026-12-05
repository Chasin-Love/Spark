import type { ModelCallWrapper } from "@spark/contracts";
import { modelMessageContentToText } from "../deps.js";
import { isToolOutputError } from "../../tool/executor/errors.js";
import {
  createRuntimeToolResultEntry,
  systemReminderAttachmentEntry,
  type RuntimeAttachmentEntry,
  type RuntimeMessageMessageEntry,
} from "../../agent/message-history.js";
import type {
  ModelMessageContent,
  ToolCallId,
  ToolRegistry,
  ToolSchedule,
  ToolExecutionResult,
} from "../deps.js";

export function emptyTokenUsageInfo(): ReturnType<typeof toTokenUsageInfo> {
  return {
    input: 0,
    output: 0,
    reasoning: 0,
    cache: {
      read: 0,
      write: 0,
    },
  };
}

export function toTokenUsageInfo(usage?: {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  reasoningTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}): {
  total?: number;
  input: number;
  output: number;
  reasoning: number;
  cache: { read: number; write: number };
} {
  return {
    total: usage?.totalTokens,
    input: usage?.inputTokens ?? 0,
    output: usage?.outputTokens ?? 0,
    reasoning: usage?.reasoningTokens ?? 0,
    cache: {
      read: usage?.cacheReadTokens ?? 0,
      write: usage?.cacheWriteTokens ?? 0,
    },
  };
}

export function toRecordInput(input: unknown): Record<string, unknown> {
  if (input && typeof input === "object" && !Array.isArray(input)) {
    return input as Record<string, unknown>;
  }
  return { value: input };
}

export function stringifyToolResultOutput(result: ToolExecutionResult): string {
  if (result.modelContent !== undefined) {
    return typeof result.modelContent === "string"
      ? result.modelContent
      : modelMessageContentToText(result.modelContent);
  }
  if (!result.success && result.error?.message) return result.error.message;
  if (typeof result.output === "string") return result.output;
  if (result.output === undefined) return "";
  return JSON.stringify(result.output) ?? "";
}

export function modelContentForToolResult(result: ToolExecutionResult): ModelMessageContent {
  if (result.modelContent !== undefined) return result.modelContent;
  return stringifyToolResultOutput(result);
}

export function isErrorForToolResult(result: ToolExecutionResult): boolean {
  return !result.success || isToolOutputError(result.toolName, result.output);
}

/**
 * The entries of one batch of tool results handed to the model: one tool result per result, then this batch's attachments.
 * Attachments place tool-hook context first in result order, then the tool-declared batch hints (e.g. the Read partial-view hint).
 * Main settlement and the Memory Agent loop share this one function (00-tool-change-chain.md).
 */
export function toolBatchModelEntries(
  results: readonly ToolExecutionResult[],
  options: {
    registry: Pick<ToolRegistry, "get">;
    modelCallWrapperOf?: (toolCallId: string) => ModelCallWrapper | undefined;
  },
): { toolResults: RuntimeMessageMessageEntry[]; attachments: RuntimeAttachmentEntry[] } {
  const toolResults = results.map((result) =>
    createRuntimeToolResultEntry(
      result.toolCallId,
      result.toolName,
      modelContentForToolResult(result),
      isErrorForToolResult(result),
      options.modelCallWrapperOf?.(result.toolCallId),
    ),
  );
  const hookContexts = results.flatMap((result) =>
    (result.hookAdditionalContexts ?? []).map((content) =>
      systemReminderAttachmentEntry("tool_hook_context", content),
    ),
  );
  const batchNotices = results.flatMap((result) => {
    const notice = result.success
      ? options.registry.get(result.toolName)?.formatBatchNotice?.(result.output)
      : undefined;
    return notice ? [systemReminderAttachmentEntry(notice.source, notice.content)] : [];
  });
  return { toolResults, attachments: [...hookContexts, ...batchNotices] };
}

export function stringifyForEstimation(value: unknown): string {
  try {
    const json = JSON.stringify(value);
    return json ?? String(value);
  } catch {
    return String(value);
  }
}

export function parseMcpToolName(
  name: string,
): { serverName: string; toolName: string } | undefined {
  if (!name.startsWith("mcp__")) {
    return undefined;
  }
  const [, serverName, ...toolParts] = name.split("__");
  if (!serverName || toolParts.length === 0) {
    return undefined;
  }
  return {
    serverName,
    toolName: toolParts.join("__"),
  };
}

export function findParallelGroupIndex(schedule: ToolSchedule, toolCallId: ToolCallId): number {
  return schedule.parallelGroups.findIndex((group) => group.includes(toolCallId));
}
