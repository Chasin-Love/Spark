import type { McpServerConfig } from "./mcp.js";

export type McpSyncSource = "zcode" | "agents";

/** Data sync: the result of MCP export, which is also the input of import. The target end rewrites by the source paths here. */
export interface McpDataSyncPayload {
  sourceHomeDir: string;
  /** Passed only by entries that carry workspace context; the workspace rewrite is done only when both are present. */
  sourceWorkspacePath?: string;
  targetWorkspacePath?: string;
  items: Array<{
    key: string;
    /** The server name in its original case; used when writing on creation. */
    name: string;
    config: McpServerConfig;
    enabled: boolean;
  }>;
}
