import { createNodePluginAdapter } from "@spark/adapters/plugins";
import { createOfficialPluginPreparation } from "./app/bundled-plugins.js";
import { resolveSparkPlugins } from "./plugins.js";
import { createMcpTransportFetch } from "@spark/adapters";
import { createSharedSparkCredentialStore } from "@spark/adapters/auth";
import { createCredentialCipherBridge } from "@spark/shared/credential-security";
import { credentialCipherReplySchema, forgeProtocolMethods } from "@spark/shared";
import { createConfig, resolvePath } from "@spark/adapters/config";
import type { McpElicitationPort, McpNotificationPort } from "@spark/contracts";
import { createNodeModelSelectionFacade } from "@spark/provider-node";
import { createNodeLoggerFactory } from "@spark/adapters/logging";
import {
  createSkillCatalogSourceRegistry,
  type SkillCatalogSourceRegistry,
} from "@spark/adapters/skills/catalog";
import {
  createInMemoryMcpToolCatalog,
  createMcpAdapterConnectionPool,
  createMcpConfigSourceRegistry,
  createMcpTelemetryTracker,
  type McpConfigSourceRegistry,
  type McpConnectionPool,
  type McpTelemetryTracker,
} from "@spark/adapters/mcp";
import {
  forgeProtocolNotifications,
  type SparkMcpResourceSample,
  type SparkMcpTelemetryEvent,
} from "@spark/shared";
import { createNodeSessionDataFiles, type SqliteSessionStore } from "@spark/adapters/storage";
import { traceContextToLogContext, createRootTraceContext } from "@spark/contracts";
import type { McpPort, McpToolCatalogPort, ModelSelection } from "@spark/contracts";
import type { PresentationSurface } from "@spark/core";
import type { RunForgeProtocolAgentOptions, SparkAppOptions } from "./app/types.js";
import { createSparkApp } from "./app/create-app.js";
import {
  createNodeReplBrowserBroker,
  type NodeReplBrowserBroker,
} from "./app/node-repl-browser-broker.js";
import {
  openProtocolStartupStorage,
  prepareProtocolStartupStorage,
} from "./forge-protocol/storage-startup.js";
import { closeSessionStore, getSessionDbPath } from "./app/session-store.js";
import { resolveMcpNodeFallbackProvider } from "./app/mcp-node-fallback.js";
import { getCliStorageRoot, getPluginStorageRoot, getProjectMemoryRoot } from "./app/paths.js";
import { startProcessProviderRegistryRuntime } from "./app/process-provider-registry-runtime.js";
import { scheduleStartupLogRetentionCleanup } from "./log-retention.js";
import { resolveProcessProviderEndpointRoutingPort } from "./provider-endpoint-routing.js";
import { StartupTimer, startupNow } from "./startup-logging.js";
import { installForgeProtocolAiSdkWarningLogger } from "./forge-protocol/ai-sdk-warning-logger.js";
import {
  createOfficialCommandAuthHeadersPort,
  createOfficialMcpAuthHeadersPort,
  type OfficialMcpAuthRequestContext,
} from "./forge-protocol/official-mcp-auth-port.js";
import {
  createOfficialCommandEndpoint,
  type OfficialCommandEndpoint,
} from "./official-command-endpoint/index.js";
import {
  createOfficialMcpTrustedOriginRegistry,
  OFFICIAL_MCP_DEV_TRUSTED_ORIGINS_ENV,
  SPARK_WORKSPACE_IDENTITY_ENV,
  resolveRuntimeSparkEndpointOrigin,
} from "@spark/shared";
import { ForgeProtocolAgentServer } from "./forge-protocol/server.js";
import { ForgeProtocolNdjsonConnection } from "./forge-protocol/transport.js";
import { cleanupProtocolRuntime } from "./forge-protocol/runtime-cleanup.js";
import { startProtocolResourceSampler } from "./forge-protocol/resource-sampler.js";
import { acquireProtocolStartupResource } from "./forge-protocol/startup-resource.js";
import { prepareSparkTelemetryEnv, shutdownSparkTelemetry } from "./telemetry-bootstrap.js";
import type { SparkProcessResourceSampler } from "./process-resource-sampler.js";

export function applyProtocolPresentationSurface(
  options: Omit<SparkAppOptions, "providerRegistry">,
  presentationSurface: PresentationSurface,
): Omit<SparkAppOptions, "providerRegistry"> {
  return {
    ...options,
    runtimeConfig: {
      ...options.runtimeConfig,
      presentationSurface,
    },
  };
}

/**
 * Once the process-level Registry is ready, it is the model fact source of the current Environment.
 *
 * The old workspace snapshot no longer participates in Provider and Model execution.
 */
export function applyProtocolProviderRegistry(
  options: Omit<SparkAppOptions, "providerRegistry">,
  providerRegistry: SparkAppOptions["providerRegistry"],
  configuredDefaultModelSelection?: ModelSelection,
): SparkAppOptions {
  return {
    ...options,
    providerRegistry,
    ...(configuredDefaultModelSelection ? { configuredDefaultModelSelection } : {}),
  };
}

export async function runForgeProtocolAgent(
  options: RunForgeProtocolAgentOptions = {},
): Promise<void> {
  if (options.prepareStorageOnly) {
    const config = createConfig({ env: options.env });
    await prepareProtocolStartupStorage({
      dbPath: getSessionDbPath(config, options.cwd),
      input: options.input ?? process.stdin,
      output: options.output ?? process.stdout,
    });
    return;
  }
  const startupStartedAt = startupNow();
  const presentationSurface = options.presentationSurface ?? "terminal";
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const loggerFactory = createNodeLoggerFactory({ env: options.env });
  const traceContext = createRootTraceContext({
    attributes: {
      entrypoint: "forge_protocol",
    },
  });
  const logger = loggerFactory.createLogger("forge").child({
    ...traceContextToLogContext(traceContext),
    module: "bootstrap.forge_protocol",
  });
  installForgeProtocolAiSdkWarningLogger(logger);
  const startupTimer = new StartupTimer(
    logger,
    {
      ...traceContextToLogContext(traceContext),
      module: "bootstrap.forge_protocol",
      startupKind: "forge_protocol_agent",
    },
    startupStartedAt,
  );
  startupTimer.start("Forge Protocol agent startup started", {
    context: { version: options.version },
    event: "forge_protocol.startup.started",
    stage: "start",
  });

  // Reason for the fix: seed+discovery used to share a 3-second budget, after which the whole process loaded no plugins until restart.
  // Measured Windows cold start: seeding official plugins takes about 3.0~3.1 seconds, so the first start after a plugin version upgrade necessarily timed out.
  // The startup budget is suspended for now: seed lock waiting is still backed by the 15-second shared lock budget; timeout degrades per-plugin back to the old cache.
  const pluginPreparation = createOfficialPluginPreparation();
  let pluginDiscovery: ReturnType<typeof createNodePluginAdapter> | undefined;
  let pluginPrewarm: Promise<void> | undefined;
  let sessionStore: SqliteSessionStore | undefined;
  let serverForCleanup: ForgeProtocolAgentServer | undefined;
  let nodeReplBrowserBroker: NodeReplBrowserBroker | undefined;
  let officialCommandEndpoint: OfficialCommandEndpoint | undefined;
  let mcpConnectionPool: McpConnectionPool | undefined;
  let credentialCipherBridge: ReturnType<typeof createProtocolCredentialCipher> | undefined;
  let mcpPort: McpPort | undefined;
  let mcpToolCatalogPort: McpToolCatalogPort | undefined;
  let mcpConfigSourceRegistry: McpConfigSourceRegistry | undefined;
  let skillCatalogSourceRegistry: SkillCatalogSourceRegistry | undefined;
  let mcpTelemetryTracker: McpTelemetryTracker | undefined;
  let mcpResourceSink: ((samples: SparkMcpResourceSample[]) => void) | undefined;
  let mcpTelemetrySink: ((event: SparkMcpTelemetryEvent) => void) | undefined;
  let processResourceSampler: SparkProcessResourceSampler | undefined;
  let providerRegistryRuntime:
    | Awaited<ReturnType<typeof startProcessProviderRegistryRuntime>>
    | undefined;
  try {
    // Database preparation comes before accounts, the Registry and telemetry, not mixing remote material waiting into the migration gate.
    const configResult = createConfig({ env: options.env });
    sessionStore = await acquireProtocolStartupResource({
      signal: options.lifecycle?.signal,
      logger,
      disposeLate: (store) => closeSessionStore(store),
      create: () =>
        openProtocolStartupStorage({
          dbPath: getSessionDbPath(configResult),
          output,
          onProgress: (progress) =>
            logger.info("SQLite startup state", {
              event: "forge_protocol.startup.storage_state",
              ...progress,
            }),
        }),
    });
    pluginDiscovery = createNodePluginAdapter({
      storageRoot: getPluginStorageRoot(
        getCliStorageRoot(resolvePath(configResult.config.storage.dir)),
      ),
    });
    pluginPrewarm = resolveSparkPlugins({
      pluginDiscovery,
      workspaceIdentity: (options.env ?? process.env)[SPARK_WORKSPACE_IDENTITY_ENV]?.trim(),
      env: options.env,
      logger,
      workingDirectory: options.cwd,
      pluginPreparation,
    }).then(
      () => undefined,
      (error: unknown) => {
        if (!pluginPreparation.signal.aborted)
          logger.warn("Plugin startup preparation failed", {
            event: "forge_protocol.plugins.prewarm.failed",
            errorType: error instanceof Error ? error.name : typeof error,
          });
      },
    );
    const runtimeEnv = options.env ?? process.env;
    options.lifecycle?.signal.throwIfAborted();
    providerRegistryRuntime = await acquireProtocolStartupResource({
      signal: options.lifecycle?.signal,
      logger,
      create: () => startProcessProviderRegistryRuntime(runtimeEnv),
      disposeLate: (runtime) => runtime.dispose(),
    });
    options.lifecycle?.signal.throwIfAborted();
    logger.info("Worker Provider Registry 已就绪", {
      accountRevision: providerRegistryRuntime.snapshot.sourceRevisions.account,
      configRevision: providerRegistryRuntime.snapshot.sourceRevisions.config,
      event: "forge_protocol.provider_registry.ready",
      module: "bootstrap.forge_protocol",
      providerCount: providerRegistryRuntime.snapshot.registry.providers.length,
    });
    const runtimeSurface = resolveProtocolRuntimeSurface(runtimeEnv);
    const telemetryEnv = await acquireProtocolStartupResource({
      signal: options.lifecycle?.signal,
      logger,
      disposeLate: () => shutdownSparkTelemetry(),
      create: () =>
        prepareSparkTelemetryEnv(runtimeEnv, {
          cliVersion: options.version,
          productVersion: options.env?.SPARK_APP_VERSION,
          runtimeSurface,
        }),
    });
    const telemetryDeviceMid = telemetryEnv.SPARK_TELEMETRY_DEVICE_MID;
    mcpTelemetryTracker =
      configResult.config.features.mcp === false
        ? undefined
        : createMcpTelemetryTracker({
            idSalt: telemetryDeviceMid ?? traceContext.traceId,
            onEvent: (event) => mcpTelemetrySink?.(event),
            onResourceSamples: (samples) => mcpResourceSink?.(samples),
          });
    // The official MCP identity header port (spec sections 7.1/7.2): the connection pool is built before the server, so a lazy holder backfills it.
    // Before the server is ready, this port returns official_auth_unavailable; HTTP tools/call goes anonymously to the server,
    // which returns a structured permission error, while stdio delivers the reason to the plugin. Connection and tool discovery are unaffected.
    let officialMcpAuthContext: OfficialMcpAuthRequestContext | undefined;
    credentialCipherBridge = createProtocolCredentialCipher(() => officialMcpAuthContext);
    const mcpCredentialStore = createSharedSparkCredentialStore({
      env: options.env,
      cipher: credentialCipherBridge.cipher,
    });
    const providerEndpointRoutingPort =
      options.providerEndpointRoutingPort ??
      resolveProcessProviderEndpointRoutingPort({
        credentialStore: mcpCredentialStore,
        appVersion: options.version,
        env: options.env,
        logger,
        network: configResult.config.network,
        sourceTitle: "electron",
      });
    // stdio official MCP has no url to validate; targetOrigin can only come from the host.
    // Must be the same expression as resolveSparkApiOrigin of trustedOrigins below, otherwise the two sides diverge.
    const resolveSparkApiOrigin = (): string =>
      resolveRuntimeSparkEndpointOrigin(options.env ?? process.env);
    const workspaceIdentity = (options.env ?? process.env)[SPARK_WORKSPACE_IDENTITY_ENV]?.trim();
    const officialMcpAuth = {
      authHeadersPort: createOfficialMcpAuthHeadersPort({
        resolveContext: () => officialMcpAuthContext,
        // workspaceKey must follow the repo convention `workspaceIdentity?.trim() || workspacePath`,
        // otherwise remote workspaces with the same path but different identities cannot be distinguished in the audit context.
        // Note: the agent process currently has no identity source, so it is mostly undefined in practice, the key degrading to path;
        // see the remaining-gaps note in official-mcp-auth-port.ts.
        // Reason for the fix: local sessions used to recompute the key by MCP working directory; managed-worktree sessions got the worktree path,
        // and the Host routing by key could not find the owning project, so official MCP authorization header requests were rejected (docs/git/worktree.md section 9.3).
        // When the session carries the key given by the protocol entry, use it directly.
        resolveWorkspace: ({ workspaceIdentity, workspacePath, workspaceKey }) => {
          const path = workspacePath ?? options.cwd;
          if (!path) return undefined;
          const identity = workspaceIdentity?.trim();
          return {
            ...(identity ? { workspaceIdentity: identity } : {}),
            workspaceKey: workspaceKey || identity || path,
            workspacePath: path,
          };
        },
      }),
      resolveSparkApiOrigin,
      ...(workspaceIdentity ? { workspaceIdentity } : {}),
      // Trust is judged on one thing: the target origin equals the current Spark API origin (https). pluginId does not participate.
      // The origin resolves at runtime (following production/test and self-hosted environments), with no hardcoded domain.
      trustedOrigins: createOfficialMcpTrustedOriginRegistry({
        devTrustedOriginsRaw: (options.env ?? process.env)[OFFICIAL_MCP_DEV_TRUSTED_ORIGINS_ENV],
        resolveSparkApiOrigin,
      }),
    };
    // The proxy endpoint of official plugin command processes (technical plan 5.8): the CLI holds no credentials; the endpoint fetches the
    // identity header from the host per request and forwards to forge-server. Same origin expression and network config as official MCP.
    const endpointEnv = options.env ?? process.env;
    officialCommandEndpoint = createOfficialCommandEndpoint({
      resolveHeaders: createOfficialCommandAuthHeadersPort({
        resolveContext: () => officialMcpAuthContext,
        logger,
      }).resolveHeaders,
      resolveSparkApiOrigin,
      env: endpointEnv,
      appVersion: endpointEnv.SPARK_APP_VERSION?.trim() || options.version,
      fetch: createMcpTransportFetch({ env: endpointEnv, network: configResult.config.network }),
      logger,
    });
    const activeOfficialCommandEndpoint = officialCommandEndpoint;
    // MCP elicitation belongs to the protocol server session; the pool is created before the server, the port binding deferred.
    let elicitationServer: {
      requestMcpElicitation: McpElicitationPort["requestElicitation"];
      handleMcpNotification: McpNotificationPort["onNotification"];
    } | null = null;
    mcpConnectionPool =
      configResult.config.features.mcp === false
        ? undefined
        : createMcpAdapterConnectionPool({
            mcpOAuth: { credentialStore: mcpCredentialStore },
            elicitation: {
              requestElicitation: (request, elicitationOptions) =>
                elicitationServer
                  ? elicitationServer.requestMcpElicitation(request, elicitationOptions)
                  : Promise.resolve({ action: "decline" as const }),
            },
            // Server notifications are likewise deferred-bound to the protocol server.
            notifications: {
              onNotification: (notification) =>
                elicitationServer?.handleMcpNotification(notification),
            },
            clientVersion: options.version ?? "0.0.0",
            env: options.env,
            logger,
            network: {
              httpProxy: configResult.config.network.httpProxy,
              noProxy: configResult.config.network.noProxy,
              caCertFile: configResult.config.network.caCertFile,
            },
            nodeFallback: resolveMcpNodeFallbackProvider({
              cliStorageRoot: getCliStorageRoot(resolvePath(configResult.config.storage.dir)),
              logger,
            }),
            officialMcpAuth,
            telemetry: mcpTelemetryTracker,
            workingDirectory: options.cwd,
          });
    mcpPort = mcpConnectionPool?.acquireLease({ leaseId: "protocol-settings" });
    mcpToolCatalogPort = mcpConnectionPool
      ? createInMemoryMcpToolCatalog({ platform: process.platform })
      : undefined;
    // Sessions in the same CLI process share the MCP config watcher and disk reads; before the fix each session built its own.
    mcpConfigSourceRegistry = createMcpConfigSourceRegistry({ logger });
    // Sessions of the same workspace in the same CLI process share the skill directory watcher and disk reads, same rule as the MCP config source.
    skillCatalogSourceRegistry = createSkillCatalogSourceRegistry({ logger });
    const activeProviderRegistryRuntime = providerRegistryRuntime;
    const protocolCliStorageRoot = getCliStorageRoot(resolvePath(configResult.config.storage.dir));
    const modelSelectionFacade = createNodeModelSelectionFacade(
      activeProviderRegistryRuntime.runtime.registryService,
    );
    options.lifecycle?.signal.throwIfAborted();
    const server = (serverForCleanup = new ForgeProtocolAgentServer({
      createSparkApp: (appOptions = {}) =>
        createSparkApp({
          ...applyProtocolProviderRegistry(
            applyProtocolPresentationSurface(appOptions, presentationSurface),
            activeProviderRegistryRuntime.runtime.registryService,
            activeProviderRegistryRuntime.configuredDefaultModelSelection,
          ),
          // Only reads the in-process applied snapshot; no extra Host RPC for subtasks, and no model swapping in ModelFactory.
          resolveEffectiveModelSelection: (selection) => {
            const view = modelSelectionFacade.getView(undefined, undefined, { selection });
            return {
              effectiveSelection: view.effectiveSelection ?? null,
              selectionIssue: view.selectionIssue,
            };
          },
          env: {
            ...telemetryEnv,
            ...appOptions.env,
            ...(telemetryDeviceMid ? { SPARK_TELEMETRY_DEVICE_MID: telemetryDeviceMid } : {}),
          },
          ...(nodeReplBrowserBroker ? { nodeReplBrowserBroker } : {}),
          ...(mcpConnectionPool
            ? {
                mcpPortFactory: () =>
                  mcpConnectionPool!.acquireLease({
                    leaseId: appOptions.sessionId,
                    sessionId: appOptions.sessionId,
                  }),
              }
            : {}),
          mcpToolCatalogPort,
          mcpConfigSourceRegistry,
          skillCatalogSourceRegistry,
          // Desktop interactive entry: the first request does not wait for all MCP servers; automatic task rounds still wait, changed by the runtime.
          mcpStartupPolicy: "background",
          providerEndpointRoutingPort,
          officialCommandEnv: (sessionId, workspace, observer) =>
            activeOfficialCommandEndpoint.envForSession(sessionId, workspace, observer),
          sourceTitle: "electron",
          onToolExecResource: (params) =>
            connection.send({ method: forgeProtocolNotifications.toolExecResource, params }),
        }),
      pluginPreparation,
      pluginDiscovery,
      cwd: options.cwd,
      env: options.env,
      loggerFactory,
      mcpPort,
      mcpTelemetry: mcpTelemetryTracker,
      sessionStore,
      sessionDataFiles: createNodeSessionDataFiles({
        cliStorageRoot: protocolCliStorageRoot,
        // The same function as memory resolution of the session runtime; the deleted directory is exactly the one the CLI reads and writes.
        memoryRoot: ({ workspacePath, workspaceIdentity }) =>
          getProjectMemoryRoot(protocolCliStorageRoot, workspacePath, workspaceIdentity),
      }),
      syncAccountProviderConfig: activeProviderRegistryRuntime.syncAccountProviderConfig,
      refreshProviderRegistry: async (reason) => {
        await activeProviderRegistryRuntime.runtime.registryService.refresh(reason);
      },
      version: options.version,
    }));
    officialMcpAuthContext = server.officialMcpAuthRequestContext;
    elicitationServer = server;
    if (configResult.config.features.mcp !== false) {
      nodeReplBrowserBroker = createNodeReplBrowserBroker({
        browserControlPort: server.browserControlPort,
        logger,
        platform: process.platform,
      });
      const broker = nodeReplBrowserBroker;
      await acquireProtocolStartupResource({
        signal: options.lifecycle?.signal,
        logger,
        create: () => broker.ready,
      });
    }
    const connection = new ForgeProtocolNdjsonConnection({
      signal: options.lifecycle?.signal,
      clearPostResponseMessages: () => server.clearPostResponseMessages(),
      handleMessage: (message) => server.handleMessage(message),
      input,
      logger,
      onTransportClosed: (error) => server.disconnectClient(error),
      output,
      takePostResponseBatch: (requestId) => server.takePostResponseBatch(requestId),
    });
    server.setNotificationSink((notification) => connection.send(notification));
    mcpResourceSink = (samples) =>
      connection.send({
        method: forgeProtocolNotifications.mcpResourceSamples,
        params: samples,
      });
    mcpTelemetrySink = (event) => {
      // The five-minute resource notification replaces the old memory notification; the orphan facts inside the tracker still keep the original criterion.
      if (event.kind === "memory") return;
      connection.send({
        method: forgeProtocolNotifications.mcpTelemetry,
        params: event,
      });
    };
    connection.start();
    mcpTelemetryTracker?.start();
    processResourceSampler = startProtocolResourceSampler(
      server,
      (message) => connection.send(message),
      logger,
    );
    startupTimer.complete("Forge Protocol agent startup completed", {
      event: "forge_protocol.startup.completed",
      stage: "total",
    });
    scheduleStartupLogRetentionCleanup(loggerFactory, logger);
    await connection.waitForClose();
  } catch (error) {
    options.lifecycle?.requestShutdown(
      error instanceof Error ? error : new Error("Protocol runtime failed", { cause: error }),
    );
    startupTimer.fail("Forge Protocol agent startup failed", error, {
      event: "forge_protocol.startup.failed",
      stage: "total",
    });
    throw error;
  } finally {
    credentialCipherBridge?.dispose();
    options.lifecycle?.requestShutdown();
    await officialCommandEndpoint?.close().catch((error: unknown) => {
      logger.warn("Official command endpoint close failed", {
        error: error instanceof Error ? error.message : String(error),
        event: "forge_protocol.official_command_endpoint.close_failed",
      });
    });
    await cleanupProtocolRuntime({
      logger,
      deadlineAt: options.lifecycle?.deadlineAt,
      server: serverForCleanup,
      pluginPreparation: {
        dispose: async () => {
          pluginDiscovery?.dispose();
          await pluginPreparation.dispose();
          await pluginPrewarm;
        },
      },
      processResourceSampler,
      mcpTelemetryTracker,
      nodeReplBrowserBroker,
      mcpPort,
      mcpConnectionPool,
      sessionStore,
      providerRegistryRuntime,
    });
    // Session close steps have a time limit; sessions not fully closed do not release the config view; force-closed after cleanup, watcher handles do not block process exit.
    mcpConfigSourceRegistry?.close();
    skillCatalogSourceRegistry?.close();
    logger.info("Forge Protocol agent shutdown completed", {
      ...traceContextToLogContext(traceContext),
      event: "forge_protocol.shutdown.completed",
      module: "bootstrap.forge_protocol",
      status: "completed",
    });
  }
}

function resolveProtocolRuntimeSurface(
  env: NodeJS.ProcessEnv,
): "desktop_local_host" | "remote_workspace_host" {
  // Bug root cause: the entry used to unconditionally overwrite the Host-injected value, classifying remote SSH/WSL/container Traces as local Desktop.
  return env.SPARK_TELEMETRY_RUNTIME_SURFACE?.trim() === "remote_workspace_host"
    ? "remote_workspace_host"
    : "desktop_local_host";
}

/** Credential encryption/decryption of the builtin CLI only delegates to the connected Host; falling back to local system-store reads after failure is forbidden. */
function createProtocolCredentialCipher(
  resolveContext: () => OfficialMcpAuthRequestContext | undefined,
) {
  const bridge = createCredentialCipherBridge((request) => {
    const context = resolveContext();
    if (!context) throw new Error("Credential cipher host is unavailable");
    void context
      .requestClient(
        forgeProtocolMethods.interactionRequestCredentialCipher,
        request,
        credentialCipherReplySchema,
        {},
      )
      .then(
        (reply) => bridge.receive(reply),
        () =>
          bridge.receive({
            requestId: request.requestId,
            result: {
              ok: false,
              error: {
                code: "CREDENTIAL_SECURE_STORAGE_UNAVAILABLE",
                message: "Credential cipher host is unavailable",
              },
            },
          }),
      );
  });
  return bridge;
}
