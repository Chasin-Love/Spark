/**
 * The standard call example of cli-session-data-files: an in-memory port, with semantics consistent with the Node implementation (remove returns the size before deletion, and deleting again gives 0).
 */
import type { SessionDataFilesPort } from "./contract.js";

export function createExampleSessionDataFiles(
  sessions: Record<string, number>,
  memory: Record<string, number> = {},
): SessionDataFilesPort {
  const take = (store: Record<string, number>, key: string) => {
    const bytes = store[key] ?? 0;
    delete store[key];
    return bytes;
  };
  return {
    measureSession: async (sessionId) => sessions[sessionId] ?? 0,
    removeSession: async (sessionId) => take(sessions, sessionId),
    measureMemory: async ({ workspacePath }) => memory[workspacePath] ?? 0,
    removeMemory: async ({ workspacePath }) => take(memory, workspacePath),
  };
}
