import { existsSync, readFileSync } from "node:fs";
import type {
  SparkAgentMcpServer,
  SparkSessionImportHistory,
  SparkSessionImportMessage,
  SparkSessionStateSnapshot,
} from "@spark/shared";
import {
  getLegacyDeletedTaskSessionSnapshotPath,
  getLegacyTaskSessionSnapshotPath,
} from "#src/paths.js";
import { buildImportedClaudeTaskId } from "#src/session/claude-native/buildImportedClaudeTaskFile.js";
import { claudeNativeSessionImportRepo } from "#src/session/claude-native/claudeNativeSessionImportRepo.js";
import { parseClaudeNativeSessionFile } from "#src/session/claude-native/claudeNativeSessionImportParser.js";
import { safeParseLegacyTaskSessionFile } from "#src/session/legacyTaskSessionFile.js";

export interface ImportedClaudeHistoryRepairTarget {
  workspacePath: string;
  workspaceIdentity?: string;
  taskId: string;
}

export interface ImportedClaudeHistoryRepairResult {
  title?: string;
  createdAt?: number;
  updatedAt?: number;
  messages: SparkSessionImportMessage[];
  source: "legacySnapshot" | "nativeJsonl";
}

export interface ImportedClaudeSessionRepairTarget extends ImportedClaudeHistoryRepairTarget {
  mcpServers?: SparkAgentMcpServer[];
}

export interface ImportedClaudeSessionRepairCreateParams {
  workspacePath: string;
  workspaceIdentity?: string;
  sessionId: string;
  mode: SparkSessionStateSnapshot["session"]["mode"];
  model: SparkSessionStateSnapshot["settings"]["model"]["current"];
  thoughtLevel?: string;
  persistence: "immediate";
  mcpServers?: SparkAgentMcpServer[];
  importedHistory: SparkSessionImportHistory;
}

function toImportMessages(
  messages: readonly { role: string; content: string; timestamp?: number }[],
): SparkSessionImportMessage[] {
  return messages
    .filter((message) => message.role === "user" || message.role === "assistant")
    .map((message) => ({
      role: message.role as "user" | "assistant",
      content: message.content,
      timestamp: message.timestamp,
    }));
}

function countAssistantMessages(messages: readonly SparkSessionImportMessage[]): number {
  return messages.filter((message) => message.role === "assistant").length;
}

export function shouldRepairImportedClaudeSnapshot(
  snapshot: Pick<SparkSessionStateSnapshot, "messages" | "runtime" | "session">,
): boolean {
  if (snapshot.session.status === "running" || snapshot.runtime.activeTurnId) {
    return false;
  }
  const hasLegacyFixedMessageIds = snapshot.messages.some((message) =>
    /^msg_import_\d+$/u.test(message.info.messageId),
  );
  if (!snapshot.session.sessionId.startsWith("claude-import-") && !hasLegacyFixedMessageIds) {
    // user-only / assistant-first are only abnormal shapes, not proof of a Claude import.
    // Only a stable imported taskId or legacy global msg_import_* pollution proves it belongs to the migration repair boundary,
    // preventing an ordinary Spark session from being wrongly backfilled into Claude history by a same-named legacy backup.
    return false;
  }
  const hasAssistant = snapshot.messages.some((message) => message.info.role === "assistant");
  if (!hasAssistant) {
    return true;
  }
  if (snapshot.messages[0]?.info.role === "assistant") {
    return true;
  }
  // The legacy protocol import wrote every Claude session as msg_import_0/msg_import_1.
  // Those IDs are global primary keys, so a later import rebinds the previous session's messages to the new session;
  // even when the current snapshot has an assistant, it must be re-backfilled from the original Claude jsonl, fixing cross-session mixing and reversed order.
  return hasLegacyFixedMessageIds;
}

function readLegacyImportedClaudeHistory(
  target: ImportedClaudeHistoryRepairTarget,
): ImportedClaudeHistoryRepairResult | null {
  const snapshotPath = [
    getLegacyTaskSessionSnapshotPath(
      target.workspacePath,
      target.taskId,
      target.workspaceIdentity,
    ),
    getLegacyDeletedTaskSessionSnapshotPath(
      target.workspacePath,
      target.taskId,
      target.workspaceIdentity,
    ),
  ].find((path) => existsSync(path));
  if (!snapshotPath) {
    return null;
  }

  const parsed = safeParseLegacyTaskSessionFile(
    JSON.parse(readFileSync(snapshotPath, "utf-8")) as unknown,
  );
  if (!parsed.success || parsed.data.meta.migrationSource !== "claudeCode") {
    return null;
  }
  const messages = toImportMessages(parsed.data.messages);
  return messages.length > 0
    ? {
        title: parsed.data.meta.title,
        createdAt: parsed.data.meta.createdAt,
        updatedAt: parsed.data.meta.updatedAt,
        messages,
        source: "legacySnapshot",
      }
    : null;
}

async function readNativeImportedClaudeHistory(
  target: ImportedClaudeHistoryRepairTarget,
): Promise<ImportedClaudeHistoryRepairResult | null> {
  const candidates = await claudeNativeSessionImportRepo.scanImportableSessions({
    workspacePath: target.workspacePath,
  });
  const candidate = candidates.find(
    (item) => buildImportedClaudeTaskId(item.workspacePath, item.sessionId) === target.taskId,
  );
  if (!candidate) {
    return null;
  }

  const importedSource = await parseClaudeNativeSessionFile({
    filePath: candidate.sourcePath,
    workspacePath: candidate.workspacePath,
    sessionId: candidate.sessionId,
    sourcePath: candidate.sourcePath,
    fallbackCreatedAt: candidate.createdAt,
    fallbackUpdatedAt: candidate.updatedAt,
  });
  const messages = toImportMessages(importedSource.messages);
  return messages.length > 0
    ? {
        title: importedSource.title,
        createdAt: importedSource.createdAt,
        updatedAt: importedSource.updatedAt,
        messages,
        source: "nativeJsonl",
      }
    : null;
}

export async function resolveImportedClaudeHistoryForRepair(
  target: ImportedClaudeHistoryRepairTarget,
): Promise<ImportedClaudeHistoryRepairResult | null> {
  const legacyHistory = readLegacyImportedClaudeHistory(target);
  if (legacyHistory && countAssistantMessages(legacyHistory.messages) > 0) {
    return legacyHistory;
  }

  const nativeHistory = await readNativeImportedClaudeHistory(target);
  if (
    nativeHistory &&
    countAssistantMessages(nativeHistory.messages) >= countAssistantMessages(legacyHistory?.messages ?? [])
  ) {
    // Legacy versions may already have corrupted user-only legacy backups.
    // Then the legacy can no longer be the authoritative source; the assistant must be rebuilt by reverse-looking-up the original Claude jsonl via taskId.
    return nativeHistory;
  }

  return legacyHistory;
}

export async function repairImportedClaudeSessionSnapshot<T>(params: {
  snapshot: SparkSessionStateSnapshot;
  target: ImportedClaudeSessionRepairTarget;
  createSession(input: ImportedClaudeSessionRepairCreateParams): Promise<T>;
  onRepair?(history: ImportedClaudeHistoryRepairResult): void;
}): Promise<T | null> {
  if (!shouldRepairImportedClaudeSnapshot(params.snapshot)) {
    return null;
  }
  const history = await resolveImportedClaudeHistoryForRepair(params.target);
  if (!history) {
    return null;
  }

  params.onRepair?.(history);
  // An early import may already have created a real Spark session without writing the Claude history into
  // the forge-cli sessionStore, or used global msg_import_* causing cross-session mixing. Here importedHistory is uniformly
  // backfilled idempotently with the same sessionId, so session/read, task snapshot, and remote-control recovery all follow the same repair.
  return params.createSession({
    workspacePath: params.target.workspacePath,
    workspaceIdentity: params.target.workspaceIdentity,
    sessionId: params.target.taskId,
    mode: params.snapshot.session.mode,
    model: params.snapshot.settings.model.current,
    thoughtLevel: params.snapshot.settings.thoughtLevel.current,
    persistence: "immediate",
    mcpServers: params.target.mcpServers,
    importedHistory: {
      source: "claudeCode",
      title: history.title,
      createdAt: history.createdAt,
      updatedAt: history.updatedAt,
      messages: history.messages,
    },
  });
}
