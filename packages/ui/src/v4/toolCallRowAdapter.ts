// Adaptation of the v4 ToolCallRow -> old ToolCallBlocks input shape (TaskChatToolCallTreeNode).
// Pure function: ToolCallBlock and its renderers (execute/read/edit/...) consume the shape of the old Spark Agent's
// TaskChatToolCall; a v4 row is self-contained, so fields map one to one, with no need to look at other rows.
import { buildSparkStreamingToolInputPreview } from "@spark/shared";
import type { ToolCallRow } from "@spark/shared/zcode-protocol-v4";
import type { TaskChatToolCallTreeNode } from "@/lib/toolCallTree.js";
import { normalizeWrappedErrorText } from "@/lib/toolError.js";

// v4 status -> old ChatToolCall.status (the input vocabulary of mapToolStatus:
// pending/in_progress/completed/failed/stopped）。
// pendingApproval counts as pending: during approval the input is settled, and it is shown as waiting to execute.
const STATUS_MAP: Record<ToolCallRow["status"], string> = {
  inputStreaming: "pending",
  pendingApproval: "pending",
  running: "in_progress",
  success: "completed",
  error: "failed",
  cancelled: "stopped",
};

interface ResolvedToolInputPreview {
  input: unknown;
  inputPreviewComplete?: boolean;
  streamingRawInputLength?: number;
}

function isEmptyPlainRecord(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === 0
  );
}

/** When input is absent, use the v4 inputText to restore a full or streaming half-finished tool argument preview. */
function resolveToolInputPreview(row: ToolCallRow): ResolvedToolInputPreview {
  if (row.input !== undefined) {
    return {
      input: row.input,
      inputPreviewComplete: true,
      ...(row.inputText.length > 0 ? { streamingRawInputLength: row.inputText.length } : {}),
    };
  }
  if (!row.inputText) {
    return { input: undefined };
  }
  const preview = buildSparkStreamingToolInputPreview(row.inputText);
  return {
    input: isEmptyPlainRecord(preview.input) ? undefined : preview.input,
    inputPreviewComplete: preview.complete,
    streamingRawInputLength: row.inputText.length,
  };
}

function readNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function resolveV4ToolErrorText(row: ToolCallRow): string | undefined {
  if (row.status !== "error") {
    return undefined;
  }

  const directMessage = readNonEmptyString(row.error?.message);
  if (directMessage) {
    return directMessage;
  }

  const outputText = readNonEmptyString(row.output?.text);
  if (outputText) {
    return normalizeWrappedErrorText(outputText);
  }

  return readNonEmptyString(row.error?.code);
}

export function toolCallRowToLegacyNode(row: ToolCallRow): TaskChatToolCallTreeNode {
  const legacyStatus = STATUS_MAP[row.status];
  const errorText = resolveV4ToolErrorText(row);
  const inputPreview = resolveToolInputPreview(row);
  // Structured display facts such as CUA live in output.display; the top-level display is only the old Node REPL image channel.
  // Read the canonical output first, while keeping the compatibility path for old snapshots and Browser end-of-turn screenshots.
  const display = row.output?.display ?? row.display;
  // CUA v1 historical display saves input again; the tool call row already holds the single input, so the old copy is dropped when bridging.
  const legacyDisplay =
    display?.kind === "cua" ? (({ input: _legacyInput, ...rest }) => rest)(display) : display;
  return {
    toolCall: {
      toolId: row.toolCallId,
      toolName: row.toolName,
      // kind is compatible with the old aggregate classification: under v4 there is no old Spark Agent snapshot shape, so fixed tool names are used directly.
      kind: row.toolName,
      input: inputPreview.input,
      status: legacyStatus,
      output: row.output?.text,
      // V4 ToolCallRow has no legacy taskNotification raw; the terminal summary of a background Agent
      // lands only in output. The Agent renderer reads content to show the activity result, so at
      // The Agent/Task row is bridged explicitly, so that even though failure details are projected, only an empty card is not shown.
      ...((row.toolName === "Agent" || row.toolName === "Task") && row.output?.text
        ? { content: row.output.text }
        : {}),
      // A v4 row is a self-contained projection, and some providers stuff the tool failure body only into output,
      // and not filling the legacy error back would leave ToolOutput unable to see the failure reason, with only an empty failed summary.
      error: errorText,
      raw: {
        error: row.error,
        rawOutput: row.output?.text,
        outputPreview: row.outputPreview,
        outputTruncated: row.output?.truncated,
        status: legacyStatus,
        toolCallId: row.toolCallId,
        toolName: row.toolName,
        v4Status: row.status,
        ...(row.cuaApp ? { cuaApp: row.cuaApp } : {}),
        ...(legacyDisplay ? { display: legacyDisplay } : {}),
        // R7: in-progress progress (MCP notifications/progress) for the McpToolCallBlock header progress bar to consume.
        ...(row.progress ? { progress: row.progress } : {}),
        inputPreviewComplete: inputPreview.inputPreviewComplete,
        streamingRawInputLength: inputPreview.streamingRawInputLength,
      },
      startedAt: typeof row.startedAt === "number" ? row.startedAt : undefined,
    },
    // A subagent does not embed child rows; a v4 tool row has no subtree, and nested tools in the old shape
    // are also expressed by separate rows (subagent/toolCall).
    childToolCalls: [],
  };
}
