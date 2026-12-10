import { productName } from "../../context/branding.js";
import type {
  Logger,
  McpConfigurationSnapshot,
  McpConfigurationSource,
  McpConnectionSnapshot,
  McpConnectOptions,
  McpPort,
  McpServerToolSnapshot,
  McpServerStatus,
  McpToolCatalogPort,
  McpToolCatalogPublication,
  McpToolDefinition,
} from "@spark/contracts";
import { mcpConfigKey } from "@spark/contracts";
import { toMcpToolName } from "../name.js";
import type { McpToolResolution } from "../index.js";

type Configuration = Partial<McpConfigurationSnapshot>;
export interface McpSessionView {
  readonly configuration: Configuration;
  readonly servers: Readonly<Record<string, McpServerToolSnapshot>>;
  readonly tools: readonly McpToolDefinition[];
}

/** The upper bound on waiting for a connection at execution admission; the timeoutMs the server declares itself takes precedence.*/
const MCP_EXECUTION_WAIT_MS = 30_000;

/**
 * One server's availability to this session. absent means there is no connection record (the lease was released or not started yet), and it is not reported to the model.
 * untrusted and official_origin_untrusted are reported as connection failures and do not revoke already delivered definitions.
 */
export type McpServerClass =
  | "not_configured"
  | "disabled"
  | "absent"
  | "pending"
  | "needs_auth"
  | "failed"
  | "connected";

/**
 * The only availability judgment: directory reads, state facts, execution admission, error text and revocation reasons all read only this.
 * Before the fix, the source state, admission, reason text and directory filtering each judged on their own, so the same state reached different conclusions at different exits.
 */
export function classifyServer(
  config: Configuration,
  name: string,
  status?: McpServerStatus,
): McpServerClass {
  if (
    config.enabled === false ||
    config.servers?.[name]?.enabled === false ||
    status?.status === "disabled"
  )
    return "disabled";
  if (config.servers && !Object.hasOwn(config.servers, name)) return "not_configured";
  if (!status) return "absent";
  if (status.authorization || status.failureKind === "oauth_authorization_failed")
    return "needs_auth";
  if (status.status === "connecting") return "pending";
  if (status.status === "connected") return "connected";
  return "failed";
}

/** The reason given to the model when a tool cannot be called because its server is unavailable; one fixed text per state.*/
export function mcpUnavailableReason(serverClass: McpServerClass, name: string): string {
  switch (serverClass) {
    case "not_configured":
      return "No MCP server in this session provides it; continue without this tool.";
    case "disabled":
      return `Its MCP server '${name}' was disabled by the user. Continue without this tool.`;
    case "needs_auth":
      return `Its MCP server '${name}' needs the user to re-authorize it before its tools work again. Ask the user to authorize it in the ${productName()} MCP settings. Continue without this tool and tell the user if the task depends on it.`;
    case "pending":
      return `Its MCP server '${name}' is still connecting; try again shortly.`;
    case "connected":
      return `Its MCP server '${name}' is connected but does not offer this tool here. Continue without it.`;
    case "absent":
    case "failed":
      return `Its MCP server '${name}' has disconnected. Continue without this tool; it becomes callable again only if the server reconnects.`;
  }
}

/** Configuration and reconcile have only one owner; views are projected on demand, and no second copy of the connection directory is kept.*/
export function createMcpSession(options: {
  port: McpPort;
  borrowed?: boolean;
  configuration?: Configuration;
  source?: McpConfigurationSource;
  catalog?: McpToolCatalogPort;
  connectOptions: McpConnectOptions;
  logger?: Logger;
  trackStartup(promise: Promise<McpConnectionSnapshot>): Promise<McpConnectionSnapshot>;
}) {
  const { port } = options;
  const source = options.borrowed ? undefined : options.source;
  const catalog = options.borrowed ? undefined : options.catalog;
  let configuration = source?.getSnapshot() ?? options.configuration ?? {};
  let publication: McpToolCatalogPublication | undefined;
  let startup: Promise<McpConnectionSnapshot> | undefined;
  let closed = false;
  let generation = 0;
  const subscriptions: Array<() => void> = [];

  function publishCatalog(): void {
    if (!closed) publication?.publish(port.getToolSnapshot());
  }

  function read(): McpSessionView {
    const servers = port.getToolSnapshot();
    const tools = [
      ...new Set([...Object.keys(configuration.servers ?? {}), ...Object.keys(servers)]),
    ].flatMap((name): McpToolDefinition[] => {
      const row = servers[name];
      const serverClass = classifyServer(configuration, name, row?.status);
      // Records that are connecting (including recovering and authorizing), and unavailable records whose directory the adapter kept (ended before authorization completed,
      // an unexpected disconnect of a server with builtin source after exceeding the restart limit) list the last valid directory; the other unavailable states offer no tools.
      // Fix reason: in these two states a tool leaving the view would produce a revocation, and then the next execution would have no entry point to trigger a reconnect.
      if (
        !row ||
        serverClass === "disabled" ||
        serverClass === "not_configured" ||
        (row.status.status !== "connected" &&
          row.status.status !== "connecting" &&
          serverClass !== "needs_auth" &&
          row.status.failureKind !== "unexpected_disconnect")
      )
        return [];
      return (
        row.tools ??
        // The cache only fills in unknown lists that are still connecting; a lease release or a ready empty list must not revive old tools.
        (row.status.status === "connecting" ? (publication?.lookup.byServer[name] ?? []) : []).map(
          (tool) => ({ ...tool, catalogOnly: true }),
        )
      );
    });
    return { configuration, servers, tools };
  }

  function reconcile(): Promise<McpConnectionSnapshot> {
    const current = ++generation;
    const servers = configuration.enabled === false ? {} : (configuration.servers ?? {});
    publication = catalog?.prepare({ servers, ...options.connectOptions });
    const startedAt = Date.now();
    // A borrowed port without a server map only reads existing connections; an explicit empty map is still converged and deleted by the owner.
    const pending =
      options.borrowed || (configuration.servers === undefined && !source)
        ? Promise.resolve({
            statuses: Object.fromEntries(
              Object.entries(port.getToolSnapshot()).map(([name, row]) => [name, row.status]),
            ),
            tools: Object.values(port.getToolSnapshot()).flatMap((row) => row.tools ?? []),
          })
        : port.connectConfiguredServers(servers, options.connectOptions);
    // The pool commits the lease before its first await, so pending can be read even when the notification has not been dispatched yet.
    publishCatalog();
    startup = options.trackStartup(
      pending
        .then((snapshot) => {
          if (!closed && current === generation) {
            publishCatalog();
            options.logger?.info("MCP startup completed", {
              event: "mcp.startup.completed",
              durationMs: Date.now() - startedAt,
              serverCount: Object.keys(servers).length,
              toolCount: snapshot.tools.length,
              traceId: options.connectOptions.trace?.traceId,
            });
          }
          return snapshot;
        })
        .catch((error) => {
          options.logger?.warn("MCP startup failed", {
            event: "mcp.startup.failed",
            error: String(error),
          });
          return { statuses: {}, tools: [] };
        }),
    );
    return startup;
  }

  return {
    get startup() {
      return startup;
    },
    read,
    start(): Promise<McpConnectionSnapshot> {
      if (startup) return startup;
      if (catalog && port.onSnapshotChanged)
        subscriptions.push(port.onSnapshotChanged(publishCatalog));
      if (source)
        subscriptions.push(
          source.subscribe(() => {
            if (closed) return;
            const next = source.getSnapshot();
            const previous = configuration.servers ?? {};
            const changed = Object.keys(previous).filter(
              (name) =>
                !next.enabled || mcpConfigKey(previous[name]) !== mcpConfigKey(next.servers[name]),
            );
            publication?.invalidate?.(changed);
            configuration = next;
            void reconcile();
          }),
        );
      return reconcile();
    },
    async prepare(background: boolean): Promise<void> {
      if (!background) await startup;
    },
    async resolve(descriptor: McpToolDefinition, signal?: AbortSignal): Promise<McpToolResolution> {
      const name = descriptor.serverName;
      const currentClass = () =>
        classifyServer(configuration, name, port.getToolSnapshot()[name]?.status);
      const unavailable = () => ({ unavailableReason: mcpUnavailableReason(currentClass(), name) });
      const admitted = currentClass();
      if (closed || admitted === "disabled" || admitted === "not_configured") return unavailable();
      const waited = await port.waitForServer?.(name, {
        signal,
        timeoutMs: configuration.servers?.[name]?.timeoutMs ?? MCP_EXECUTION_WAIT_MS,
        reconnect: true,
        reauthorize: true,
      });
      if (closed || waited?.timedOut) return unavailable();
      // An execution read must see a synchronous connection replacement whose notification has not yet been dispatched, and must not authorize with the view from the previous event.
      const row = port.getToolSnapshot()[name];
      if (classifyServer(configuration, name, row?.status) !== "connected") return unavailable();
      const toolName = toMcpToolName(descriptor);
      const live = row?.tools?.find((tool) => toMcpToolName(tool) === toolName);
      if (!live) return unavailable();
      const configKey = mcpConfigKey(configuration.servers?.[name]);
      return {
        descriptor: live,
        // A model call late-binds the current connection: after a permission or hook wait it only requires that the configuration is unchanged, connected and still provides this tool;
        // a new connection after a same-configuration reconnect is directly usable, with no comparison of connection identity or the full definition.
        checkTarget: () => {
          if (closed) return mcpUnavailableReason("absent", name);
          const current = port.getToolSnapshot()[name];
          const serverClass = classifyServer(configuration, name, current?.status);
          if (serverClass !== "connected") return mcpUnavailableReason(serverClass, name);
          if (mcpConfigKey(configuration.servers?.[name]) !== configKey)
            return mcpUnavailableReason("failed", name);
          if (!current?.tools?.some((tool) => toMcpToolName(tool) === toolName))
            return mcpUnavailableReason("connected", name);
          return undefined;
        },
        authorizationReason: () =>
          !closed &&
          classifyServer(configuration, name, port.getToolSnapshot()[name]?.status) === "needs_auth"
            ? mcpUnavailableReason("needs_auth", name)
            : undefined,
      };
    },
    close(): void {
      closed = true;
      subscriptions.forEach((unsubscribe) => unsubscribe());
      source?.close();
    },
  };
}

export type McpSession = ReturnType<typeof createMcpSession>;
