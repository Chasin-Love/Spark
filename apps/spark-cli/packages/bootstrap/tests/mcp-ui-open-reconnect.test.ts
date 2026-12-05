import { expect, it, vi } from "vitest";
import type { ZCodeProtocolAgentServerContext } from "../src/zcode-protocol/server-types.js";
import { mcpUiInstances } from "../src/zcode-protocol/mcp-ui/instances.js";
import { openMcpUiInstance } from "../src/zcode-protocol/mcp-ui/protocol.js";

const params = {
  workspace: { workspacePath: "/Users/dev/w", workspaceKey: "/Users/dev/w" },
  sessionId: "s",
  pluginId: "p",
  serverName: "m",
  scopeId: "v",
  resourceUri: "ui://app",
  ownerWebContentsId: 1,
};

function createContext(reconnected: { identity: string; generation: number } | null) {
  let source: { identity: string; generation: number } | null = null;
  const reconnectMcpAppConnection = vi.fn(async () => {
    source = reconnected;
  });
  const record = {
    app: {
      getMcpAppConnectionSnapshot: () => source,
      // An existing connection task is awaited first; the connection here has already parked at failed, so the await returns an empty snapshot at once.
      waitForMcpAppConnection: async () => source,
      reconnectMcpAppConnection,
      onMcpAppConnectionInvalidated: () => () => {},
      unsubscribeMcpResourcesForUi: async () => {},
    },
    traceContext: { traceId: "trace" },
  };
  // Opening goes through the session-lifecycle readiness check first; with no persisted storage, the resident session counts as ready.
  const context = {
    deps: {},
    sessions: new Map([[params.sessionId, record]]),
  } as unknown as ZCodeProtocolAgentServerContext;
  return { context, reconnectMcpAppConnection };
}

// Before the fix, an unavailable connection errored directly; after a stdio crash the connection parked at failed, and clicking retry could not recover.
it("reconnects once before opening an App whose connection is unavailable", async () => {
  const { context, reconnectMcpAppConnection } = createContext({ identity: "c", generation: 2 });
  const lease = await openMcpUiInstance(context, params);
  expect(reconnectMcpAppConnection).toHaveBeenCalledExactlyOnceWith("m");
  mcpUiInstances.close(lease);
});

it("reports the unavailable connection when reconnecting does not restore it", async () => {
  const { context, reconnectMcpAppConnection } = createContext(null);
  await expect(openMcpUiInstance(context, params)).rejects.toMatchObject({
    code: -32001,
    message: "MCP App connection is unavailable",
  });
  expect(reconnectMcpAppConnection).toHaveBeenCalledOnce();
});
