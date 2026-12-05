import type { McpServerStatus, SparkMcpServer, SparkMcpServerStatusSnapshot } from "@spark/shared";

type MappedMcpServerStatus = {
  authorization?: SparkMcpServerStatusSnapshot["authorization"];
  error?: string;
  failureKind?: SparkMcpServerStatusSnapshot["failureKind"];
  serverRequestId?: string;
  status: McpServerStatus;
};

function mapRuntimeStatusToUi(snapshot: SparkMcpServerStatusSnapshot): MappedMcpServerStatus {
  switch (snapshot.status) {
    case "connected":
    case "connecting":
      return {
        authorization: snapshot.authorization,
        status: snapshot.status,
      };
    case "disconnected":
      return {
        authorization: snapshot.authorization,
        status: snapshot.status,
        error: snapshot.error,
        failureKind: snapshot.failureKind,
        serverRequestId: snapshot.serverRequestId,
      };
    case "failed":
      return {
        status: "error",
        error: snapshot.error,
        failureKind: snapshot.failureKind ?? "connection_failed",
        serverRequestId: snapshot.serverRequestId,
      };
    case "disabled":
      return { status: "unknown", error: snapshot.error };
    case "untrusted":
      // Unauthorized is an explicit state, and must not be downgraded to unknown state or to prompting the user to restart the Agent.
      return { status: "untrusted" };
  }
}

export function mergeMcpServerStatusSnapshots(
  servers: SparkMcpServer[],
  statuses: Record<string, SparkMcpServerStatusSnapshot>,
  options: { markMissingConnectingAsError?: boolean } = {},
): SparkMcpServer[] {
  const markMissingConnectingAsError = options.markMissingConnectingAsError ?? true;
  return servers.map((server) => {
    if (server.source !== "zcodeagentmcp") {
      return server;
    }
    const snapshot = statuses[server.name];
    if (!snapshot) {
      if (markMissingConnectingAsError && server.enabled && server.status === "connecting") {
        return {
          ...server,
          // When mcp/list returns normally but lacks the current row, continuing to keep connecting would make the settings page spin forever.
          status: "error",
          failureKind: "status_unavailable",
          toolCount: undefined,
        };
      }
      return server;
    }
    const mapped = mapRuntimeStatusToUi(snapshot);
    return {
      ...server,
      status: mapped.status,
      authorization: mapped.authorization,
      error: mapped.error,
      failureKind: mapped.failureKind,
      serverRequestId: mapped.serverRequestId,
      toolCount: snapshot.toolCount,
      workspaceTrust: server.scope === "workspace" ? snapshot.workspaceTrust : undefined,
      changed: false,
      lastConnected:
        mapped.status === "connected" ? new Date(snapshot.updatedAt) : server.lastConnected,
    };
  });
}
