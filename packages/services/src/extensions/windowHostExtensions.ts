import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  ChannelClient,
  ChannelServer,
  Emitter,
  MessagePortProtocol,
  ProxyChannel,
  type Event,
  type IDisposable,
  type MessagePortLike,
} from "@spark/rpc";
import {
  EXTENSION_HOST_CHANNEL,
  EXTENSION_WINDOW_CHANNEL,
  applyContributionMessage,
  contributionMessageSchema,
  executeCommandInputSchema,
  decideExtensionActivationInputSchema,
  describeExtensionEnableInputSchema,
  extensionEnvSchema,
  getExtensionRecentActionsInputSchema,
  grantExtensionInputSchema,
  revokeExtensionInputSchema,
  notificationsShowResultSchema,
  setExtensionNotificationsInputSchema,
  extensionViewInputSchema,
  getExtensionLogsInputSchema,
  grantsCover,
  provideMentionItemsInputSchema,
  resolvePluginManifest,
  resolvedScopeSchema,
  viewRequestInputSchema,
  workbenchReportSchema,
  type ContributionSnapshot,
  type ExtensionDeclaration,
  type ExtensionDeclarations,
  type ExtensionGrantsSnapshot,
  type ExtensionHostStatus,
  type ExtensionLogEntry,
  type ExtensionLogsSnapshot,
  type ExtensionStaticTable,
  type ExtensionWindowToMainMessage,
  type IExtensionHostChannel,
  type MainToExtensionWindowMessage,
  type StaticPlugin,
} from "@spark/shared/extension-host";
import type { PluginSandboxHandle, PluginSandboxRegisterInput } from "@spark/shared/mcp-apps";
import type { IPluginManagementService } from "#src/plugins/pluginManagement.js";
import type { IModelSelectionService } from "#src/model-provider/providerFacadeServices.js";
import type { PluginMutationSucceededEvent } from "#src/plugins/pluginManagementService.js";
import type { PluginUserOptionsReader } from "#src/spark-agent/pluginHostQueriesClient.js";
import type { ISparkAgentService } from "#src/spark-agent/sparkAgent.js";
import type { AppControlServiceHandle } from "#src/app-control/contract.js";
import { createServiceLogger } from "#src/logger/serviceLogger.js";
import {
  createCapabilityGateway,
  createCapabilityHandlers,
  type CapabilityGrantFacts,
} from "#src/extensions/capabilityGateway.js";
import { createContextPump } from "#src/extensions/contextPump.js";
import { createExtensionDraftRelay } from "#src/extensions/draftRelay.js";
import { createEnvState } from "#src/extensions/envState.js";
import { createGenerationPump } from "#src/extensions/generationPump.js";
import { createModelsBackend } from "#src/extensions/modelsBackend.js";
import { readPluginManifest } from "#src/extensions/manifestReader.js";
import { createMentionItemsRouter } from "#src/extensions/mentionItems.js";
import { createAuditLog } from "#src/extensions/auditLog.js";
import { createGrantsStore } from "#src/extensions/grantsStore.js";
import { createGrantRequestRelay } from "#src/extensions/grantRequestRelay.js";
import { createNotificationRelay } from "#src/extensions/notificationRelay.js";
import { createPluginProjects } from "#src/extensions/pluginProjects.js";
import { createSessionsBackend } from "#src/extensions/sessionsBackend.js";
import { createSessionReads } from "#src/extensions/sessionReads.js";
import { createSessionControls } from "#src/extensions/sessionControls.js";
import type { ExtensionTaskRowsSource } from "#src/extensions/sessionListPump.js";
import { createSettingsBackend } from "#src/extensions/settingsBackend.js";
import { createExtensionViewRelay } from "#src/extensions/viewRelay.js";
import { createWorkbenchState } from "#src/extensions/workbenchState.js";
import type {
  ExtensionsContributionsMessage,
  IExtensionsService,
} from "#src/extensions/contract.js";
import type { IExtensionViewsService } from "#src/extensions/views/contract.js";
import type { IExtensionGrantsService } from "#src/extensions/grants/contract.js";
import type { IProjectService } from "#src/project/contract.js";

// The Window Host's extension facade implementation (docs/plugins/extension-host.md sections 3.4, 3.5, 13, 16.1):
// - The only owner of the static table: the owner of the plugin manifest is the CLI; after reading the user-level enabled plugins, read and validate each plugin.json,
//   push the whole thing to the Renderer; push only valid, compatible extension declarations to the extension process. Re-read on startup, on plugin management success, and on reload.
// - Connect the extension process by generation (the L1 port arranged by Main), keep only the latest contribution table snapshot (run state and dynamic values) and forward it to the Renderer.
// - The owner of the extension process state is Main: received via parentPort and forwarded to the Renderer.
// - The owner of the log buffer is also Main (section 16.8): appended batches and snapshot replies are only forwarded, with no copy kept.
// - Capability gateway: the only server side of the extension-window channel; the backends are the Renderer report, the two data pumps and the view relay.

export interface WindowHostExtensionsDeps {
  /** Read the plugin manifest (static table, settings.*); settings.update writes the user layer via configurePlugin (section 18.1 H1). */
  pluginManagement: Pick<IPluginManagementService, "listPlugins" | "configurePlugin">;
  /**
   * The source of the data pumps: context composition and generation rate are both produced by the CLI (section 3.4); the session read connection uses it as the base to build the connection scope (section 17.5).
   * Passed only within this process.
   */
  agent: ISparkAgentService;
  /** The Window Host controller's task projection (session list pump, section 17.5): passed only within this process. When absent, the list subscription reports unavailable. */
  taskRows?: ExtensionTaskRowsSource;
  /** The sandbox registration of extension views (Host -> Main). When absent, extension views are unavailable. */
  registerSandbox?: (input: PluginSandboxRegisterInput) => Promise<PluginSandboxHandle>;
  /** The local directory used to read the user-level plugin manifest (the same source as the Agent's fallback cwd). */
  inventoryWorkspacePath: string;
  /**
   * The reader of the settings.get capability (section 16.7): inside the Window Host process, includes sensitive values, and is not on any RPC channel.
   * When undefined it is handled as an old CLI (only non-sensitive values).
   */
  userOptionsReader: PluginUserOptionsReader | undefined;
  /**
   * The backend of session capabilities (section 17.2): the facade handed out by createLocalServices via onAppControlServiceCreated.
   * Passed only within this process, not on any RPC channel. When undefined, session capabilities report unavailable.
   */
  appControl: AppControlServiceHandle | undefined;
  /** Plugin project (section 17.4, P3c-2): the local Host's project service, on the same saveProject path as the sidebar 'New project'. */
  projects: Pick<IProjectService, "readProjects" | "saveProject">;
  /** The source of the models.list capability (section 18.1 H9): the same view as the input box model picker. When absent it reports unavailable. */
  modelSelection?: Pick<IModelSelectionService, "getView">;
  /** This service's data directory (`~/.spark/v2/extensions`): the grant records grants.json and the audit directory audit/ (sections 17.7, 17.8). */
  dataDir: string;
  postToMain(message: ExtensionWindowToMainMessage): void;
}

export interface WindowHostExtensions {
  readonly service: IExtensionsService;
  /** The extension view facade: the same state as service (the same view relay), on another channel. */
  readonly viewsService: IExtensionViewsService;
  /** The authorization facade (section 17.7): the same state as service, on another channel; registered only on the desktop local Host. */
  readonly grantsService: IExtensionGrantsService;
  /** The Window Host service is ready: read the static table, and ask Main to make the connection. */
  announceReady(): void;
  /** Main's L0 message: pair carries a wrapped port. */
  receiveControl(
    message: MainToExtensionWindowMessage,
    port?: { port: MessagePortLike; onClose(listener: () => void): void },
  ): void;
  /**
   * A plugin management operation succeeded (install, uninstall, enable/disable, configure): re-read the static table and re-push the extension declarations; a user-layer configure or reset
   * additionally notifies that plugin's settings.onDidChange (section 16.7).
   */
  refreshInventory(change?: PluginMutationSucceededEvent): void;
  dispose(): void;
}

interface Connection {
  gen: number;
  protocol: MessagePortProtocol;
  server: ChannelServer;
  client: ChannelClient;
  host: IExtensionHostChannel;
  subscription: IDisposable;
}

export function createWindowHostExtensions(deps: WindowHostExtensionsDeps): WindowHostExtensions {
  // Created only inside the Window Host (Node): module top level reachable by the Renderer cannot call createServiceLogger.
  const logger = createServiceLogger("extensions");
  const contributions = new Emitter<ExtensionsContributionsMessage>();
  const hostStatus = new Emitter<ExtensionHostStatus>();
  const logs = new Emitter<ExtensionLogEntry[]>();
  /** In-flight log snapshot requests: Main replies as soon as it receives, paired by requestId; when this service is destroyed they fail together, with no timeout. */
  const logRequests = new Map<
    string,
    { resolve(snapshot: ExtensionLogsSnapshot): void; reject(error: Error): void }
  >();
  let status: ExtensionHostStatus = { state: "starting", gen: 0 };
  let snapshot: ContributionSnapshot | null = null;
  let table: ExtensionStaticTable = { rev: 0, plugins: [] };
  /** Generated from the same read; null while the manifest has not finished reading, and no empty declaration is pushed to the extension process. */
  let declarations: ExtensionDeclarations | null = null;
  let connection: Connection | null = null;
  /** Re-read and push are serialized: a push at connection time is queued after an in-flight re-read, so the extension process always receives the latest declaration. */
  let staticChain: Promise<void> = Promise.resolve();
  let disposed = false;
  const workbench = createWorkbenchState();
  const env = createEnvState();
  const contextPump = createContextPump({ agent: deps.agent, workbench, logger });
  const generationPump = createGenerationPump({ agent: deps.agent, workbench, logger });
  const views = createExtensionViewRelay({
    connection: () => (connection ? { gen: connection.gen, host: connection.host } : null),
    staticTable: () => table,
    workbench,
    ...(deps.registerSandbox ? { registerSandbox: deps.registerSandbox } : {}),
    logger,
  });
  const settings = createSettingsBackend({
    reader: deps.userOptionsReader,
    pluginManagement: deps.pluginManagement,
    inventoryWorkspacePath: deps.inventoryWorkspacePath,
    logger,
  });
  const drafts = createExtensionDraftRelay({ logger });
  const provideMentionItems = createMentionItemsRouter({
    staticTable: () => table,
    connection: () => (connection ? { gen: connection.gen, host: connection.host } : null),
    agent: deps.agent,
    logger,
  });
  // The only owner of user authorization (grants.json) and the audit log (sections 17.7, 17.8).
  const grants = createGrantsStore({ filePath: join(deps.dataDir, "grants.json"), logger });
  const audit = createAuditLog({ dir: join(deps.dataDir, "audit"), logger });
  const sessions = createSessionsBackend({
    appControl: deps.appControl,
    currentGen: () => connection?.gen ?? null,
    covers: (pluginId, grant) => grants.covers(pluginId, grant),
    audit,
    logger,
  });
  // Session read connection (section 17.5): the list pump, per-session shared mirrors and readRows; the connection scope follows the extension process generation.
  const reads = createSessionReads({
    agent: deps.agent,
    sessions,
    taskRows: deps.taskRows,
    localSourceServerId: () => deps.appControl?.sourceServerId,
    currentGen: () => connection?.gen ?? null,
    // Range check of interaction subscriptions (section 17.12): sessions in the plugin project. controls is created below, and is ready by the time of the call.
    controlScope: (pluginId, session) => controls.assertScope(pluginId, session),
    logger,
  });
  /** The signal for the gateway to recheck open subscriptions that need authorization: authorization state change, static table re-issue. */
  const grantFactsChanged = new Emitter<void>();
  const grantsSubscription = grants.onDidChange(() => grantFactsChanged.fire());
  const models = createModelsBackend({ modelSelection: deps.modelSelection, logger });
  const grantState = (pluginId: string) =>
    grants.snapshot().plugins.find((plugin) => plugin.pluginId === pluginId);
  const grantRequests = createGrantRequestRelay({ state: grantState, logger });
  const notifications = createNotificationRelay({
    staticTable: () => table,
    grantState,
    logger,
  });
  // Plugin projects are read and written only through the existing project service (section 17.4): the name comes from the static table and the data directory from the extension declaration (H6), both the same manifest this service reads.
  const pluginProjects = createPluginProjects({
    projects: deps.projects,
    plugin(pluginId) {
      const entry = table.plugins.find((plugin) => plugin.pluginId === pluginId);
      if (!entry) return null;
      const dataPath = declarations?.plugins.find(
        (plugin) => plugin.pluginId === pluginId,
      )?.dataPath;
      return { name: entry.name, ...(dataPath ? { dataPath } : {}) };
    },
    sourceServerId: () => deps.appControl?.sourceServerId,
    logger,
  });
  // Answer approvals, questions and switch permission mode (section 17.12): full access = the manifest declared sessions.fullAccess and the user granted it.
  const controls = createSessionControls({
    agent: deps.agent,
    reads,
    sessions,
    pluginProjects,
    fullAccess(pluginId) {
      const declared = grantFacts.declared(pluginId);
      if (!declared || !grantsCover(declared.grants, "sessions.fullAccess")) return "not-declared";
      return grants.covers(pluginId, "sessions.fullAccess") ? "granted" : "not-granted";
    },
    logger,
  });
  const handlers = createCapabilityHandlers({
    workbench,
    env,
    context: contextPump,
    generation: generationPump,
    models,
    views,
    settings,
    sessions,
    pluginProjects,
    reads,
    controls,
    drafts,
    grantRequests,
    notifications,
  });
  // The two facts the gateway uses to check authorization: the manifest declaration comes from the static table (this service is the owner), and the user authorization from the grant records.
  const grantFacts: CapabilityGrantFacts = {
    declared(pluginId) {
      const extension = table.plugins.find((plugin) => plugin.pluginId === pluginId)?.extension;
      return extension?.state === "ok"
        ? { grants: extension.grants, protocols: extension.protocols }
        : null;
    },
    granted: (pluginId, grant) => grants.covers(pluginId, grant),
    onDidChange: grantFactsChanged.event,
  };

  const detach = (reason: string) => {
    const current = connection;
    if (!current) return;
    connection = null;
    // View instances belong to this generation of the extension process: void them together, and tabs are rebuilt on the new generation.
    views.detach();
    // Session calls of the old generation (wait is at most 300 seconds) are aborted together: the result no longer has a receiver.
    sessions.abortAll();
    // The read connection scope and mirrors belong to this generation: release them together (scope.dispose() unsubscribes everything).
    reads.detach();
    current.subscription.dispose();
    current.server.dispose();
    current.client.dispose();
    current.protocol.disconnect();
    logger.info(undefined, `extension host detached gen=${current.gen} (${reason})`);
    if (snapshot) {
      snapshot = null;
      contributions.fire({ kind: "detached" });
    }
  };

  /** Queue onto the serial chain; returns the result of this step (a failure logs one warn as usual, and the chain is not interrupted). */
  const enqueueStatic = (label: string, task: () => Promise<void>): Promise<void> => {
    const run = staticChain.then(task);
    staticChain = run.catch((error: unknown) => {
      logger.warn(undefined, `${label} failed`, {
        message: error instanceof Error ? error.message : String(error),
      });
    });
    return run;
  };

  /** The manifest read most recently: after an activation-confirmation decision changes, it can be re-published without re-reading the plugin manifest (section 17.7). */
  let resolvedPlugins: Array<{ entry: StaticPlugin; declaration: ExtensionDeclaration | null }> =
    [];

  /**
   * Publish the static table and extension declarations from the most recently read manifest. Plugins waiting for activation confirmation (pending) and those that chose not to activate (declined)
   * do not enter the extension declarations, and this entry of the static table carries activation (section 17.7, P3b).
   */
  const publishStatic = (reason: string) => {
    table = {
      rev: table.rev + 1,
      plugins: resolvedPlugins.map(({ entry }) => {
        const activation = grants.activationHold(entry.pluginId);
        return activation ? { ...entry, activation } : entry;
      }),
    };
    declarations = {
      plugins: resolvedPlugins.flatMap(({ entry, declaration }) =>
        declaration && !grants.activationHold(entry.pluginId) ? [declaration] : [],
      ),
    };
    logger.info(
      undefined,
      `static table rev=${table.rev} plugins=${table.plugins.length} extensions=${declarations.plugins.length} held=${table.plugins.filter((plugin) => plugin.activation).length} items=${table.plugins.reduce((count, plugin) => count + plugin.slotItems.length, 0)} (${reason})`,
    );
    contributions.fire({ kind: "static", table });
    grantFactsChanged.fire();
  };

  /**
   * Confirmation after installing from the plugin store and before activation (section 17.7, P3b): the success signal of an install has no plugin id, so it is judged by the static table.
   * A newly appearing plugin whose extension is valid and which has main is not activated at first when another plugin already holds effective session permission, and is recorded as pending.
   */
  const holdNewlyInstalled = async (
    resolved: typeof resolvedPlugins,
    previousIds: ReadonlySet<string>,
  ) => {
    for (const { entry } of resolved) {
      const extension = entry.extension;
      if (previousIds.has(entry.pluginId) || extension?.state !== "ok" || !extension.main) continue;
      if (grants.activationHold(entry.pluginId)) continue;
      const holders = grants.holders(entry.pluginId);
      if (holders.length === 0) continue;
      try {
        await grants.holdActivation(entry.pluginId, entry.version);
        logger.info(
          undefined,
          `extension activation held plugin=${entry.pluginId} holders=${holders.length} (installed while other extensions hold session grants)`,
        );
      } catch (error) {
        logger.warn(undefined, `hold extension activation failed plugin=${entry.pluginId}`, {
          code: (error as { code?: unknown } | null)?.code,
        });
      }
    }
  };

  /** Read the plugin manifest and each plugin's plugin.json, and replace the whole static table and extension declarations (section 16.1). */
  const readStaticTable = async (reason: string, options: { installed?: boolean } = {}) => {
    // Compute the static table after the grant records are read: the extension declarations pushed afterwards activate the extension, and session calls at activation must see the existing authorization.
    await grants.ready;
    const result = await deps.pluginManagement.listPlugins({
      workspacePath: deps.inventoryWorkspacePath,
      configScope: "user",
    });
    // Extensions recognize only user-level enablement (section 13): workspace-level enablement does not activate extension code; an unmaterialized plugin package has no readable manifest.
    const plugins = result.plugins.filter(
      (plugin) =>
        plugin.enabled &&
        plugin.enabledSource !== "workspace" &&
        plugin.packageStatus !== "missing",
    );
    const resolved = await Promise.all(
      plugins.map(async (plugin) =>
        resolvePluginManifest(
          {
            pluginId: plugin.id,
            name: plugin.name,
            ...(plugin.version ? { version: plugin.version } : {}),
            rootPath: plugin.rootPath,
            ...(plugin.dataPath ? { dataPath: plugin.dataPath } : {}),
          },
          await readPluginManifest(plugin.rootPath),
        ),
      ),
    );
    if (disposed) return;
    const previousIds = new Set(table.plugins.map((plugin) => plugin.pluginId));
    // Recompute authorization by the new manifest (plugin update: no growth means no asking, growth means pending authorization, shrinkage means narrowing); plugins whose effective tiers shrank have in-flight calls aborted.
    for (const pluginId of grants.reconcile({
      rev: table.rev,
      plugins: resolved.map(({ entry }) => entry),
    }))
      sessions.abortPlugin(pluginId);
    if (options.installed) await holdNewlyInstalled(resolved, previousIds);
    if (disposed) return;
    resolvedPlugins = resolved;
    // Manifest problems are logged once per plugin (a re-read happens only when the plugin manifest changes and on reload, so the frequency is low).
    for (const { entry } of resolved) {
      const extension = entry.extension;
      if (extension && extension.state !== "ok") {
        logger.warn(
          undefined,
          `extension ${extension.state} ${entry.pluginId}: ${extension.reason}${extension.state === "invalid" ? ` (${extension.path})` : ""}`,
        );
      }
      for (const problem of entry.problems) {
        logger.warn(
          undefined,
          `manifest item unusable ${entry.pluginId} ${problem.path}: ${problem.reason}`,
        );
      }
      for (const ignored of entry.ignored) {
        logger.info(
          undefined,
          `manifest ignored ${entry.pluginId} ${ignored.path}: ${ignored.reason}`,
        );
      }
    }
    publishStatic(reason);
  };

  const pushDeclarations = async () => {
    const target = connection;
    const current = declarations;
    if (!target || !current) return;
    await target.host.setDeclarations(current);
    logger.info(
      undefined,
      `declarations pushed gen=${target.gen} extensions=${current.plugins.length}`,
    );
  };

  const refreshStatic = (reason: string, options: { installed?: boolean } = {}) =>
    enqueueStatic("refresh extension static table", async () => {
      await readStaticTable(reason, options);
      await pushDeclarations();
    });

  const attach = (gen: number, port: MessagePortLike, onClose: (listener: () => void) => void) => {
    detach(`replaced by gen=${gen}`);
    const protocol = new MessagePortProtocol(port);
    const server = new ChannelServer(protocol, "extension-window");
    server.registerChannel(
      EXTENSION_WINDOW_CHANNEL,
      ProxyChannel.fromService(createCapabilityGateway(handlers, grantFacts, logger, gen)),
    );
    const client = new ChannelClient(protocol);
    const host = ProxyChannel.toService<IExtensionHostChannel>(
      client.getChannel(EXTENSION_HOST_CHANNEL),
    );
    const subscription = host.onDynamicContributions(undefined)((raw) => {
      if (connection?.gen !== gen) return;
      const parsed = contributionMessageSchema.safeParse(raw);
      if (!parsed.success) {
        logger.warn(undefined, `dropped an invalid contribution message gen=${gen}`);
        return;
      }
      const next = applyContributionMessage(snapshot, parsed.data);
      if (!next) {
        logger.debug(undefined, `dropped a stale contribution message gen=${gen}`);
        return;
      }
      snapshot = next;
      if (parsed.data.kind === "snapshot") {
        logger.info(
          undefined,
          `contributions snapshot gen=${next.gen} rev=${next.rev} extensions=${next.extensions.length}`,
        );
      }
      contributions.fire(parsed.data);
    });
    connection = { gen, protocol, server, client, host, subscription };
    views.attach(gen, host);
    onClose(() => {
      if (connection?.protocol === protocol) detach(`port closed gen=${gen}`);
    });
    logger.info(undefined, `extension host paired gen=${gen}`);
    // A new generation receives one declaration: queued after an in-flight re-read, so the push is always the latest; while the manifest has not finished reading, it is pushed after the re-read completes.
    void enqueueStatic("push extension declarations", pushDeclarations);
  };

  const service: IExtensionsService = {
    onDynamicContributions: () =>
      ((listener: (message: ExtensionsContributionsMessage) => void) => {
        listener({ kind: "static", table });
        listener(snapshot ?? { kind: "detached" });
        return contributions.event(listener);
      }) satisfies Event<ExtensionsContributionsMessage>,
    onDynamicHostStatus: () =>
      ((listener: (next: ExtensionHostStatus) => void) => {
        listener(status);
        return hostStatus.event(listener);
      }) satisfies Event<ExtensionHostStatus>,
    async executeCommand(input) {
      const parsed = executeCommandInputSchema.parse(input);
      const target = connection;
      if (!target) throw new Error("extension host is not connected");
      await target.host.executeCommand(parsed);
    },
    provideMentionItems: (input) =>
      provideMentionItems(provideMentionItemsInputSchema.parse(input)),
    async reload() {
      logger.info(undefined, "reload extensions requested");
      // First ask Main to restart: not waiting for the manifest read, so it takes effect immediately even when the extension process is hung or stopped. The push at the new generation's connection is queued
      // after this re-read, and what it gets is the declaration after the re-read.
      deps.postToMain({ type: "extension-host/reload" });
      refreshStatic("reload");
    },
    async reportWorkbench(report) {
      const parsed = workbenchReportSchema.parse(report);
      workbench.report(parsed);
      // Report only when the pane or focus changes, so the frequency is low.
      logger.info(
        undefined,
        `workbench report sessions=${parsed.sessions.length} drafts=${parsed.sessions.filter((session) => session.isDraft).length}`,
      );
    },
    async reportEnv(next) {
      const parsed = extensionEnvSchema.parse(next);
      // Report only when the language changes, so the frequency is low.
      logger.info(undefined, `env report locale=${parsed.locale}`);
      env.report(parsed);
    },
    getLogs(input) {
      const parsed = getExtensionLogsInputSchema.parse(input ?? {});
      if (disposed) return Promise.reject(new Error("extensions service disposed"));
      const requestId = randomUUID();
      return new Promise<ExtensionLogsSnapshot>((resolve, reject) => {
        logRequests.set(requestId, { resolve, reject });
        try {
          deps.postToMain({ type: "extension-host/logs-request", requestId, ...parsed });
        } catch (error) {
          logRequests.delete(requestId);
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      });
    },
    onDynamicLogs: () => logs.event,
  };

  /** Grant and revoke each record one audit row (section 17.8). */
  const auditGrantChange = (
    pluginId: string,
    capability: "grants.grant" | "grants.revoke",
    tiers: readonly string[],
  ) =>
    audit.append({
      gen: connection?.gen ?? null,
      pluginId,
      capability,
      ...(tiers.includes("sessions.fullAccess")
        ? { grant: "sessions.fullAccess" as const }
        : tiers.includes("sessions.write")
          ? { grant: "sessions.write" as const }
          : tiers.includes("sessions.read")
            ? { grant: "sessions.read" as const }
            : tiers.includes("notifications")
              ? { grant: "notifications" as const }
              : {}),
      outcome: "ok",
    });

  const revokeGrants = async (pluginId: string, reason: string) => {
    const revoked = await grants.revoke(pluginId, (tiers) =>
      auditGrantChange(pluginId, "grants.revoke", tiers),
    );
    sessions.abortPlugin(pluginId);
    if (revoked.length === 0) return;
    logger.info(
      undefined,
      `extension grants revoked plugin=${pluginId} tiers=${revoked.join(",")} (${reason})`,
    );
  };

  const grantsService: IExtensionGrantsService = {
    onDynamicGrants: () =>
      ((listener: (snapshot: ExtensionGrantsSnapshot) => void) => {
        listener(grants.snapshot());
        return grants.onDidChange(listener);
      }) satisfies Event<ExtensionGrantsSnapshot>,
    async grant(input) {
      const parsed = grantExtensionInputSchema.parse(input);
      const granted = await grants.grant(parsed.pluginId, parsed.grants, (tiers) =>
        auditGrantChange(parsed.pluginId, "grants.grant", tiers),
      );
      logger.info(
        undefined,
        `extension grants granted plugin=${parsed.pluginId} tiers=${granted.join(",")}`,
      );
    },
    async revoke(input) {
      await revokeGrants(revokeExtensionInputSchema.parse(input).pluginId, "user");
    },
    async describeEnable(input) {
      const { pluginId } = describeExtensionEnableInputSchema.parse(input);
      const holders = grants.holders(pluginId);
      if (holders.length === 0) return { confirm: false, holders: [] };
      // Only plugins with extension code (valid, compatible, with main) need confirmation: after other plugins are enabled, no code runs in the extension process.
      const result = await deps.pluginManagement.listPlugins({
        workspacePath: deps.inventoryWorkspacePath,
        configScope: "user",
      });
      const plugin = result.plugins.find((candidate) => candidate.id === pluginId);
      if (!plugin || plugin.packageStatus === "missing") return { confirm: false, holders };
      const { entry } = resolvePluginManifest(
        { pluginId, name: plugin.name, rootPath: plugin.rootPath },
        await readPluginManifest(plugin.rootPath),
      );
      const hasCode = entry.extension?.state === "ok" && Boolean(entry.extension.main);
      return { confirm: hasCode, holders };
    },
    async getRecentActions(input) {
      const parsed = getExtensionRecentActionsInputSchema.parse(input);
      return { entries: await audit.recent(parsed.pluginId, parsed.limit) };
    },
    async decideActivation(input) {
      const { pluginId, allow } = decideExtensionActivationInputSchema.parse(input);
      // On the same serial chain as the static table re-read: after the decision is written to grants.json, re-issue the static table and declarations by the most recent manifest.
      await enqueueStatic("decide extension activation", async () => {
        if (!(await grants.decideActivation(pluginId, allow)))
          throw new Error("the extension is not waiting for activation");
        logger.info(
          undefined,
          `extension activation ${allow ? "allowed" : "declined"} plugin=${pluginId}`,
        );
        publishStatic(allow ? "activation allowed" : "activation declined");
        await pushDeclarations();
      });
    },
    async setNotificationsEnabled(input) {
      const { pluginId, enabled } = setExtensionNotificationsInputSchema.parse(input);
      const changed = await grants.setNotificationsEnabled(pluginId, enabled, async () => {
        await audit.append({
          gen: connection?.gen ?? null,
          pluginId,
          capability: enabled ? "grants.notifications.on" : "grants.notifications.off",
          grant: "notifications",
          outcome: "ok",
        });
      });
      if (changed) {
        logger.info(
          undefined,
          `extension notifications ${enabled ? "on" : "off"} plugin=${pluginId}`,
        );
      }
    },
    onDynamicGrantRequests: () => grantRequests.onRequests,
    async ackGrantRequest(ack) {
      grantRequests.ack(ack);
    },
  };

  const viewsService: IExtensionViewsService = {
    prepareView: (input) =>
      views.prepareView({
        ...input,
        scope: resolvedScopeSchema.parse(input.scope),
        ...(input.input ? { input: extensionViewInputSchema.parse(input.input) } : {}),
      }),
    viewRequest: (input) => views.viewRequest(viewRequestInputSchema.parse(input)),
    closeView: (input) => views.closeView(input.instanceId),
    onDynamicViewNotifications: (input) => views.onViewNotifications(input.instanceId),
    onDynamicViewOpenRequests: () => views.onOpenRequests,
    async ackViewOpen(ack) {
      views.ackOpen(ack);
    },
    onDynamicDraftRequests: () => drafts.onRequests,
    async ackDraftRequest(ack) {
      drafts.ack(ack);
    },
    onDynamicNotificationRequests: () => notifications.onRequests,
    async ackNotificationRequest(ack) {
      notifications.ack({
        requestId: ack.requestId,
        result: notificationsShowResultSchema.parse(ack.result),
      });
    },
  };

  return {
    service,
    viewsService,
    grantsService,
    announceReady() {
      refreshStatic("startup");
      deps.postToMain({ type: "extension-host/window-ready" });
    },
    receiveControl(message, port) {
      if (disposed) return;
      if (message.type === "extension-host/logs") {
        logs.fire(message.entries);
        return;
      }
      if (message.type === "extension-host/logs-snapshot") {
        const request = logRequests.get(message.requestId);
        if (!request) return;
        logRequests.delete(message.requestId);
        request.resolve({ entries: message.entries, lastSeq: message.lastSeq });
        return;
      }
      if (message.type === "extension-host/status") {
        status = message.status;
        // The extension process is not running: the old generation's connection and snapshot are void.
        if (message.status.state !== "running") detach(`status ${message.status.state}`);
        hostStatus.fire(status);
        return;
      }
      if (!port) {
        logger.warn(undefined, `extension host pair message without a port gen=${message.gen}`);
        return;
      }
      attach(message.gen, port.port, port.onClose);
    },
    refreshInventory(change) {
      // Uninstall deletes the grant record (section 17.7); disabling does not. Delete the record first, then re-read the static table.
      if (change?.action === "uninstall" && change.pluginId) {
        void revokeGrants(change.pluginId, "uninstall").catch((error: unknown) => {
          logger.warn(undefined, "remove extension grants on uninstall failed", {
            code: (error as { code?: unknown } | null)?.code,
          });
        });
      }
      // The record of activation confirmation (section 17.7, P3b): uninstall deletes it; user-layer re-enable also deletes it (confirmed before enabling on the settings page).
      // Queued before the re-read (the same serial chain), so the declarations after the re-read include this plugin.
      const clearHold =
        change?.pluginId &&
        (change.action === "uninstall" ||
          (change.action === "enable" && change.scope !== "workspace"))
          ? change.pluginId
          : null;
      if (clearHold) {
        void enqueueStatic("clear extension activation hold", async () => {
          if (await grants.clearActivation(clearHold))
            logger.info(undefined, `extension activation hold cleared plugin=${clearHold}`);
        });
      }
      refreshStatic("plugins changed", { installed: change?.action === "install" });
      // Extensions recognize only the user layer (section 13): the configuration of workspace scope does not change the value of settings.get.
      if (
        change?.pluginId &&
        (change.action === "configure" || change.action === "reset_config") &&
        change.scope !== "workspace"
      ) {
        settings.notifyChanged(change.pluginId);
      }
    },
    dispose() {
      disposed = true;
      detach("window host disposed");
      views.dispose();
      contextPump.dispose();
      generationPump.dispose();
      workbench.dispose();
      env.dispose();
      settings.dispose();
      reads.dispose();
      grantsSubscription.dispose();
      grantFactsChanged.dispose();
      grants.dispose();
      drafts.dispose();
      grantRequests.dispose();
      notifications.dispose();
      contributions.dispose();
      hostStatus.dispose();
      for (const request of logRequests.values()) {
        request.reject(new Error("extensions service disposed"));
      }
      logRequests.clear();
      logs.dispose();
    },
  };
}
