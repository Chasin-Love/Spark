import type { McpTrackedProcess } from "@spark/adapters";
import type { SparkProcessChildProcessesResult } from "@spark/shared";
import { resolveOfficialPluginNameByHostMcpServerName } from "../app/official-plugin-definitions.js";

/**
 * `process/childProcesses`: organize the child-process mappings in the MCP process registry memory into a protocol result.
 * Only attribution backfill (builtin host MCP -> official plugin name), no I/O at all; CPU/memory sampling is done by the desktop Host.
 */
export function listChildProcesses(
  tracked: readonly McpTrackedProcess[],
): SparkProcessChildProcessesResult {
  return {
    processes: tracked.map((process) => {
      const pluginName =
        process.pluginName ??
        (process.mcpSource === "builtin"
          ? resolveOfficialPluginNameByHostMcpServerName(process.serverName)
          : undefined);
      return {
        pid: process.pid,
        serverName: process.serverName,
        mcpSource: process.mcpSource,
        ...(pluginName ? { pluginName } : {}),
      };
    }),
  };
}
