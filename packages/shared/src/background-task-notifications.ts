import type { SparkMessageWithParts } from "./forge-protocol-legacy-types.js";
import { textFromSparkMessageParts } from "./forge-protocol-legacy-types.js";
import type { SparkStreamEvent } from "./forge-task-types-core.js";
import { subagentResultMetaSchema } from "./forge-protocol-v4/workflow-row-meta.js";

export interface SparkBackgroundTaskNotificationInfo {
  error?: string;
  outputFile?: string;
  result?: string;
  status?: string;
  summary?: string;
  taskId?: string;
}

const TASK_NOTIFICATION_OPEN = "<task-notification>";
const TASK_NOTIFICATION_CLOSE = "</task-notification>";

export interface SparkParsedBackgroundTaskNotification {
  notification: SparkBackgroundTaskNotificationInfo;
  toolUseId: string;
}

/**
 * One message may be a merge of several notifications; parse them block by block by `<task-notification>` blocks, with each block reading only the tags inside the block.
 * Reason for the fix: taking the first match across the whole text read across blocks -- when a failed task had no `<result>`, it read the next notification's
 * `<result>`, which was taken as the failure reason; and later tasks also got no terminal state.
 * `originMeta` is the originMeta of the turn the notification is in (unvalidated). The terminal state and raw failure text of a background Agent go by the
 * `subagentResult` in it, and the notification body carries no <error>; it describes only a single notification, so it is used only when there is exactly one block.
 * Old sessions and merged turns do not have it, so read the <status> / <error> inside the block. The summary text is not parsed: product data does not depend on model-visible wording.
 */
export function parseSparkBackgroundTaskNotifications(
  text: string | undefined,
  originMeta?: unknown,
): SparkParsedBackgroundTaskNotification[] {
  const trimmed = text?.trim();
  if (!trimmed?.startsWith(TASK_NOTIFICATION_OPEN)) {
    return [];
  }
  const blocks = trimmed
    .split(TASK_NOTIFICATION_OPEN)
    .slice(1)
    .map((block) => block.split(TASK_NOTIFICATION_CLOSE)[0]!);
  const subagentResult =
    blocks.length === 1
      ? subagentResultMetaSchema.safeParse(asPlainRecord(originMeta).subagentResult).data
      : undefined;
  return blocks.flatMap((block) => {
    const toolUseId = readTaskNotificationTag(block, "tool-use-id");
    if (!toolUseId) {
      return [];
    }
    const status = subagentResult?.status ?? readTaskNotificationTag(block, "status");
    return [
      {
        toolUseId,
        notification: {
          error: subagentResult ? subagentResult.error : readTaskNotificationTag(block, "error"),
          outputFile: readTaskNotificationTag(block, "output-file"),
          result: isModelOnlyPartialResult(block, status)
            ? undefined
            : readTaskNotificationTag(block, "result"),
          status,
          summary: readTaskNotificationTag(block, "summary"),
          taskId: readTaskNotificationTag(block, "task-id"),
        },
      },
    ];
  });
}

/**
 * Reason for the fix (2026-11-09): when a background Agent fails, the notification's `<result>` is the sub-agent's unfinished partial report, given only for the model to continue from.
 * A merged turn has no structured error, and the failure reason falls back to result in turn, so the card output and failure hover showed half a body,
 * not the failure reason in the summary. Only local agent notifications carry `<note>`; workflow failure notifications do not, and its
 * `<result>` is the run's result, and is read as usual.
 */
function isModelOnlyPartialResult(block: string, status: string | undefined): boolean {
  return status === "failed" && readTaskNotificationTag(block, "note") !== undefined;
}

export function collectSparkBackgroundTaskNotificationsByToolUseId(
  messages: readonly SparkMessageWithParts[],
): Map<string, SparkBackgroundTaskNotificationInfo> {
  const notifications = new Map<string, SparkBackgroundTaskNotificationInfo>();
  for (const message of messages) {
    if (message.info.role !== "user") {
      continue;
    }
    for (const parsed of parseSparkBackgroundTaskNotifications(
      textFromSparkMessageParts(message.parts),
      message.info.metadata?.originMeta,
    )) {
      notifications.set(parsed.toolUseId, parsed.notification);
    }
  }
  return notifications;
}

/**
 * The reason shown on the App for a failure notification: prefer the structured result or the raw <error>; when a merged turn has neither,
 * use this notification's own whole result / summary sentence (the same as the V4 projection), and do not cut a reason out of the summary.
 */
export function sparkBackgroundTaskNotificationFailureText(
  notification: SparkBackgroundTaskNotificationInfo,
): string | undefined {
  return notification.error ?? notification.result ?? notification.summary;
}

export function sparkBackgroundTaskNotificationToolUpdateStatus(
  status: string | undefined,
): Extract<
  Extract<SparkStreamEvent, { type: "tool_call_update" }>["status"],
  "completed" | "failed" | "stopped"
> {
  if (status === "failed" || status === "lost") {
    return "failed";
  }
  // killed/stopped of task-notification both mean stopped, and must not be folded into completed.
  if (status === "stopped" || status === "killed") {
    return "stopped";
  }
  return "completed";
}

export function attachSparkBackgroundTaskNotificationToRaw(
  raw: unknown,
  notification: SparkBackgroundTaskNotificationInfo | undefined,
): unknown {
  if (!notification) {
    return raw;
  }
  const record = asPlainRecord(raw);
  const meta = asPlainRecord(record._meta);
  const forge = asPlainRecord(meta.forge);
  return {
    ...record,
    _meta: {
      ...meta,
      forge: {
        ...forge,
        taskNotification: notification,
      },
    },
  };
}

function readTaskNotificationTag(text: string, tag: string): string | undefined {
  const match = text.match(new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`, "u"));
  const value = match?.[1]?.trim();
  return value ? decodeTaskNotificationXmlText(value) : undefined;
}

function decodeTaskNotificationXmlText(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function asPlainRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
