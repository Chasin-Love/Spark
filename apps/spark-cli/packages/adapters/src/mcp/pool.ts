import { mcpConfigKey } from "@spark/contracts";
import type {
  Logger,
  McpCallToolOptions,
  McpCallToolRequest,
  McpConnectOptions,
  McpConnectionSnapshot,
  McpPort,
  McpReadResourceRequest,
  McpReadResourceResult,
  McpServerConfig,
  McpServerStatus,
  McpServerToolSnapshot,
  McpToolCallResult,
  McpToolDescriptor,
  McpWaitForServerOptions,
} from "@spark/contracts";
import { randomUUID } from "node:crypto";
import type { McpTelemetryTracker } from "./telemetry.js";

const DEFAULT_IDLE_GRACE_MS = 30_000;

export interface CreateMcpAdapterForPoolInput {
  connectionContext: McpConnectionContext;
  config: McpServerConfig;
  serverName: string;
  workingDirectory?: string;
  workspaceKey?: string;
}

export interface McpConnectionContext {
  mcpConnectionId: string;
  mcpIsolation: "session" | "workspace";
  sessionId?: string;
  workspaceKey?: string;
}

export interface McpConnectionPoolOptions {
  createAdapter(input: CreateMcpAdapterForPoolInput): McpPort;
  idleGraceMs?: number;
  logger?: Logger;
  telemetry?: McpTelemetryTracker;
}

export interface McpConnectionPool {
  acquireLease(options?: { leaseId?: string; sessionId?: string }): McpPort;
  close(): Promise<void>;
  stats(): { activeConnections: number; pendingCloseConnections: number };
}

interface PoolEntry {
  adapter: McpPort;
  closeTimer?: ReturnType<typeof setTimeout>;
  connectionContext: McpConnectionContext;
  key: string;
  refs: Set<string>;
  controller: AbortController;
  closing?: Promise<void>;
  serverName: string;
}

export function createMcpConnectionPool(options: McpConnectionPoolOptions): McpConnectionPool {
  const entries = new Map<string, PoolEntry>();
  const idleGraceMs = options.idleGraceMs ?? DEFAULT_IDLE_GRACE_MS;
  const logger = options.logger?.child({ module: "adapters.mcp.pool" });
  let closed = false;
  let leaseSequence = 0;
  const snapshotListeners = new Set<() => void>();
  const notifySnapshot = () => {
    for (const listener of snapshotListeners) {
      // Listeners belong to different sessions: one session's error must not interrupt other sessions' notifications, nor become an uncaught exception.
      try {
        listener();
      } catch (error) {
        logger?.error(
          "MCP snapshot listener failed",
          error instanceof Error ? error : new Error(String(error)),
          { event: "mcp.snapshot.listener_failed" },
        );
      }
    }
  };

  const closeEntry = (entry: PoolEntry): Promise<void> => {
    entry.closing ??= (async () => {
      if (entry.closeTimer) clearTimeout(entry.closeTimer);
      entry.closeTimer = undefined;
      if (entries.get(entry.key) === entry) entries.delete(entry.key);
      entry.controller.abort(new Error("MCP connection closed"));
      try {
        await entry.adapter.close();
        logger?.info("MCP pooled connection closed", {
          ...entry.connectionContext,
          event: "mcp.pool.connection.closed",
          mcpServerName: entry.serverName,
          status: "completed",
        });
      } finally {
        options.telemetry?.unregisterConnection({
          connectionId: entry.connectionContext.mcpConnectionId,
        });
      }
    })();
    return entry.closing;
  };
  const closeIdleEntry = (entry: PoolEntry): void => {
    void closeEntry(entry).catch((error: unknown) =>
      logger?.warn("MCP pooled connection close failed", {
        ...entry.connectionContext,
        event: "mcp.pool.connection.close.failed",
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  };

  const scheduleClose = (entry: PoolEntry): void => {
    if (entry.closeTimer) return;
    if (idleGraceMs <= 0) {
      closeIdleEntry(entry);
      return;
    }
    entry.closeTimer = setTimeout(() => {
      entry.closeTimer = undefined;
      if (entry.refs.size === 0) closeIdleEntry(entry);
    }, idleGraceMs);
    entry.closeTimer.unref?.();
  };

  const acquireLease = (leaseOptions: { leaseId?: string; sessionId?: string } = {}): McpPort => {
    if (closed) throw new Error("MCP connection pool is closed");
    const leaseId = `${++leaseSequence}:${leaseOptions.leaseId ?? "lease"}`;
    const sessionId = leaseOptions.sessionId?.trim() || undefined;
    const leased = new Map<string, string>();
    const configuredServers = new Map<string, McpServerConfig>();
    const appListeners = new Map<string, Set<{ listener: () => void; off: () => void }>>();
    const invalidateApps = (serverName: string) => {
      const watchers = appListeners.get(serverName);
      appListeners.delete(serverName);
      for (const watcher of watchers ?? []) {
        watcher.off();
        watcher.listener();
      }
    };
    // Resource subscriptions registered under this lease: serverName -> JSON [uri, subscriberKey].
    // Release unsubscribes only these keys; before the fix it unsubscribed by session prefix, which also deleted another lease of the same session (the overlap window on reopen).
    const subscriptions = new Map<string, Set<string>>();
    const releaseSubscriptions = (serverName: string, adapter: McpPort): void => {
      const keys = subscriptions.get(serverName);
      subscriptions.delete(serverName);
      if (!adapter.unsubscribeResource) return;
      for (const item of keys ?? []) {
        const [uri, subscriberKey] = JSON.parse(item) as [string, string];
        void adapter.unsubscribeResource({ serverName, uri, subscriberKey }).catch(() => undefined);
      }
    };
    let leaseClosed = false;
    const leaseShutdown = new AbortController();
    let leaseClose: Promise<void> | undefined;
    const assertOpen = () => {
      if (leaseClosed || closed) throw new Error("MCP session lease is closed");
    };
    const callerSignal = (signal?: AbortSignal) =>
      signal ? AbortSignal.any([leaseShutdown.signal, signal]) : leaseShutdown.signal;
    const wait = async <T>(work: Promise<T>, signal = leaseShutdown.signal): Promise<T> => {
      signal.throwIfAborted();
      let abort: (() => void) | undefined;
      try {
        const value = await Promise.race([
          work,
          new Promise<never>((_, reject) => {
            abort = () => reject(signal.reason);
            signal.addEventListener("abort", abort, { once: true });
          }),
        ]);
        signal.throwIfAborted();
        return value;
      } finally {
        if (abort) signal.removeEventListener("abort", abort);
      }
    };
    const leaseListeners = new Set<() => void>();
    let sessionStartupReported = false;

    const requireEntry = (serverName: string): PoolEntry => {
      assertOpen();
      const key = leased.get(serverName);
      const entry = key ? entries.get(key) : undefined;
      if (!entry) throw new Error(`MCP server is not leased by this session: ${serverName}`);
      return entry;
    };

    const release = (
      serverName: string,
      dispose = false,
      immediate = false,
    ): Promise<void> | undefined => {
      const key = leased.get(serverName);
      if (!key) return;
      leased.delete(serverName);
      queueMicrotask(notifySnapshot);
      invalidateApps(serverName);
      const entry = entries.get(key);
      if (!entry) return;
      // Before the fix, a released lease could not iterate its old entry, and the registration leaked together with the remote subscription.
      releaseSubscriptions(serverName, entry.adapter);
      if (!entry.refs.delete(leaseId)) return;
      options.telemetry?.releaseOwner({
        connectionId: entry.connectionContext.mcpConnectionId,
        ownerId: leaseId,
      });
      logger?.info("MCP connection lease released", {
        ...entry.connectionContext,
        event: "mcp.pool.lease.released",
        mcpLeaseId: leaseId,
        mcpServerName: serverName,
        refCount: entry.refs.size,
        ...(sessionId ? { sessionId } : {}),
      });
      if (entry.refs.size === 0) {
        // Config removal (dispose): the old config is no longer used by any lease; close immediately, failures are only logged.
        // Lease close (immediate): session-isolated connections are released at once and awaited; the rest are reclaimed by grace period.
        if (dispose) closeIdleEntry(entry);
        else if (immediate && entry.connectionContext.mcpIsolation === "session")
          return closeEntry(entry);
        else scheduleClose(entry);
      }
    };

    const acquire = async (
      serverName: string,
      config: McpServerConfig,
      connectOptions: McpConnectOptions = {},
    ): Promise<McpServerStatus> => {
      assertOpen();
      const signal = callerSignal(connectOptions.signal);
      signal.throwIfAborted();
      const key = connectionKey({
        config,
        connectOptions,
        leaseId,
        serverName,
      });
      const previousKey = leased.get(serverName);
      let entry = entries.get(key);
      let ownerAdded = false;
      if (entry) {
        if (entry.closeTimer) clearTimeout(entry.closeTimer);
        entry.closeTimer = undefined;
        const previousRefCount = entry.refs.size;
        entry.refs.add(leaseId);
        ownerAdded = entry.refs.size !== previousRefCount;
      } else {
        // In the past the pool, adapter, and stdio PID logs had no stable correlation key, so a
        // session could not be traced to the actual MCP child process. The connection context is fixed at entry creation, and later leases share the same ID.
        const connectionContext = createConnectionContext({
          config,
          connectOptions,
          sessionId,
        });
        options.telemetry?.registerConnection({
          connectionId: connectionContext.mcpConnectionId,
          isolation: connectionContext.mcpIsolation,
          serverName,
          ...(config.source
            ? {
                source:
                  config.source.kind === "user" || config.source.kind === "workspace"
                    ? "custom"
                    : config.source.kind,
              }
            : {}),
        });
        const adapter = options.createAdapter({
          connectionContext,
          config,
          serverName,
          workingDirectory: connectOptions.workingDirectory,
          ...(connectOptions.workspaceKey ? { workspaceKey: connectOptions.workspaceKey } : {}),
        });
        // The connection belongs to the pool and must not inherit the first session's close signal, or it would abort other leases along with it.
        const controller = new AbortController();
        adapter.onSnapshotChanged?.(notifySnapshot);
        entry = {
          adapter,
          controller,
          connectionContext,
          key,
          refs: new Set([leaseId]),
          serverName,
        };
        entries.set(key, entry);
        ownerAdded = true;
        logger?.info("MCP pooled connection created", {
          ...connectionContext,
          event: "mcp.pool.connection.created",
          mcpServerName: serverName,
          transport: config.type,
        });
      }
      if (previousKey && previousKey !== key) {
        invalidateApps(serverName);
        const previous = entries.get(previousKey);
        if (previous) {
          releaseSubscriptions(serverName, previous.adapter);
          if (previous.refs.delete(leaseId)) {
            options.telemetry?.releaseOwner({
              connectionId: previous.connectionContext.mcpConnectionId,
              ownerId: leaseId,
            });
            logger?.info("MCP connection lease released", {
              ...previous.connectionContext,
              event: "mcp.pool.lease.released",
              mcpLeaseId: leaseId,
              mcpServerName: serverName,
              refCount: previous.refs.size,
              ...(sessionId ? { sessionId } : {}),
            });
            if (previous.refs.size === 0) void closeEntry(previous);
          }
        }
      }
      leased.set(serverName, key);
      queueMicrotask(notifySnapshot);
      if (ownerAdded) {
        options.telemetry?.acquireOwner({
          connectionId: entry.connectionContext.mcpConnectionId,
          ownerId: leaseId,
          ...(sessionId ? { sessionId } : {}),
        });
      }
      if (previousKey !== key) {
        // A workspace-isolated connection is shared by multiple sessions, so the first session must not be recorded as the only owner;
        // recording the lease lifecycle separately expresses the many-to-one relationship accurately.
        logger?.info("MCP connection lease acquired", {
          ...entry.connectionContext,
          event: "mcp.pool.lease.acquired",
          mcpLeaseId: leaseId,
          mcpServerName: serverName,
          refCount: entry.refs.size,
          ...(sessionId ? { sessionId } : {}),
        });
      }
      // The lease commits first; each wait is handed directly to the connection owner, never reusing the first caller's budget or cancellation result.
      // A session close or caller cancel only ends this wait; the connection task still belongs to the adapter and does not affect other leases sharing the connection.
      return await wait(
        entry.adapter.connectServer(serverName, config, { ...connectOptions, signal }),
        signal,
      );
    };

    const snapshot = async (): Promise<McpConnectionSnapshot> => {
      assertOpen();
      const statuses: Record<string, McpServerStatus> = {};
      const tools: McpToolDescriptor[] = [];
      for (const [serverName, key] of leased) {
        const entry = entries.get(key);
        if (!entry) continue;
        const status = (await entry.adapter.status())[serverName];
        if (status) statuses[serverName] = status;
        tools.push(...(await entry.adapter.listTools()));
      }
      assertOpen();
      if (sessionId && !sessionStartupReported) {
        sessionStartupReported = true;
        const enabledServers = [...configuredServers].filter(
          ([, config]) => config.enabled !== false,
        );
        const connectedCount = enabledServers.filter(
          ([serverName]) => statuses[serverName]?.status === "connected",
        ).length;
        options.telemetry?.recordSessionStartup({
          configuredCount: enabledServers.length,
          connectedCount,
          failedCount: enabledServers.length - connectedCount,
          processCount: enabledServers.filter(
            ([serverName, config]) =>
              config.type === "stdio" && statuses[serverName]?.status === "connected",
          ).length,
          sessionId,
        });
      }
      return { statuses, tools };
    };

    // Fix reason: the App connection identity must have exactly one format. waitForAppConnection used to return the adapter's raw snapshot,
    // while appConnectionSnapshot carried the lease connection prefix; opening an MCP App compared the two identities, and a connection through the pool
    // was always judged "connection unavailable" (the Windows E2E plugin sandbox handshake failed, with both identities visible in the log).
    const toLeaseSnapshot = (
      entry: PoolEntry,
      snapshot: { identity: string; generation: number } | null | undefined,
    ) =>
      snapshot
        ? {
            ...snapshot,
            identity: `${entry.connectionContext.mcpConnectionId}:${snapshot.identity}`,
          }
        : null;

    return {
      async waitForAppConnection(serverName) {
        const key = leased.get(serverName);
        if (!key) return null;
        const entry = entries.get(key);
        if (!entry) return null;
        // The connection task belongs to the adapter's connection record; reconnects within the same entry are judged by the adapter per connection generation.
        try {
          const source = entry.adapter.waitForAppConnection
            ? await wait(entry.adapter.waitForAppConnection(serverName))
            : (entry.adapter.appConnectionSnapshot?.(serverName) ?? null);
          // The shared connection may still be held by other sessions; a finished wait must not resurrect this session's lease after it was released or swapped.
          return !leaseClosed && leased.get(serverName) === key && entries.get(key) === entry
            ? toLeaseSnapshot(entry, source)
            : null;
        } catch (error) {
          if (leaseClosed) return null;
          throw error;
        }
      },
      onSnapshotChanged(listener) {
        snapshotListeners.add(listener);
        leaseListeners.add(listener);
        return () => {
          snapshotListeners.delete(listener);
          leaseListeners.delete(listener);
        };
      },
      appConnectionSnapshot(serverName) {
        const key = leased.get(serverName);
        const entry = key ? entries.get(key) : undefined;
        return entry ? toLeaseSnapshot(entry, entry.adapter.appConnectionSnapshot?.(serverName)) : null;
      },
      onAppConnectionInvalidated(serverName, listener) {
        const entry = requireEntry(serverName);
        const watchers = appListeners.get(serverName) ?? new Set();
        const watcher = {
          listener,
          off: entry.adapter.onAppConnectionInvalidated?.(serverName, listener) ?? (() => {}),
        };
        watchers.add(watcher);
        appListeners.set(serverName, watchers);
        return () => {
          watcher.off();
          watchers.delete(watcher);
          if (!watchers.size) appListeners.delete(serverName);
        };
      },
      async callTool(
        request: McpCallToolRequest,
        callOptions?: McpCallToolOptions,
      ): Promise<McpToolCallResult> {
        const entry = requireEntry(request.serverName);
        const signal = callerSignal(callOptions?.signal);
        if (!callOptions?.appConnection)
          return await entry.adapter.callTool(request, {
            ...callOptions,
            signal,
            // Other sessions may keep holding the connection, but they must not replay calls for this released lease.
            retryAllowed: () =>
              leased.get(request.serverName) === entry.key &&
              entries.get(entry.key) === entry &&
              callOptions?.retryAllowed?.() !== false,
          });
        const current = entry.adapter.appConnectionSnapshot?.(request.serverName);
        // When an adapter is recreated for the same config, the generation may restart counting, so the pool entry identity must be pinned too.
        if (
          !current ||
          `${entry.connectionContext.mcpConnectionId}:${current.identity}` !==
            callOptions.appConnection.identity ||
          current.generation !== callOptions.appConnection.generation
        )
          throw new Error("MCP App connection changed");
        return await entry.adapter.callTool(request, {
          ...callOptions,
          signal,
          appConnection: current,
        });
      },
      async readResource(
        request: McpReadResourceRequest,
        callOptions?: McpCallToolOptions,
      ): Promise<McpReadResourceResult> {
        const adapter = requireEntry(request.serverName).adapter;
        if (!adapter.readResource) {
          throw new Error(`MCP adapter does not support resources: ${request.serverName}`);
        }
        return await adapter.readResource(request, {
          ...callOptions,
          signal: callerSignal(callOptions?.signal),
        });
      },
      // Resource lists and subscriptions go through the same entry's adapter; the registry lives in the adapter (connection layer), shared across sessions.
      async listResources(request, callOptions) {
        const adapter = requireEntry(request.serverName).adapter;
        if (!adapter.listResources) {
          throw new Error(`MCP adapter does not support resources: ${request.serverName}`);
        }
        return await adapter.listResources(request, {
          ...callOptions,
          signal: callerSignal(callOptions?.signal),
        });
      },
      async listResourceTemplates(request, callOptions) {
        const adapter = requireEntry(request.serverName).adapter;
        if (!adapter.listResourceTemplates) {
          throw new Error(`MCP adapter does not support resources: ${request.serverName}`);
        }
        return await adapter.listResourceTemplates(request, {
          ...callOptions,
          signal: callerSignal(callOptions?.signal),
        });
      },
      async subscribeResource(request, callOptions) {
        const adapter = requireEntry(request.serverName).adapter;
        if (!adapter.subscribeResource) {
          throw new Error(`MCP adapter does not support resources: ${request.serverName}`);
        }
        // Register first: even if the lease is released while the subscription is still in flight, that pending registration is unsubscribed. Failures are not deleted either:
        // unsubscribing a nonexistent key sends no request, so an extra registration is harmless; deleting would miss the successful one among concurrent same-key subscriptions.
        const keys = subscriptions.get(request.serverName) ?? new Set<string>();
        subscriptions.set(
          request.serverName,
          keys.add(JSON.stringify([request.uri, request.subscriberKey])),
        );
        await adapter.subscribeResource(request, {
          ...callOptions,
          signal: callerSignal(callOptions?.signal),
        });
      },
      async unsubscribeResource(request, callOptions) {
        const adapter = requireEntry(request.serverName).adapter;
        subscriptions
          .get(request.serverName)
          ?.delete(JSON.stringify([request.uri, request.subscriberKey]));
        if (!adapter.unsubscribeResource) return;
        await adapter.unsubscribeResource(request, {
          ...callOptions,
          signal: callerSignal(callOptions?.signal),
        });
      },
      async unsubscribeResourcesBySubscriber(prefix) {
        for (const keys of subscriptions.values())
          for (const item of keys)
            if ((JSON.parse(item) as [string, string])[1].startsWith(prefix)) keys.delete(item);
        let released = 0;
        const seen = new Set<string>();
        for (const key of leased.values()) {
          if (seen.has(key)) continue;
          seen.add(key);
          const adapter = entries.get(key)?.adapter;
          if (adapter?.unsubscribeResourcesBySubscriber) {
            released += await adapter.unsubscribeResourcesBySubscriber(prefix);
          }
        }
        return released;
      },
      close(): Promise<void> {
        leaseClosed = true;
        leaseShutdown.abort(new Error("MCP session lease closed"));
        for (const listener of leaseListeners) snapshotListeners.delete(listener);
        leaseListeners.clear();
        leaseClose ??= Promise.allSettled(
          [...leased.keys()].map((name) => release(name, false, true)),
        ).then((results) => {
          const errors = results.flatMap((result) =>
            result.status === "rejected" ? [result.reason] : [],
          );
          if (errors.length) throw new AggregateError(errors, "MCP lease cleanup failed");
        });
        return leaseClose;
      },
      async connectConfiguredServers(
        servers: Record<string, McpServerConfig>,
        connectOptions: McpConnectOptions = {},
      ): Promise<McpConnectionSnapshot> {
        assertOpen();
        callerSignal(connectOptions.signal).throwIfAborted();
        configuredServers.clear();
        for (const [serverName, config] of Object.entries(servers)) {
          configuredServers.set(serverName, config);
        }
        const configuredNames = new Set(Object.keys(servers));
        for (const serverName of [...leased.keys()]) {
          if (!configuredNames.has(serverName)) release(serverName, true);
        }
        await Promise.all(
          Object.entries(servers).map(([serverName, config]) =>
            acquire(serverName, config, connectOptions),
          ),
        );
        callerSignal(connectOptions.signal).throwIfAborted();
        return await wait(snapshot(), callerSignal(connectOptions.signal));
      },
      async connectServer(
        serverName: string,
        config: McpServerConfig,
        connectOptions: McpConnectOptions = {},
      ): Promise<McpServerStatus> {
        return await acquire(serverName, config, connectOptions);
      },
      async disconnectServer(serverName: string): Promise<McpServerStatus | undefined> {
        const key = leased.get(serverName);
        const entry = key ? entries.get(key) : undefined;
        const status = entry ? (await entry.adapter.status())[serverName] : undefined;
        release(serverName);
        return status
          ? {
              ...status,
              status: "disconnected",
              toolCount: 0,
              updatedAt: new Date().toISOString(),
            }
          : undefined;
      },
      async listTools(): Promise<McpToolDescriptor[]> {
        return (await snapshot()).tools;
      },
      getToolSnapshot(): Record<string, McpServerToolSnapshot> {
        const result: Record<string, McpServerToolSnapshot> = {};
        for (const [serverName, key] of leased) {
          const entry = entries.get(key);
          if (!entry) continue;
          const adapterSnapshot = entry.adapter.getToolSnapshot();
          const current = adapterSnapshot[serverName];
          if (current) {
            // The version number carries the connection ID: after a same-name server swaps to a new pooled connection, versions never collide with the old connection.
            result[serverName] = current.toolsVersion
              ? {
                  ...current,
                  toolsVersion: `${entry.connectionContext.mcpConnectionId}:${current.toolsVersion}`,
                }
              : current;
          }
        }
        return result;
      },
      async waitForServer(
        serverName: string,
        waitOptions: McpWaitForServerOptions,
      ): Promise<{ timedOut: boolean }> {
        waitOptions.signal?.throwIfAborted();
        const key = leased.get(serverName);
        const entry = key ? entries.get(key) : undefined;
        if (!entry) return { timedOut: false };
        return (
          (await entry.adapter.waitForServer?.(serverName, waitOptions)) ?? { timedOut: false }
        );
      },
      async pingServer(serverName: string, pingOptions?: { timeoutMs?: number }): Promise<boolean> {
        const key = leased.get(serverName);
        const entry = key ? entries.get(key) : undefined;
        if (!entry) return false;
        return (await entry.adapter.pingServer?.(serverName, pingOptions)) ?? true;
      },
      async status(): Promise<Record<string, McpServerStatus>> {
        return (await snapshot()).statuses;
      },
    };
  };

  return {
    acquireLease,
    async close(): Promise<void> {
      closed = true;
      const pending = [...entries.values()];
      entries.clear();
      await Promise.all(pending.map(closeEntry));
    },
    stats() {
      return {
        activeConnections: entries.size,
        pendingCloseConnections: [...entries.values()].filter((entry) => entry.refs.size === 0)
          .length,
      };
    },
  };
}

function createConnectionContext(input: {
  config: McpServerConfig;
  connectOptions: McpConnectOptions;
  sessionId?: string;
}): McpConnectionContext {
  const mcpIsolation = input.config.isolation === "workspace" ? "workspace" : "session";
  const workspaceKey = resolveWorkspaceKey(input.connectOptions);
  return {
    mcpConnectionId: randomUUID(),
    mcpIsolation,
    ...(workspaceKey ? { workspaceKey } : {}),
    ...(mcpIsolation === "session" && input.sessionId ? { sessionId: input.sessionId } : {}),
  };
}

function resolveWorkspaceKey(connectOptions: McpConnectOptions): string | undefined {
  return (
    connectOptions.workspaceIdentity?.trim() || connectOptions.workingDirectory?.trim() || undefined
  );
}

function connectionKey(input: {
  config: McpServerConfig;
  connectOptions: McpConnectOptions;
  leaseId: string;
  serverName: string;
}): string {
  // Default session isolation; only a stateless server explicitly declared workspace may be reused across sessions.
  // Sharing is grouped by working directory (the stdio process's cwd); the session key also enters the grouping, because the adapter pins the key at creation,
  // and sessions with different keys under the same cwd (for example a managed worktree directory also added as a project) sharing a connection would route official MCP
  // authorization headers by the first session's key (MR !3520 review SG-01).
  const scope =
    input.config.isolation === "workspace"
      ? [
          resolveWorkspaceKey(input.connectOptions) ?? "",
          input.connectOptions.workspaceKey ?? "",
        ].join("\u0000")
      : input.leaseId;
  return [input.serverName, scope, mcpConfigKey(input.config)].join("\u0000");
}
