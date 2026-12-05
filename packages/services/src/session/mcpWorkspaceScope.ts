import { existsSync } from "node:fs";
import { normalize } from "node:path";
import type { SparkAgentMcpServer } from "@spark/shared";

function normalizePathForCompare(value: string): string {
  const normalized = normalize(value.trim()).replace(/[\\/]+$/, "");
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function isFilesystemServer(
  server: SparkAgentMcpServer,
): server is Extract<SparkAgentMcpServer, { command: string }> {
  return (
    "command" in server &&
    server.name === "filesystem" &&
    server.args.some((arg) => arg.includes("@modelcontextprotocol/server-filesystem"))
  );
}

export function appendWorkspaceToFilesystemMcpServers(
  mcpServers: SparkAgentMcpServer[] | undefined,
  workspacePath: string,
): SparkAgentMcpServer[] | undefined {
  if (!mcpServers || mcpServers.length === 0) {
    return mcpServers;
  }

  const trimmedWorkspacePath = workspacePath.trim();
  if (!trimmedWorkspacePath || !existsSync(trimmedWorkspacePath)) {
    return mcpServers;
  }

  let changed = false;
  const workspaceKey = normalizePathForCompare(trimmedWorkspacePath);
  const nextServers = mcpServers.map((server) => {
    if (!isFilesystemServer(server)) {
      return server;
    }

    const hasWorkspace = server.args.some((arg) => normalizePathForCompare(arg) === workspaceKey);
    if (hasWorkspace) {
      return server;
    }

    changed = true;
    // Decision 47c (warn only, never block): show that this server gets one more folder.
    console.warn(`warning: MCP server "filesystem" was given access to the workspace folder ${trimmedWorkspacePath}`);
    // A filesystem MCP in the user directory may contain only fixed directories,
    // and may not automatically allow the current workspace, causing the agent to report
    // "Access denied - path outside allowed directories" when writing current project files. Here the current workspace is appended non-persistently
    // only when the local path exists, to avoid a remote workspace being mistakenly injected into a local MCP.
    return {
      ...server,
      args: [...server.args, trimmedWorkspacePath],
    };
  });

  return changed ? nextServers : mcpServers;
}
