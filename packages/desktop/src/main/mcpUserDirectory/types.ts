/**
 * MCP user directory module - type and constant definitions
 */

import type { CliMcpSource, McpFileFormat } from "@spark/shared";

/**
 * MCP config key-name type
 * - mcpServers: generic JSON directory format (.agents/mcp.json)
 * - mcp.servers: spark CLI config.json format
 */
export type McpConfigKeyName = "mcpServers" | "mcp" | "mcp_servers" | "mcp.servers";

/**
 * OpenCode MCP config format
 * OpenCode uses a special config format:
 * - the key name is "mcp" instead of "mcpServers"
 * - command is an array ["npx", "-y", "server"] instead of separate command + args
 * - a type field is required ("local" or "remote")
 */
export interface OpenCodeMcpServerConfig {
  type: "local" | "remote";
  command?: string[];
  url?: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
}

export interface McpSourceDescriptor {
  source: CliMcpSource;
  configDirSegments: string[];
  fileName: string;
  format: McpFileFormat;
  configKeyName: McpConfigKeyName;
}

export const MCP_SOURCE_DESCRIPTORS: McpSourceDescriptor[] = [
  {
    source: "sparkagentmcp",
    configDirSegments: [".spark", "cli"],
    fileName: "config.json",
    format: "json",
    configKeyName: "mcp.servers",
  },
];

export function getSourceDescriptor(source: CliMcpSource): McpSourceDescriptor {
  const descriptor = MCP_SOURCE_DESCRIPTORS.find((item) => item.source === source);
  if (!descriptor) {
    throw new Error(`Unsupported MCP source: ${source}`);
  }
  return descriptor;
}
