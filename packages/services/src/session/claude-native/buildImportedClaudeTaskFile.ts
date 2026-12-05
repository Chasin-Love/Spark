import { createHash } from "node:crypto";
import type { SparkTaskMeta } from "@spark/shared";
import { generateTraceId } from "@spark/shared";
import { deriveSessionTitle } from "#src/session/sessionTitle.js";
import type { ClaudeNativeImportedSessionSource } from "#src/session/claude-native/claudeNativeImportedSessionTypes.js";
import type { LegacyTaskSessionFile } from "#src/session/legacyTaskSessionFile.js";
import {
  DEFAULT_IMPORTED_CLAUDE_TASK_FILTER_PATHS,
  filterImportedClaudeTaskFilePaths,
} from "#src/session/claude-native/importedClaudeTaskFileFilter.js";

export function buildImportedClaudeTaskId(workspacePath: string, sessionId: string): string {
  const digest = createHash("sha256")
    .update(`claude:${workspacePath}:${sessionId}`)
    .digest("hex")
    .slice(0, 24);
  return `claude-import-${digest}`;
}

function deriveImportedTaskTitle(
  fallbackTitle: string | undefined,
  messages: ClaudeNativeImportedSessionSource["messages"],
): string {
  const explicitTitle = fallbackTitle?.trim();
  if (explicitTitle) {
    return explicitTitle;
  }

  const firstUserMessage = messages.find(
    (message) => message.role === "user" && message.content.trim().length > 0,
  );
  return firstUserMessage ? deriveSessionTitle(firstUserMessage.content, []) : "Imported session";
}

export function buildImportedClaudeTaskFile(
  source: ClaudeNativeImportedSessionSource,
  filterPaths: readonly string[] = DEFAULT_IMPORTED_CLAUDE_TASK_FILTER_PATHS,
  taskIdOverride?: string,
): LegacyTaskSessionFile {
  if (source.messages.length === 0) {
    throw new Error(`[claude-native] external session ${source.sessionId} has no visible messages to import`);
  }

  const taskId =
    taskIdOverride ?? buildImportedClaudeTaskId(source.workspacePath, source.sessionId);
  const traceId = generateTraceId(taskId);
  const createdAt = Number.isFinite(source.createdAt) ? source.createdAt : source.updatedAt;
  const updatedAt = Number.isFinite(source.updatedAt) ? source.updatedAt : createdAt;

  const meta: SparkTaskMeta = {
    taskId,
    traceId,
    title: deriveImportedTaskTitle(source.title, source.messages),
    workspacePath: source.workspacePath,
    createdAt,
    updatedAt: Math.max(createdAt, updatedAt),
    mode: "default",
    migrationSource: "claudeCode",
    status: "completed",
    ...(source.model ? { model: source.model } : {}),
  };

  const taskFile: LegacyTaskSessionFile = {
    meta,
    messages: [...source.messages],
  };

  // A Claude native session's mode/model/provider is source-side run state;
  // dropping it directly into the Spark snapshot would pollute the current workspace's runtime selection on restore.
  // Here it is cleaned by an explicit path list, keeping the body and migrationSource for the list to recognize the migration source.
  return filterImportedClaudeTaskFilePaths(taskFile, filterPaths);
}
