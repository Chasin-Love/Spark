import { productName } from "../context/branding.js";
import {
  dropTrailingHighSurrogate,
  type ModelUsage,
  type SubagentResultMeta,
  type SubagentStopOptions,
} from "@spark/contracts";
import { formatTaskNotification } from "../runtime-task/notification.js";

export type LocalAgentTaskNotificationStatus = "completed" | "failed" | "killed";

const UNKNOWN_ERROR = "Unknown error";
/** Upper limit of a structured error, the same as the error of a workflow row. */
const SUBAGENT_RESULT_ERROR_MAX_CHARS = 2_000;

export interface LocalAgentTaskNotificationInput {
  agentId: string;
  description: string;
  error?: string;
  outputFile: string;
  parentToolCallId: string;
  result?: string;
  status: LocalAgentTaskNotificationStatus;
  /** Who stopped it when killed; absent means the system stopped it. */
  stoppedBy?: SubagentStopOptions["initiator"];
  totalDurationMs?: number;
  totalTokens?: number;
  totalToolUseCount?: number;
  usage?: ModelUsage;
}

export function formatLocalAgentTaskNotification(
  input: LocalAgentTaskNotificationInput,
): string {
  return formatTaskNotification({
    agentId: input.agentId,
    description: input.description,
    outputFile: input.outputFile,
    result: input.result,
    status: input.status,
    summary: `Agent "${input.description}" ${formatLocalAgentOutcome(input)}`,
    taskId: input.agentId,
    taskType: "local_agent",
    toolUseId: input.parentToolCallId,
    // Only the completed notification carries <usage>; failed / killed do not.
    usage:
      input.status === "completed"
        ? {
            durationMs: input.totalDurationMs,
            modelUsage: input.usage,
            toolUseCount: input.totalToolUseCount,
            totalTokens: input.totalTokens,
          }
        : undefined,
  });
}

/**
 * The structured final state generated from the same input as the notification text, delivered with originMeta.
 * The App's "execution failed" hover reads the error here and does not parse the summary text.
 */
export function localAgentSubagentResult(
  input: Pick<LocalAgentTaskNotificationInput, "error" | "status">,
): SubagentResultMeta {
  return input.status === "failed"
    ? { status: "failed", error: boundStructuredError(failureReason(input.error)) }
    : { status: input.status };
}

// Reason for the fix: the structured error enters the round head and every frame snapshot with originMeta, and copying an overlong provider original as is
// would bloat snapshots and persisted metadata. Truncate only here; the summary the model sees is still the full text.
function boundStructuredError(error: string): string {
  if (error.length <= SUBAGENT_RESULT_ERROR_MAX_CHARS) return error;
  return `${dropTrailingHighSurrogate(error.slice(0, SUBAGENT_RESULT_ERROR_MAX_CHARS - 1))}…`;
}

// Reason for the fix: when falling back with `||`, an error that is only whitespace does not become Unknown error,
// the summary would end with "failed: " plus whitespace, and the hover is blank too.
function failureReason(error: string | undefined): string {
  return error?.trim() ? error : UNKNOWN_ERROR;
}

// Summary wording. The failure reason follows "failed: " directly, the same as the error of localAgentSubagentResult.
function formatLocalAgentOutcome(
  input: Pick<LocalAgentTaskNotificationInput, "error" | "status" | "stoppedBy">,
): string {
  if (input.status === "completed") return "finished";
  if (input.status === "failed") return `failed: ${failureReason(input.error)}`;
  // TaskStop is the model stopping it itself.
  if (input.stoppedBy === "model") return `was stopped by ${productName()}`;
  if (input.stoppedBy === "user") return "was stopped by user";
  return "was stopped";
}
