import type {
  LoadCliMcpFromUserDirectoryRequest,
  LoadCliMcpFromUserDirectoryResult,
  McpDataSyncPayload,
  SaveCliMcpToUserDirectoryRequest,
  SparkAgentMcpServer,
  SparkMcpListMode,
  SparkMcpListResult,
  WorkspaceMcpTrustDecision,
  SparkWorkspaceMcpTrustResult,
} from "@spark/shared";
import { ServiceChannels } from "@spark/shared";
import type { IDataSyncCategoryService } from "../data-sync/contract.js";
import { createServiceDescriptor } from "../descriptors.js";

/**
 * MCP channel: settings page config read/write + data sync (IDataSyncCategoryService, docs/remote/data-sync.md, "MCP servers").
 */
export interface IMcpSyncService extends IDataSyncCategoryService<McpDataSyncPayload> {
  loadMcpFromUserDirectory(
    request?: LoadCliMcpFromUserDirectoryRequest,
  ): Promise<LoadCliMcpFromUserDirectoryResult>;
  /**
   * The workspace MCP server runtime status list (the mcp/list that the UI used to call
   * sparkAgentService directly). The real connect/listTools check must happen in the agent process (PATH/cwd is the
   * workspace environment), and this service is only the UI's injection surface -- the host consumption of the mcp/list vocabulary is gathered into one place in the implementation.
   */
  listWorkspaceMcpServerStatuses(params: {
    workspacePath: string;
    workspaceIdentity?: string;
    mcpServers?: SparkAgentMcpServer[];
    mode?: SparkMcpListMode;
  }): Promise<SparkMcpListResult>;
  setWorkspaceMcpTrust?(params: WorkspaceMcpTrustDecision): Promise<SparkWorkspaceMcpTrustResult>;
  saveMcpToUserDirectory(payload: SaveCliMcpToUserDirectoryRequest): Promise<void>;
}

export const IMcpSyncService = createServiceDescriptor<IMcpSyncService>(ServiceChannels.McpSync);
