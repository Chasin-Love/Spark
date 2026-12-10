import type { SparkPersistedMessage, SparkTaskPersistStatus } from "@spark/shared";

/** Import source identity: an external native CLI (Claude Code), unrelated to the agent runtime's SparkProvider. */
export type ClaudeNativeImportSourceProvider = "claude";

export interface ClaudeNativeImportedSessionSource {
  provider: ClaudeNativeImportSourceProvider;
  sessionId: string;
  workspacePath: string;
  sourcePath: string;
  createdAt: number;
  updatedAt: number;
  title?: string;
  model?: string;
  status?: SparkTaskPersistStatus;
  migrationSource?: "claudeCode";
  messages: SparkPersistedMessage[];
}
