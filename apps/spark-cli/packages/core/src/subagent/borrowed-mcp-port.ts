import { toMcpToolName } from "../mcp/name.js";
import type { McpConnectionSnapshot, McpPort, McpWaitForServerOptions } from "@spark/contracts";
import { SUBAGENT_COMPUTER_USE_UNAVAILABLE_MESSAGE } from "./computer-use-policy.js";

export interface BorrowedSubagentMcpAccess {
  port: McpPort;
  snapshot: McpConnectionSnapshot;
}

const BORROWED_MCP_PORT = Symbol("forge.borrowedMcpPort");

/**
 * The MCP ownership of a child is decided by the port itself: a borrowed port only reads the parent connection, and does not subscribe to config, converge or close connections.
 * Before the fix ownership was an optional param defaulting to owned, and a child entry that forgot to pass it would resubmit the inherited config to the parent connection.
 */
export function isBorrowedMcpPort(port: McpPort | undefined): boolean {
  return port !== undefined && BORROWED_MCP_PORT in port;
}

export function createBorrowedSubagentMcpAccess(
  parentPort: McpPort,
  parentStartupSnapshot: McpConnectionSnapshot,
  scopedServerNames?: readonly string[],
  deniedServerNames?: ReadonlySet<string>,
): BorrowedSubagentMcpAccess {
  const scope = scopedServerNames === undefined ? undefined : new Set(scopedServerNames);
  const isDenied = (serverName: string): boolean => deniedServerNames?.has(serverName) === true;
  const isInScope = (serverName: string): boolean =>
    (scope === undefined || scope.has(serverName)) && !isDenied(serverName);
  const statuses = Object.fromEntries(
    Object.entries(parentStartupSnapshot.statuses).filter(([serverName]) => isInScope(serverName)),
  );
  const connectedServerNames = new Set(
    Object.entries(statuses)
      .filter(([, status]) => status.status === "connected")
      .map(([serverName]) => serverName),
  );
  const snapshot: McpConnectionSnapshot = {
    statuses,
    tools: parentStartupSnapshot.tools.filter(
      (descriptor) =>
        isInScope(descriptor.serverName) && connectedServerNames.has(descriptor.serverName),
    ),
  };
  const toolNames = new Set(snapshot.tools.map(toMcpToolName));
  const sources = new Map(
    [...connectedServerNames].map((name) => [
      name,
      parentPort.appConnectionSnapshot?.(name)?.identity,
    ]),
  );
  const currentConnection = (name: string) => parentPort.appConnectionSnapshot?.(name) ?? null;
  const sourceIsCurrent = (name: string) => {
    const identity = sources.get(name);
    const current = currentConnection(name);
    // During the pending recovery phase there may temporarily be no live client; only a confirmed source switch removes it from the borrow directory.
    return identity === undefined || current === null || current.identity === identity;
  };
  const rejectLifecycleMutation = (): never => {
    // The child borrows the parent adapter and does not own the MCP connection lifecycle.
    throw new Error("Subagent MCP port cannot mutate parent connection lifecycle");
  };

  const port: McpPort = {
    // The borrowed scope is fixed, but execution metadata must go through the parent connection's live snapshot, and the launch definition must not pose as the current definition.
    getToolSnapshot: () =>
      Object.fromEntries(
        Object.entries(parentPort.getToolSnapshot())
          .filter(([name]) => connectedServerNames.has(name) && sourceIsCurrent(name))
          .map(([name, row]) => [
            name,
            {
              ...row,
              ...(row.tools
                ? { tools: row.tools.filter((tool) => toolNames.has(toMcpToolName(tool))) }
                : {}),
            },
          ]),
      ),
    ...(parentPort.onSnapshotChanged
      ? { onSnapshotChanged: parentPort.onSnapshotChanged.bind(parentPort) }
      : {}),
    ...(parentPort.appConnectionSnapshot
      ? {
          appConnectionSnapshot: (name: string) =>
            connectedServerNames.has(name) && sourceIsCurrent(name)
              ? currentConnection(name)
              : null,
        }
      : {}),
    ...(parentPort.waitForServer
      ? {
          waitForServer: async (name: string, options: McpWaitForServerOptions) => {
            if (!connectedServerNames.has(name) || !sourceIsCurrent(name))
              return { timedOut: false };
            return parentPort.waitForServer!(name, options);
          },
        }
      : {}),
    async callTool(request, options) {
      if (isDenied(request.serverName)) {
        throw new Error(SUBAGENT_COMPUTER_USE_UNAVAILABLE_MESSAGE);
      }
      if (!connectedServerNames.has(request.serverName)) {
        throw new Error(`Subagent MCP server is outside visible scope: ${request.serverName}`);
      }
      // After a source switch the old scope is no longer available; reconnecting with the same config is late-bound by the parent connection, and execution admission has rechecked the target.
      if (!sourceIsCurrent(request.serverName)) throw new Error("Subagent MCP connection changed");
      return parentPort.callTool(request, options);
    },
    async close() {
      // When the child ends, close is not propagated to the parent adapter.
    },
    async connectConfiguredServers() {
      return rejectLifecycleMutation();
    },
    async connectServer() {
      return rejectLifecycleMutation();
    },
    async disconnectServer() {
      return rejectLifecycleMutation();
    },
    async listTools() {
      return [...snapshot.tools];
    },
    async status() {
      return { ...snapshot.statuses };
    },
  };
  return { snapshot, port: Object.assign(port, { [BORROWED_MCP_PORT]: true }) };
}
