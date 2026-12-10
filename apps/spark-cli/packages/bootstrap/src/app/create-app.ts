import { createWorkspaceMcpTrust } from "../workspace-mcp-trust/index.js";
import { createAppMcpConfigurationSource } from "./dynamic-mcp-config.js";
import { createAppSkillPort } from "./dynamic-skill-catalog.js";
import { subagentProfilesFromSnapshot } from "../runtime-subagents/index.js";
import { CliDefaultSelection } from "./cli-default-selection.js";
import {
  createCliSessionControlRuntime,
  type CliSessionControlRuntime,
} from "../cli-session-control/index.js";
import type { SessionControlBinding } from "@spark/core/session-control";
import { isAbsolute, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import {
  createInMemorySessionEventStore,
  createNodeToolArtifactStore,
} from "@spark/adapters/storage";
import { createNodeLoggerFactory } from "@spark/adapters/logging";
import {
  createConfigWithPluginMigrations,
  resolvePath,
  resolveWorkspaceHookTrustIdentityForWorkspace,
} from "@spark/adapters/config";
import {
  createNodeExecutionAdapter,
  resolveEffectiveBashShellSelection,
} from "@spark/adapters/exec";
import { createNodeFileSystemAdapter } from "@spark/adapters/fs";
import { createNodeWebFetchHttpClientAdapter } from "@spark/adapters/http";
import { createJimpImageProcessorAdapter } from "@spark/adapters/image";
import { createPopplerPdfDocumentAdapter } from "@spark/adapters/pdf";
import { createNodeSessionMailboxAdapter } from "@spark/adapters/mailbox";
import {
  createNodeContextSourceAdapter,
  setGitContextSharingEnabled,
} from "@spark/adapters/context";
import { createMcpAdapter } from "@spark/adapters/mcp";
import {
  AgentRuntime,
  normalizeAgentProfiles,
  PermissionService,
  buildPluginReferenceCatalog,
  writeWorkflowDraft,
  type AmendWorkflowRunSettingsInput,
  type ResumeSessionResult,
} from "@spark/core";
import { createModelTelemetry } from "@spark/telemetry";
import {
  createRootTraceContext,
  ModelRequestSessionFeature,
  traceContextToLogContext,
  type TraceContext,
  type SessionId,
  createSessionId,
  createSessionEvent,
  SessionEventType,
  type ExecutionShellSelection,
  type MessageId,
} from "@spark/contracts";
import { isRemoteWorkspaceIdentity, resolveSparkRuntimeEnv } from "@spark/shared";
import {
  SPARK_ATTACHMENT_FAULT_CODES,
  SparkAttachmentFaultError,
} from "@spark/shared/zcode-protocol-v4";

import { createModelAdapter } from "../model-factory.js";
import { StartupTimer, startupNow } from "../startup-logging.js";
import { scheduleStartupLogRetentionCleanup } from "../log-retention.js";
import type {
  PrepareUserExecutionBoundary,
  ResumeOptions,
  SparkApp,
  SparkAppOptions,
} from "./types.js";
import {
  createConfigCliOverrides,
  isMessageEnabled,
  resolveEffectiveLocale,
  resolveEffectiveConfigResult,
} from "./app-config-options.js";
import {
  getCliStorageRoot,
  getModelIoDir,
  getSubagentOutputRootDir,
  projectIdFromDirectory,
} from "./paths.js";
import {
  asInputHistoryStore,
  asLocalSettingStore,
  openStartupSessionStore,
  readProjectPermissionMode,
  readSessionModelSelection,
} from "./session-store.js";
import { createWorkflowFacade } from "./workflow-facade.js";
import { createInputFacade } from "./input-facade.js";
import { createPluginFacadeForApp } from "./plugin-facade.js";
import { resolvePluginRuntimeFeatures } from "./plugin-runtime-features.js";
import { OFFICIAL_VISUALIZE_PLUGIN_ID } from "./official-plugin-definitions.js";
import { createSessionFacade } from "./session-facade.js";
import { resolveAppRuntimeConfig, runtimeConfigLogContext } from "./runtime-config.js";
import { resolveBundledSkillRoots } from "./bundled-skills.js";
import { resolveMcpNodeFallbackProvider } from "./mcp-node-fallback.js";
import { createWorkspaceHookRuntimeSecurity } from "./workspace-hook-trust.js";
import { createScriptWorkflowBridge } from "./script-workflow-methods.js";
import {
  createDynamicWorkflowRunService,
  isDynamicWorkflowTaskLinkStore,
  resolveDynamicWorkflowJournalStore,
} from "./dynamic-workflow-run-service.js";
import {
  getWorkflowConcurrencyGovernor,
  isLoopbackBaseUrl,
  setWorkflowLocalProviderResolver,
} from "./workflow-concurrency-governor.js";
import { createDynamicWorkflowSnippetService } from "./dynamic-workflow-snippet-service.js";
import { createModelCatalogPort } from "./model-catalog-port.js";
import { createDynamicWorkflowRunProgressSink } from "./dynamic-workflow-run-progress-sink.js";
import { createScriptWorkflowAgentRuntime } from "./script-workflow-child-runtime.js";
import { workflowActorModelPolicy } from "./workflow-actor-model.js";
import {
  workflowActorInteractionDescription,
  workflowActorPermissionPolicy,
} from "./workflow-actor-permission.js";
import { startWorkflowQuotaAutoResume } from "./dynamic-workflow-quota-resume.js";
import { workflowActorToolPolicy } from "./workflow-actor-tools.js";
import {
  createNodeReplBrowserBroker,
  type NodeReplBrowserBroker,
} from "./node-repl-browser-broker.js";
import { resolveBuiltInNodeReplMcpServers } from "./built-in-node-repl.js";
import { resolveSparkCustomCommandPrompt } from "../custom-command-prompt.js";
import { resolveSparkBuiltinPromptCommandInvocation } from "../builtin-prompt-command.js";
import { BUILTIN_WORKFLOW_COMMAND_NAME } from "../builtin-workflow-command.js";
import {
  loadPluginAgentTemplates,
  resolvePluginAgentProfiles,
  loadSparkAgentProfiles,
} from "../subagents.js";
import { createRuntimeAiSdkModelExecutionConfig } from "../model-config.js";
import { withOfficialCommandEnv } from "../official-command-endpoint/index.js";
import { ApiProviderModelRuntime } from "./provider-registry-model-runtime.js";
import {
  completeAppStartup,
  debugRuntimeConfigResolved,
  markConfigurationLoaded,
  markMcpAdapterInitialized,
  markRuntimeConstructed,
  markStorageAdaptersInitialized,
  resolveStartupPlugins,
  startAppStartup,
} from "./startup-marks.js";

function decodePromptAttachmentDataUrl(
  content: string,
  fallbackMime: string,
  maxBytes: number,
): { bytes: Uint8Array; mediaType: string } {
  const commaIndex = content.indexOf(",");
  const headerParts =
    content.slice(0, "data:".length).toLowerCase() === "data:" && commaIndex >= 0
      ? content.slice("data:".length, commaIndex).split(";")
      : [];
  const mediaType = (headerParts.shift()?.trim() || fallbackMime).split(";", 1)[0]!.toLowerCase();
  const payload = commaIndex >= 0 ? content.slice(commaIndex + 1) : "";
  if (
    headerParts.at(-1)?.trim().toLowerCase() !== "base64" ||
    !/^[A-Za-z0-9+/]*={0,2}$/u.test(payload) ||
    payload.length % 4 !== 0
  ) {
    throw new Error("fault.attachment.previewArtifactInvalid");
  }
  if (
    !mediaType.startsWith("image/") &&
    !mediaType.startsWith("video/") &&
    mediaType !== "application/pdf" &&
    // Root cause: text material reuses the upload artifact, but the original data URL decoder only accepted media, so a legitimate preview was rejected a second time.
    !(
      mediaType === "text/plain" &&
      fallbackMime.split(";", 1)[0]?.trim().toLowerCase() === "text/plain"
    )
  ) {
    throw new Error("fault.attachment.previewNotMedia");
  }
  const bytes = Buffer.from(payload, "base64");
  if (bytes.byteLength > maxBytes) {
    throw new Error("fault.attachment.previewTooLarge");
  }
  return { bytes, mediaType };
}

export async function createSparkApp(options: SparkAppOptions): Promise<SparkApp> {
  if (!options?.providerRegistry) {
    throw new Error("createSparkApp requires a Provider Registry");
  }
  const startupStartedAt = startupNow();
  const appVersion = options.version ?? "0.0.0";
  const sessionId = options.sessionId ?? createSessionId();
  const traceContext = options.traceContext ?? createRootTraceContext({ sessionId });
  const workingDirectory = resolve(options.runtimeConfig?.workingDirectory ?? process.cwd());
  // Hook Trust identity (D23): a managed worktree normalizes to the source repo path; snapshot and Trust record share that key.
  // createConfig is a synchronous function, while the resolver must read the .git link asynchronously, so compute it here first and pass it in.
  const workspaceHookTrustIdentity = await resolveWorkspaceHookTrustIdentityForWorkspace({
    workspacePath: workingDirectory,
    ...(options.runtimeConfig?.memory?.workspaceIdentity?.trim()
      ? { workspaceIdentity: options.runtimeConfig.memory.workspaceIdentity.trim() }
      : {}),
    ...(options.env ? { env: options.env } : {}),
  });
  const configResult = resolveEffectiveConfigResult(
    await createConfigWithPluginMigrations({
      env: options.env,
      projectConfigPath: options.projectConfigPath,
      workingDirectory,
      workspaceIdentity: options.runtimeConfig?.memory?.workspaceIdentity,
      workspaceHookTrustIdentity,
      skipUserConfig: options.skipUserConfig,
      userConfigPath: options.userConfigPath,
      cliOverrides: createConfigCliOverrides(options),
    }),
    options,
  );
  const loggerFactory = options.loggerFactory ?? createNodeLoggerFactory({ env: options.env });
  const logger = loggerFactory.createLogger("zcode").child({
    ...traceContextToLogContext(traceContext),
    module: "bootstrap",
  });
  const startupTimer = new StartupTimer(
    logger,
    {
      ...traceContextToLogContext(traceContext),
      module: "bootstrap",
      startupKind: "zcode_app",
    },
    startupStartedAt,
  );
  startAppStartup({
    hasInjectedModelAdapter: options.modelAdapter !== undefined,
    resume: options.resume === true,
    startupTimer,
  });
  markConfigurationLoaded({
    configResult,
    startupTimer,
  });
  const modelLogger = loggerFactory.createLogger("zcode").child({
    ...traceContextToLogContext(traceContext),
    module: "adapters.model",
  });
  const modelTelemetry = createModelTelemetry({
    owner: options.telemetryOwner,
    sessionId,
  });
  let nodeReplBrowserBroker: NodeReplBrowserBroker | undefined;
  let ownedNodeReplBrowserBroker: NodeReplBrowserBroker | undefined;
  let providerModelRuntime: ApiProviderModelRuntime | undefined;
  let standaloneSessionControl: CliSessionControlRuntime | undefined;
  let mcpConfigurationSource:
    | Awaited<ReturnType<typeof createAppMcpConfigurationSource>>
    | undefined;
  let skillCatalogPending: ReturnType<typeof createAppSkillPort> | undefined;
  try {
    const storageRoot = resolvePath(configResult.config.storage.dir);
    const cliStorageRoot = getCliStorageRoot(storageRoot);
    const modelIoDir = getModelIoDir(
      cliStorageRoot,
      resolveSparkRuntimeEnv(options.env ?? process.env) === "development",
    );
    // Initialization and the parent turn must use the same Host source, avoiding the other definition of CLI storage.dir vanishing on the first turn.
    const hostSubagentSnapshot = await options.readSubagentRuntimeConfig?.({
      signal: new AbortController().signal,
      traceContext,
    });
    const zcodeSubagentProfileOutcome = hostSubagentSnapshot
      ? subagentProfilesFromSnapshot(hostSubagentSnapshot)
      : await loadSparkAgentProfiles({
          logger,
          storageRoot,
          workingDirectory,
          additionalDirectories: options.additionalDirectories,
        });
    const sparkSubagentProfiles = zcodeSubagentProfileOutcome.profiles;
    const pluginOutcome = await resolveStartupPlugins({
      cliStorageRoot,
      configResult,
      env: options.env,
      logger,
      options,
      startupTimer,
      workingDirectory,
    });
    // The skill package bundled with the CLI (dynamic-workflows etc.): belongs to no plugin; the user cannot disable or uninstall it.
    const bundledSkillRoots = resolveBundledSkillRoots({ cliStorageRoot, logger });
    const pluginTemplates = loadPluginAgentTemplates({ logger, plugins: pluginOutcome.plugins });
    const pluginSubagentProfiles =
      hostSubagentSnapshot?.kind === "built-in-fallback"
        ? []
        : resolvePluginAgentProfiles(
            {
              logger,
              plugins: pluginOutcome.plugins,
              reservedProfileNames: sparkSubagentProfiles.map((profile) => profile.name),
              modelSelectionOverrides:
                zcodeSubagentProfileOutcome.pluginAgentModelSelectionOverrides,
            },
            pluginTemplates,
          ).profiles;
    const pluginRuntimeFeatures = resolvePluginRuntimeFeatures(pluginOutcome);
    const builtInMcpServers = resolveBuiltInNodeReplMcpServers({
      pluginOutcome,
      workingDirectory,
    });
    // The user directory was already migrated in place before the loader; no in-memory compatibility bypass may be added for project/plugin old identities.
    const subagentProfiles = [...sparkSubagentProfiles, ...pluginSubagentProfiles];
    const ownsSessionStore = options.sessionStore === undefined;
    const sessionStore =
      options.sessionStore ?? (await openStartupSessionStore(configResult, startupTimer));
    // A standalone CLI/TUI also registers the holding relationship, so other App processes cannot misjudge not-loaded as globally idle.
    if (ownsSessionStore) await sessionStore.registerSessionRuntime?.(sessionId);
    let sessionControl = options.sessionControl;
    let standaloneRootProvenance: "new-independent-root" | "unverified-history" =
      "unverified-history";
    if (options.standaloneSessionControl) {
      if (
        sessionControl ||
        options.runtimeConfig?.parentSessionId ||
        options.runtimeConfig?.workspaceIdentity
      ) {
        throw new Error("Standalone session control requires an independent local CLI root");
      }
      // borrowed only describes the app.close responsibility; a newly created root already has a unique startup owner and should keep rename/send ability.
      // resume or reusing a history ID proves no standalone origin; a history must not be upgraded to a writable target just because the current process holds the runtime.
      if (options.resume !== true && !(await sessionStore.getSession(sessionId))) {
        standaloneRootProvenance = "new-independent-root";
      }
      const workspace = { kind: "cli" as const, workspacePath: workingDirectory };
      const bindRoot = (rootId: SessionId): SessionControlBinding => ({
        kind: "cli",
        control: standaloneSessionControl!.control,
        context: () => ({
          callerId: rootId,
          rootSession: { ...workspace, sessionId: rootId },
          allowedScopes: [workspace],
          // A standalone CLI read requires no owner: list/read may access the local CLI session store, while writes still look only at allowedScopes.
          readAnyLocalSession: true,
        }),
      });
      standaloneSessionControl = createCliSessionControlRuntime({
        workspace,
        sessionStore,
        createRootApp: async (request) => {
          // A new root only borrows infrastructure and standalone CLI config, never expanding the actor runtimeConfig, yolo or approval results.
          const target = await createSparkApp({
            sessionId: request.sessionId,
            resume: request.resume,
            traceContext: request.traceContext,
            sessionStore,
            sessionControl: bindRoot(request.sessionId),
            // Bug root cause: a background root originally passed no interaction port, Core fell back to rejecting the broker, tools needing approval were refused outright,
            // and the user never saw the ask. Changed to share the same ask channel of the launcher (TUI approval queue / headless reject);
            // only the channel is shared, not approval results; the permission mode stays pinned to build.
            permissionBroker: options.permissionBroker,
            providerRegistry: options.providerRegistry,
            configuredDefaultModelSelection: options.configuredDefaultModelSelection,
            providerEndpointRoutingPort: options.providerEndpointRoutingPort,
            providerRuntimeHeadersPort: options.providerRuntimeHeadersPort,
            readReplyLanguage: options.readReplyLanguage,
            modelAdapter: options.modelAdapter,
            env: options.env,
            skipUserConfig: options.skipUserConfig,
            userConfigPath: options.userConfigPath,
            version: options.version,
            runtimeConfig: {
              workingDirectory: request.cwd,
              taskType: request.resume ? "fork" : "interactive",
              mode: "build",
            },
          });
          if (request.model) {
            try {
              await target.setModel(request.model);
            } catch (error) {
              await target.close?.();
              throw error;
            }
          }
          return target;
        },
      });
      sessionControl = bindRoot(sessionId);
    }
    const localSettingStore = asLocalSettingStore(sessionStore);
    // The project identity of a managed-worktree session (permission project_id, project memory) maps back to the source repo path, inheriting the same resolver
    // as Hook Trust (docs/git/worktree.md section 6.6.3). A remote workspace Trust identity is
    // an opaque identity rather than a directory, keeping derivation by working directory; on mapping failure the resolver already fell back to the working directory.
    const projectDirectory =
      !options.runtimeConfig?.memory?.workspaceIdentity?.trim() &&
      workspaceHookTrustIdentity !== workingDirectory
        ? workspaceHookTrustIdentity
        : undefined;
    const projectID = projectIdFromDirectory(projectDirectory ?? workingDirectory);
    const persistedMode = options.runtimeConfig?.mode
      ? undefined
      : readProjectPermissionMode(localSettingStore, projectID);
    const browserControlPort = options.browserControlPort;
    // Fetched concurrently with the MCP config source: both read disk independently, never waiting on each other. When skillPort is injected (tests), no live catalog is built.
    skillCatalogPending =
      configResult.config.features.skill && configResult.config.skills.enabled && !options.skillPort
        ? createAppSkillPort({
            options,
            configResult,
            pluginOutcome,
            bundledSkillRoots,
            cliStorageRoot,
            workingDirectory,
            logger,
          })
        : undefined;
    // Attach handling first: when the MCP fetch fails, the rejection of the skill catalog does not become an unhandled rejection.
    skillCatalogPending?.catch(() => undefined);
    mcpConfigurationSource = await createAppMcpConfigurationSource({
      options,
      configResult,
      runtimeFeatures: pluginRuntimeFeatures,
      pluginOutcome,
      builtInMcpServers,
      cliStorageRoot,
      workingDirectory,
      logger,
      getNodeReplBrowserBroker: () => {
        if (!browserControlPort || pluginRuntimeFeatures.browserUse !== true) return undefined;
        return (nodeReplBrowserBroker ??=
          options.nodeReplBrowserBroker ??
          (ownedNodeReplBrowserBroker = createNodeReplBrowserBroker({
            browserControlPort,
            logger,
            platform: options.platform,
          })));
      },
    });
    const catalogSkillPort = await skillCatalogPending;
    const configuredMcpServers =
      mcpConfigurationSource?.getSnapshot().servers ?? options.runtimeConfig?.mcp?.servers ?? {};
    const { runtimeConfig, untrustedProjectMcpServers } = resolveAppRuntimeConfig({
      cliStorageRoot,
      configResult,
      options,
      persistedMode,
      pluginHooks: pluginOutcome.hooks,
      mcpConfiguration: mcpConfigurationSource?.getSnapshot() ??
        options.runtimeConfig?.mcp ?? { enabled: false, servers: {} },
      pluginRuntimeFeatures,
      builtInSubagentModelSelectionOverrides:
        zcodeSubagentProfileOutcome.builtInModelSelectionOverrides,
      subagentOutputRootDir: getSubagentOutputRootDir(cliStorageRoot),
      subagentProfiles,
      storageRoot,
      workingDirectory,
      workspaceIdentity: options.runtimeConfig?.memory?.workspaceIdentity,
    });
    // Gen UI context used to be injected solely by the host directory, polluting model requests after the plugin was disabled; reuse the resolved plugin enable state.
    if (
      !pluginOutcome.plugins.some(
        (plugin) => plugin.id === OFFICIAL_VISUALIZE_PLUGIN_ID && plugin.enabled,
      )
    ) {
      runtimeConfig.genUiOutputRoot = undefined;
    }
    if (projectDirectory) runtimeConfig.projectDirectory = projectDirectory;
    // The protocol entry gives the key of the workspace the session belongs to (a managed-worktree session = the project); MCP tool calls and official MCP
    // authorization headers take it as identity, never recomputed by working directory (docs/git/worktree.md section 9.3).
    if (options.workspaceKey) runtimeConfig.workspaceKey = options.workspaceKey;
    startupTimer.mark("Spark runtime configuration resolved", {
      context: runtimeConfigLogContext(runtimeConfig, workingDirectory),
      event: "bootstrap.app.startup.runtime_config.completed",
      stage: "resolve_runtime_config",
    });
    // Plugin conversation references: the identity catalog is frozen once at App (Session runtime)
    // creation. Cold recovery rebuilds App and naturally gets the new catalog; an existing Session does not hot-load a new Plugin.
    const pluginReferenceCatalog = buildPluginReferenceCatalog(pluginOutcome.plugins);
    runtimeConfig.pluginReferenceCatalog = pluginReferenceCatalog;
    let runtime: AgentRuntime | undefined;
    const cliDefaultSelection =
      options.modelSelectionMode === "cli-default"
        ? new CliDefaultSelection(runtimeConfig.modelSelection)
        : undefined;
    const workspaceHookRuntimeSecurity = createWorkspaceHookRuntimeSecurity({
      appVersion,
      logger,
      projectConfigPath: options.projectConfigPath,
      policy: options.workspaceHookPolicy,
      policyProvider: options.workspaceHookPolicyProvider,
      reviewHost: options.workspaceHookReviewHost,
      ...(options.env ? { env: options.env } : {}),
      // The outward workspaceKey: the protocol entry passes the key of the workspace the session belongs to (managed-worktree session = project);
      // standalone CLI defaults to the old rule: remote identity first, otherwise the working directory.
      workspaceKey:
        options.workspaceKey ??
        (options.runtimeConfig?.memory?.workspaceIdentity?.trim() || workingDirectory),
      workspaceHookTrustEnabled: options.workspaceHookTrustEnabled,
      runtimeRoot: configResult.sources.project.workspaceHookRuntimeRoot ?? {
        // The fallback takes effect only when config-factory has no export (theoretically impossible).
        // This once unconditionally rebuilt runtimeRoot from the single layer runtimeConfig.hooks, inconsistent with
        // the config-factory derivation across all layers default/user/project/env/cli,
        // making the review snapshot and the toggle rebuild produce different bundleDigests,
        // and "toggle during review" was misreported as workspace_hooks_snapshot_mismatch.
        enabled: runtimeConfig.hooks?.enabled === true,
        timeoutMs: runtimeConfig.hooks?.timeoutMs ?? 60_000,
        maxOutputBytes: runtimeConfig.hooks?.maxOutputBytes ?? 32_768,
      },
      sessionId,
      snapshot: configResult.sources.project.workspaceHookSnapshot,
      userConfigPath: configResult.sources.user.path,
      workingDirectory,
      ...(options.workspaceHookReviewHost
        ? {
            emitReviewEvent: async (event) => {
              if (!runtime) throw new Error("Spark runtime is not initialized yet.");
              await runtime.appendEvent(
                createSessionEvent(event.type, sessionId, event.payload, {
                  traceId: traceContext.traceId,
                }),
                traceContext,
              );
            },
            emitAdmissionEvent: async (event) => {
              if (!runtime) throw new Error("Spark runtime is not initialized yet.");
              await runtime.appendEvent(
                createSessionEvent(event.type, sessionId, event.payload, {
                  traceId: traceContext.traceId,
                }),
                traceContext,
              );
            },
          }
        : {}),
    });
    const permissionService = new PermissionService({
      allowedTools: new Set(configResult.config.permission.allowedTools),
      autoApproveHighRisk: configResult.config.permission.autoApproveHighRisk,
      disallowedTools: new Set(configResult.config.permission.disallowedTools),
      allowMediumRiskInAutoMode: configResult.config.permission.allowMediumRiskInAuto,
    });
    const inputHistoryStore = options.inputHistoryStore ?? asInputHistoryStore(sessionStore);
    const artifactStore =
      options.artifactStore ??
      createNodeToolArtifactStore({
        imageCacheRootDir: join(storageRoot, "cli", "image-cache"),
        pdfCacheRootDir: join(storageRoot, "cli", "pdf-cache"),
        rootDir: join(storageRoot, "cli", "artifacts"),
        videoCacheRootDir: join(storageRoot, "cli", "video-cache"),
      });
    const imageProcessorPort = options.imageProcessorPort ?? createJimpImageProcessorAdapter();
    const messageEnabled = isMessageEnabled(options.env ?? process.env);
    const sessionMailboxPort =
      options.sessionMailboxPort ??
      (messageEnabled
        ? createNodeSessionMailboxAdapter({
            rootDir: resolvePath(
              (options.env ?? process.env).SPARK_MAILBOX_ROOT ?? "~/.spark/mailbox",
            ),
          })
        : undefined);
    markStorageAdaptersInitialized({
      cliStorageRoot,
      hasInjectedArtifactStore: options.artifactStore !== undefined,
      hasInjectedSessionStore: options.sessionStore !== undefined,
      startupTimer,
      storageRoot,
    });
    const rawMcpPort =
      options.mcpPort ??
      // The MCP switch can be turned on by a config hot update, so the port is always created, never omitted by the startup-time switch.
      options.mcpPortFactory?.({ workingDirectory }) ??
      createMcpAdapter({
        clientVersion: appVersion,
        env: options.env,
        logger,
        network: {
          httpProxy: configResult.config.network.httpProxy,
          noProxy: configResult.config.network.noProxy,
          caCertFile: configResult.config.network.caCertFile,
        },
        nodeFallback: resolveMcpNodeFallbackProvider({ cliStorageRoot, logger }),
        workingDirectory,
      });
    const mcpPort = createWorkspaceMcpTrust({
      workingDirectory,
      workspaceIdentity: options.runtimeConfig?.memory?.workspaceIdentity,
      userConfigPath: options.userConfigPath,
      projectConfigPath: options.projectConfigPath,
      skipUserConfig: options.skipUserConfig,
      env: options.env,
      onAdmissionChanged: async (payload) => {
        if (!runtime) return;
        await runtime.appendEvent(
          createSessionEvent(SessionEventType.WorkspaceMcpAdmissionUpdated, sessionId, payload, {
            traceId: traceContext.traceId,
          }),
          traceContext,
        );
      },
    }).guard(rawMcpPort);
    const ownsMcpPort = options.mcpPort === undefined && mcpPort !== undefined;
    const baseExecutionPort =
      options.executionPort ??
      createNodeExecutionAdapter({
        onToolExecResource: options.onToolExecResource,
        network: {
          httpProxy: configResult.config.network.httpProxy,
          noProxy: configResult.config.network.noProxy,
          caCertFile: configResult.config.network.caCertFile,
        },
        outputRootDir: join(storageRoot, "cli", "exec"),
        bashOutputTempDir: tmpdir(),
        processEnv: options.env ?? process.env,
      });
    // This app serves only one session: its child processes uniformly carry the official command endpoint env of this session.
    const officialCommandEnv = options.officialCommandEnv;
    const officialCommandIdentity = options.runtimeConfig?.memory?.workspaceIdentity;
    const officialCommandWorkspace = {
      workspacePath: workingDirectory,
      ...(officialCommandIdentity ? { workspaceIdentity: officialCommandIdentity } : {}),
    };
    const executionPort = officialCommandEnv
      ? withOfficialCommandEnv(
          baseExecutionPort,
          () =>
            officialCommandEnv(sessionId, officialCommandWorkspace, {
              onSiteDeploymentRequested: () => {
                runtime?.recordSessionFeature({ feature: ModelRequestSessionFeature.SiteDeploy });
              },
            }),
          logger,
        )
      : baseExecutionPort;
    const ownsExecutionPort = options.executionPort === undefined;
    const pdfDocumentPort =
      options.pdfDocumentPort ?? createPopplerPdfDocumentAdapter({ executionPort });
    // browser-use control port: available only when the host (desktop) injects it, no local fallback (a pure CLI has no browser foundation).
    const fileSystemPort = options.fileSystemPort ?? createNodeFileSystemAdapter();
    const httpClientPort =
      options.httpClientPort ??
      createNodeWebFetchHttpClientAdapter({
        env: options.env ?? process.env,
        timeoutMs: configResult.config.network.timeout,
        proxyUrl: configResult.config.network.httpProxy,
        noProxy: configResult.config.network.noProxy,
        caCertFile: configResult.config.network.caCertFile,
      });
    const providerEndpointRoutingPort = options.providerEndpointRoutingPort;
    markMcpAdapterInitialized({
      configuredMcpServers,
      hasInjectedMcpPort: options.mcpPort !== undefined,
      mcpEnabled: runtimeConfig.mcp?.enabled !== false,
      startupTimer,
      trustedMcpServerCount: Object.keys(runtimeConfig.mcp?.servers ?? {}).length,
    });
    debugRuntimeConfigResolved({
      configResult,
      logger,
      runtimeConfig,
    });
    const getRuntime = (): AgentRuntime => {
      if (!runtime) throw new Error("Spark runtime is not initialized yet.");
      return runtime;
    };
    let resumePrepared = false;
    const resolveDefaultShellSelection = async (): Promise<ExecutionShellSelection> =>
      (
        await resolveEffectiveBashShellSelection({
          env: options.env ?? process.env,
          platform: options.platform ?? process.platform,
        })
      ).selection;
    let initialShellSelectionPromise: Promise<ExecutionShellSelection> | undefined;
    const resolveInitialShellSelection = (): Promise<ExecutionShellSelection> => {
      initialShellSelectionPromise ??= (async () =>
        (await options.resolveInitialBashShellSelection?.()) ??
        (await resolveDefaultShellSelection()))();
      return initialShellSelectionPromise;
    };
    const initializeSessionShellEnvironment = async (): Promise<void> => {
      getRuntime().initializeSessionShellEnvironmentIfNeeded(await resolveInitialShellSelection());
    };

    const restorePersistedModelSelection = async (): Promise<
      ResumeSessionResult["modelSelection"]
    > => {
      const registry = options.providerRegistry;
      let selection: ResumeSessionResult["modelSelection"];
      try {
        // Database startup already ran versioned migrations; recovery only reads the new fields, never re-migrating per session.
        selection = await readSessionModelSelection(sessionStore, sessionId);
      } catch (error) {
        // A read/parse failure of the selected entry must not drag down the independent history recovery; leave the real storage error,
        // never reading old messages or a default model to mask the failure.
        logger.warn("Session model selection restore failed", {
          error: error instanceof Error ? error.message : String(error),
          event: "session.model_selection.restore_failed",
          sessionId,
        });
      }
      const validation = selection && registry.validateSelection(selection);
      if (selection && validation && !validation.ok) {
        // Observation: a validation failure only affects the runtime binding, not the saved intent; but once unbound, sending only execution-scoped
        // acceleration turns later would never get a chance to re-bind. It was once silently nulled inside the 600ms window where the Registry was just ready and account entitlements unresolved,
        // surfacing only when the acceleration card expired and the degradation found no fallback target, with this step invisible in the logs.
        logger.warn("Session model selection restored but not bound to the runtime", {
          event: "session.model_selection.restore_unbound",
          modelId: selection.modelId,
          providerId: selection.providerId,
          sessionId,
          validationCode: validation.code,
        });
      }
      // Checking only whether the model exists would re-bind a selection with a missing level / deleted into Runtime,
      // canceling the unbound initialization. History recovery does not require an executable model; only a complete selection may bind.
      getRuntime().setSessionModelSelection(validation?.ok ? selection : undefined);
      cliDefaultSelection?.set(validation?.ok ? selection : undefined);
      // The recovery result is the saved intent, not an execution binding. Nulling it / deleting the level here once left the Host
      // Selection View unable to get the original intent, and unresolvable even after account switch and config recovery.
      return selection;
    };

    const resumeFromStore = async (resumeOptions?: ResumeOptions): Promise<ResumeSessionResult> => {
      const runtime = getRuntime();
      const unsubscribe = resumeOptions?.onEvent
        ? runtime.subscribeEvents({ onSessionEvent: resumeOptions.onEvent })
        : undefined;

      try {
        const resumeTraceContext = resumeOptions?.traceContext ?? traceContext;
        const modelSelection = await restorePersistedModelSelection();
        await initializeSessionShellEnvironment();
        const result = await runtime.resumeFromStore({
          ...(resumeOptions?.abortSignal ? { abortSignal: resumeOptions.abortSignal } : {}),
          // Pass only the caller original mode; project/global defaults must not masquerade as an invocation override,
          // or an interactive resume could not restore the truly persisted session mode.
          modeOverride: options.runtimeConfig?.mode,
          persistedMessages: resumeOptions?.persistedMessages,
          traceContext: resumeTraceContext,
        });
        await runtime.activatePausedTargetAfterResume(resumeTraceContext);
        // SessionResumed already cleared the old projection; re-publish the current admission even when the declaration is unchanged.
        try {
          await mcpPort?.refreshWorkspaceTrustAdmission?.(true);
        } catch (error) {
          logger.warn("MCP trust admission publication failed after resume", {
            event: "mcp.trust.admission.failed",
            sessionId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
        resumePrepared = true;
        return { ...result, modelSelection };
      } finally {
        unsubscribe?.();
      }
    };

    const prepareResume = async (
      submitTraceContext?: TraceContext,
      abortSignal?: AbortSignal,
    ): Promise<void> => {
      if (!options.resume || resumePrepared) return;
      await resumeFromStore({
        ...(abortSignal ? { abortSignal } : {}),
        traceContext: submitTraceContext ?? traceContext,
      });
      resumePrepared = true;
    };

    const prepareUserExecutionBoundary: PrepareUserExecutionBoundary = async (boundaryOptions) => {
      // The Bash shell belongs to the "first real user execution" boundary, not a chat
      // input-specific state. An ordinary prompt, an expert workflow and a script workflow may all
      // be the first model/sub-agent entry of a new session, and it must settle once, uniformly, before resume/context
      // initialization, avoiding the model seeing a Shell that diverges from the Bash execution shell.
      await initializeSessionShellEnvironment();
      await prepareResume(boundaryOptions?.traceContext, boundaryOptions?.abortSignal);
    };

    const modelExecutionConfig = createRuntimeAiSdkModelExecutionConfig(options.env, {
      appVersion,
      endpointRoutingPort: providerEndpointRoutingPort,
      network: configResult.config.network,
      sourceTitle: options.sourceTitle,
    });
    const modelAdapter =
      options.modelAdapter ??
      createModelAdapter({
        env: options.env,
        logger: modelLogger,
        modelIoDir,
        modelIoFullRetentionEnabled: options.modelIoFullRetentionEnabled,
        modelIoRecordingEnabled: options.modelIoRecordingEnabled,
        executionConfig: modelExecutionConfig,
        statusSink: modelTelemetry.statusSink,
        streamIdleTimeoutMs: configResult.config.modelStream.idleTimeoutMs,
      });
    if (options.modelAdapter && modelTelemetry.statusSink) {
      modelAdapter.addStatusSink(modelTelemetry.statusSink);
    }
    // The process-level concurrency governor: the run service takes its narrow port for the
    // driver (one request-level admission port per actor runtime); the main runtime hangs its observer (deps below) -
    // no queueing, no cooldown watching, but counted in flight and fed signals. A process-level singleton - the quota is on the account, never split per session.
    // Signals are no longer fed through the adapter-level addStatusSink: the same event may be fed only once along the ticket.
    setWorkflowLocalProviderResolver((providerId) =>
      isLoopbackBaseUrl(options.providerRegistry?.getProvider(providerId)?.config?.api?.baseUrl),
    );
    const workflowConcurrencyGovernor = getWorkflowConcurrencyGovernor();
    modelAdapter.setModelIoFullRetentionEnabled(options.modelIoFullRetentionEnabled ?? false);
    modelAdapter.setModelIoRecordingEnabled(options.modelIoRecordingEnabled ?? false);
    setGitContextSharingEnabled(options.gitContextSharingEnabled ?? true);
    providerModelRuntime = new ApiProviderModelRuntime({
      registry: options.providerRegistry,
      modelAdapter,
    });
    providerModelRuntime.start();
    // The model factory is built before the three workflow child assembly lines: the script workflow bridge, the dwf actor
    // runtime and the expert workflow facade all **share** this one factory of the parent session - only Models built after a Registry view update
    // can see it; children do not each freeze their own copy.
    const modelFactory = providerModelRuntime.modelFactory;
    const scriptWorkflowFacade = createScriptWorkflowBridge({
      agentTelemetry: modelTelemetry.agentExecution,
      appOptions: options,
      appVersion,
      artifactStore,
      configResult,
      fileSystemPort,
      httpClientPort,
      imageProcessorPort,
      pdfDocumentPort,
      logger,
      modelFactory,
      permissionService,
      pluginSkillRoots: pluginOutcome.skillRoots,
      prepareUserExecutionBoundary,
      getRuntime,
      runtimeConfig,
      sessionId,
      sessionStore,
      storageRoot,
      traceContext,
      workingDirectory,
    });

    // workflow run service: the side that truly starts the engine after Allow in the CreateWorkflow confirmation window.
    // When journal narrowing fails (store without dwf_* tables), the service is NOT constructed - the port stays undefined,
    // and CreateWorkflow therefore returns to the placeholder diagnostic path. This is a logged, visible degradation, not a
    // run path that would silently drop persistence (see the file header of dynamic-workflow-run-service.ts).
    const dynamicWorkflowJournal = resolveDynamicWorkflowJournalStore(sessionStore, logger);
    const dynamicWorkflowRunPort =
      dynamicWorkflowJournal === undefined
        ? undefined
        : createDynamicWorkflowRunService({
            concurrency: workflowConcurrencyGovernor,
            createActorRuntime: ({
              actor,
              persona,
              pinnedModel,
              runSubagentModel,
              actorModel,
              subagentPermissionMode,
              sessionId: actorSessionId,
              submitPort,
              submitProfile,
              escalatePort,
              webSearchBudgetPort,
              modelRequestAdmission,
            }) =>
              createScriptWorkflowAgentRuntime({
                childSessionId: actorSessionId,
                configOverrides: {
                  // The persona identity (effective name + system) -> the context builder workflow sub-agent path.
                  // With anonymous / no system the fields are absent, and the builder omits the named clause and the persona section accordingly.
                  workflowActor: {
                    ...(persona.name === undefined ? {} : { name: persona.name }),
                    ...(persona.system === undefined ? {} : { persona: persona.system }),
                  },
                  // The actor tool surface is subtractive (the full set minus plan and the overstepping meta tools), expressible only via configOverrides
                  // (request.opts.tools is allowlist-only).
                  ...workflowActorToolPolicy(),
                  // Permission face: the sub-agent runs the permission mode of the initiating session (plan excepted); unrecorded means the strictest build
                  // （decision 42；docs/dynamic-workflow/launch.md「Permissions inside a run」）。
                  ...workflowActorPermissionPolicy(subagentPermissionMode),
                  // Model face: `runSubagentModel` is this run own selection (`subagent_model`); when present it overrides
                  // the whole chain, ranked above pin - the main agent is unaffected by it. With neither it nor pin, no override - the child runtime
                  // baseline is already the parent session current model (the factory baseline, see script-workflow-child-runtime.ts).
                  // A pin brought by resume nails the model that actually ran last time (the persisted half of the persona frozen invariant, see
                  // the priority table in workflow-actor-model.ts); parentSelection takes the parent session **current** selection,
                  // same source as the factory baseline, so pin comparison cannot drift.
                  ...workflowActorModelPolicy(
                    {
                      parentSelection: getRuntime().getSessionModelSelection(),
                      ...(runSubagentModel === undefined ? {} : { runSelection: runSubagentModel }),
                      // A persona-named model (`agent(…, { model })` in the script) ranks above the run selection.
                      ...(actorModel === undefined ? {} : { actorSelection: actorModel }),
                    },
                    pinnedModel,
                  ).configOverrides,
                },
                deps: {
                  agentTelemetry: modelTelemetry.agentExecution,
                  appOptions: options,
                  appVersion,
                  artifactStore,
                  configResult,
                  fileSystemPort,
                  httpClientPort,
                  imageProcessorPort,
                  logger,
                  // The parent session model factory: actor and main turn build Models from the same Registry view,
                  // never each freezing their own copy.
                  modelFactory,
                  permissionService,
                  pluginSkillRoots: pluginOutcome.skillRoots,
                  runtime: getRuntime(),
                  runtimeConfig,
                  sessionId,
                  sessionStore,
                  storageRoot,
                  workingDirectory,
                },
                // persona no longer wholesale-replaces the sub-agent system prompt via request.opts.systemPrompt; instead it is layered
                // onto the base via workflowActor.
                // request is only a placeholder of the factory signature here: empty opts means "override nothing".
                request: { opts: {} } as never,
                // The source badge of the permission window names this sub-agent: `<persona name> (<siteId>@<ordinal>)`.
                interactionDescription: workflowActorInteractionDescription({ actor, persona }),
                // The sub-agent Browser Use: the parent session port, from which the factory derives a child port via forChildSession (tab ownership is
                // the actor own sessionId). The actor runtime calls closeBrowserSession at run dispose,
                // which closes the tab with it and revokes the registration (dynamic-workflow/docs/execution-engine.md "Subagent sessions").
                ...(browserControlPort === undefined ? {} : { browserControlPort }),
                traceContext,
                // submit profile -> submit_result forms:
                // `untyped` injects no port (the core registration gate is port presence, so without this tool - an all-untyped sub-agent
                // has nowhere to submit anyway); `mono` injects the port + a typed declaration; `generic` injects only the port (generic declaration).
                ...(submitProfile.kind === "untyped" ? {} : { workflowSubmitPort: submitPort }),
                // Expansion: the dwf JsonSchema is an interface without an index signature, while the contracts one is a Record;
                // literal expansion yields the implicit index signature, no conversion function needed between the two packages.
                ...(submitProfile.kind === "mono"
                  ? { workflowSubmitSchema: { ...submitProfile.schema } }
                  : {}),
                // The upgrade port comes and goes with the submit port: both are control channels of the actor session, and port presence
                // is the core-side registration gate. Always passed (the port is always constructed in the run service), no opt-in -
                // the actor most likely to hit an unforeseen wall is exactly the one the author did not mark.
                workflowEscalatePort: escalatePort,
                // The per-ask WebSearch budget (execution-engine.md "Search budget"): also a control surface of the actor session, always passed.
                webSearchBudget: webSearchBudgetPort,
                // The request-level admission port: given by the driver when the governor is present; the runner passes the gate before every attempt.
                ...(modelRequestAdmission === undefined ? {} : { modelRequestAdmission }),
              }),
            // Boundary accounting and transcript truncation both read and write the actor session messages, and must walk the same store.
            actorTranscriptStore: sessionStore,
            // The byte destination of user-facing artifacts: shared with the main session and the workflow sub-
            // agents in the same tool-artifact store, so artifacts land in the same directory tree as other large results.
            artifactStore,
            executionPort,
            fileSystemPort,
            journal: dynamicWorkflowJournal,
            logger,
            // The seam of the progress projection: one engine event -> one parent-session session event -> the v4 workflowRuns state key.
            // Walking the runtime append chain (rather than pushing eventSink directly) is required: only it does persistence,
            // sequenceNumber fill and fan-out at once, making cold recovery and replayable reconnect free.
            //
            // The three degradation paths - identity gate, runtime not ready, and append failure - all converge in this sink (with their unit tests),
            // see the file header of dynamic-workflow-run-progress-sink.ts.
            onRunEvent: createDynamicWorkflowRunProgressSink({
              // Laziness: the run service is built before the runtime is constructed (it is one of the AgentRuntime dependencies).
              getRuntime,
              logger,
              sessionId,
            }),
            // The scope of orphan convergence: the sessions of this app. At construction, converge the non-terminal
            // runs this session left in the journal (relics of a dead process) into failed; the in-flight runs of sibling sessions are never hurt.
            parentSessionId: sessionId,
            // When a fill lands on a run with no draft, mint the draft (docs/dynamic-workflow/launch.md "The draft after a
            // fill"): the inline rule has only one implementation at the tool layer; injected here instead of letting the run service copy it.
            writeWorkflowDraft,
            // The session permission mode at the moment the run is created (recorded into run-launched; sub-agents follow it).
            // Laziness same as onRunEvent: starts only come from a tool call or a v4 command, when the runtime is necessarily ready.
            permissionMode: () => getRuntime().getMode(),
            // An in-flight engine pins this session as resident. The 2026-09-15 bug: engines did not enter the runtime task registry,
            // and the resident pool closed an App carrying an in-flight run as idle (10 minutes), then resume started a second engine.
            // Lazily taking runtime, same as onRunEvent: the run service is an AgentRuntime dependency, constructed earlier;
            // and starts only come from a tool call or a v4 command, when the runtime is necessarily ready.
            registerResidencyBlockingWork: (work) => {
              void getRuntime().trackResidencyBlockingWork(work);
            },
            // The initiating anchor: CreateWorkflow executes in the parent session active turn,
            // and that turn inputId is the message the sub-agent agent_step hangs on. When trace.turnId does not match the active turn
            // (should not happen in theory), hand back to the submit side to mint a fallback value, never recording another turn id as the anchor.
            resolveLaunchInputId: (trace) => {
              const active = getRuntime().getActiveTurnInfo();
              return active !== undefined && active.turnId === trace.turnId
                ? active.inputId
                : undefined;
            },
            ...(isDynamicWorkflowTaskLinkStore(sessionStore)
              ? { taskLinkStore: sessionStore }
              : {}),
          });
    // dwf snippet service: the execution side of EvalWorkflowSnippet. Deliberately NOT dependent on the dwf journal -
    // a snippet is fully transient (in-memory journal) and must not be implicated by the run service durability premise;
    // so even when the run port is not constructed because the journal is absent, the experiment channel stays usable.
    const dynamicWorkflowSnippetPort = createDynamicWorkflowSnippetService({
      executionPort,
      fileSystemPort,
      logger,
    });
    // The model catalog: the tool layer resolves the model name the user said into the sub-agent selection of a workflow run (model-catalog-port.ts).
    const modelCatalogPort = createModelCatalogPort({
      registry: options.providerRegistry,
      currentSelection: () => getRuntime().getSessionModelSelection(),
    });
    runtime = new AgentRuntime(sessionId, runtimeConfig, {
      mcpConfigurationSource,
      ...(options.readSubagentRuntimeConfig
        ? {
            loadAgentDefinitions: async (input) => {
              const snapshot = await options.readSubagentRuntimeConfig!(input);
              const parsed = subagentProfilesFromSnapshot(snapshot);
              const pluginProfiles =
                snapshot.kind === "built-in-fallback"
                  ? []
                  : resolvePluginAgentProfiles(
                      {
                        logger,
                        plugins: pluginOutcome.plugins,
                        reservedProfileNames: parsed.profiles.map((profile) => profile.name),
                        modelSelectionOverrides: parsed.pluginAgentModelSelectionOverrides,
                      },
                      pluginTemplates,
                    ).profiles;
              return {
                activeAgents: normalizeAgentProfiles(
                  [
                    ...(options.runtimeConfig?.subagents?.profiles ?? []),
                    ...parsed.profiles,
                    ...pluginProfiles,
                  ],
                  {
                    builtInModelSelectionOverrides: {
                      ...parsed.builtInModelSelectionOverrides,
                      ...options.runtimeConfig?.subagents?.builtInModelSelectionOverrides,
                    },
                  },
                ),
              };
            },
          }
        : {}),
      agentTelemetry: modelTelemetry.agentExecution,
      // The main agent model requests pass the governor observer: let through immediately, but let the governor see their 429 / success.
      modelRequestAdmission: workflowConcurrencyGovernor.observer(),
      // A main-agent subagent is not an observer: it queues and watches cooldown like workflow runs, sharing one queue with the same parent session.
      subagentModelRequestAdmission: (parentSessionId) =>
        workflowConcurrencyGovernor.sessionSubagents(parentSessionId),
      eventStore: options.eventStore ?? createInMemorySessionEventStore(),
      sessionStore,
      sessionMailboxPort,
      logger,
      executionPort,
      workspaceHookAdmission: workspaceHookRuntimeSecurity?.admission,
      workspaceHookSnapshot: workspaceHookRuntimeSecurity?.snapshot,
      browserControlPort,
      fileSystemPort,
      httpClientPort,
      imageProcessorPort,
      pdfDocumentPort,
      artifactStore,
      contextSourcePort:
        options.contextSourcePort ?? createNodeContextSourceAdapter({ env: options.env }),
      // The session skill port reads the process-level live catalog: plugin enable/disable and skill create/delete take effect on the next ordinary request.
      skillPort:
        configResult.config.features.skill && configResult.config.skills.enabled
          ? (options.skillPort ?? catalogSkillPort)
          : undefined,
      mcpPort,
      mcpToolCatalogPort: options.mcpToolCatalogPort,
      mcpStartupPolicy: options.mcpStartupPolicy,
      eventSink: options.eventSink,
      onOffPeakLifecycleEvent: options.onOffPeakLifecycleEvent
        ? (event) => options.onOffPeakLifecycleEvent!({ ...event, sessionId })
        : undefined,
      modelFactory,
      modelIoDir,
      providerRuntimeHeadersPort: options.providerRuntimeHeadersPort,
      readReplyLanguage: options.readReplyLanguage,
      resolveEffectiveModelSelection: options.resolveEffectiveModelSelection,
      isRemoteWorkspace: () =>
        isRemoteWorkspaceIdentity(runtimeConfig.memory?.workspaceIdentity ?? ""),
      permissionBroker: options.permissionBroker,
      permissionService,
      workflowPort: scriptWorkflowFacade.workflowPort,
      dynamicWorkflowRunPort,
      dynamicWorkflowSnippetPort,
      modelCatalogPort,
      sessionControl,
      automationPort: options.automationPort,
      offPeakPort: options.offPeakPort,
      topicResourcePort: options.topicResourcePort,
      pluginDiscoveryPort: options.pluginDiscoveryPort,
      appVersion,
      traceContext,
    });
    markRuntimeConstructed({
      hasInjectedModelAdapter: options.modelAdapter !== undefined,
      sessionId,
      startupTimer,
    });
    completeAppStartup({
      sessionId,
      startupTimer,
      workingDirectory,
    });
    scheduleStartupLogRetentionCleanup(loggerFactory, logger);
    const inputFacade = createInputFacade({
      cliDefaultSelection,
      artifactStore,
      customCommandPromptResolver: async (text, resolverOptions) => {
        const builtin = resolveSparkBuiltinPromptCommandInvocation(text, {
          // With the dynamic-workflow rollout off, the built-in `/workflow` must not expand (DWG-03). The catalog side already removed it from the `/` panel,
          // but the user can still hand-type the command name, and both paths must give the same conclusion. The standalone CLI TUI and headless
          // take the value explicitly per --workflow-mode; when absent (in-process embedders) no gate is set, see the runtimeConfig field comment.
          dynamicWorkflowEnabled: runtimeConfig.dynamicWorkflowEnabled,
          workingDirectory,
        });
        if (builtin !== undefined) {
          if (builtin.name === BUILTIN_WORKFLOW_COMMAND_NAME) {
            // The expansion point of `/workflow` is the activation point of an onDemand session (launch.md "On demand: activation"):
            // it precedes executeTurn, so the first model request of this turn already carries the ten tools. A no-op in alwaysOn / already-activated sessions.
            // It asks runtime, not the runtimeConfig in the closure - the config was copied at construction, and the closure cannot see the flip.
            await runtime?.activateDynamicWorkflowTools({
              source: "command",
              traceContext: resolverOptions?.traceContext ?? traceContext,
            });
            // Tag the session capability label at the same expansion point (docs/design/v2/model/session-features-header.md);
            // with the rollout off the command does not expand and never enters this branch, so no tag.
            runtime?.recordSessionFeature({
              feature: ModelRequestSessionFeature.WorkflowCmd,
              traceContext: resolverOptions?.traceContext ?? traceContext,
            });
          }
          return builtin.prompt;
        }
        return await resolveSparkCustomCommandPrompt(text, {
          additionalDirectories: options.additionalDirectories,
          env: options.env,
          logger,
          projectConfigPath: options.projectConfigPath,
          skipUserConfig: options.skipUserConfig,
          userConfigPath: options.userConfigPath,
          workingDirectory,
        });
      },
      inputHistoryStore,
      logger,
      prepareUserExecutionBoundary,
      runtime,
      sessionId,
      traceContext,
    });
    const workflowFacade = createWorkflowFacade({
      agentTelemetry: modelTelemetry.agentExecution,
      appOptions: options,
      appVersion,
      artifactStore,
      cliStorageRoot,
      configResult,
      eventSink: options.eventSink,
      imageProcessorPort,
      pdfDocumentPort,
      logger,
      modelFactory,
      permissionService,
      prepareUserExecutionBoundary,
      runtime,
      runtimeConfig,
      sessionId,
      sessionStore,
      storageRoot,
      traceContext,
      workingDirectory,
    });
    // A quota-stopped run auto-continues when due (dynamic-workflow-quota-resume.ts). The continuation walks the same path as the UI "resume"
    // (port.resume -> re-arm tracking: terminal notification, background task entry, resident guardrail), plus a unified execution boundary: on a cold-start catch-up,
    // the session may not have been restored from storage yet.
    const quotaAutoResume =
      dynamicWorkflowRunPort === undefined ||
      dynamicWorkflowJournal === undefined ||
      typeof dynamicWorkflowRunPort.resume !== "function"
        ? undefined
        : startWorkflowQuotaAutoResume({
            journal: dynamicWorkflowJournal,
            logger,
            parentSessionId: sessionId,
            resume: async (runId) => {
              await prepareUserExecutionBoundary({ traceContext });
              const result = await dynamicWorkflowRunPort.resume!(runId);
              if (result.ok) {
                await getRuntime().trackResumedDynamicWorkflowRun({
                  runId: result.runId,
                  ...(result.toolCallId === undefined ? {} : { toolCallId: result.toolCallId }),
                  traceContext,
                });
              }
              return result;
            },
            subscribeRunSettled: (listener) => dynamicWorkflowRunPort.subscribeRunSettled(listener),
          });
    const sessionFacade = createSessionFacade({
      closeScriptWorkflowRuns: () => scriptWorkflowFacade.closeScriptWorkflowRuns(),
      cliDefaultSelection,
      // On App close, stop the dwf runs this session owns:
      // the engine lives in this App closure; closing the App without stopping it would leave the journal row at running for the next orphan convergence.
      ...(dynamicWorkflowRunPort === undefined
        ? {}
        : {
            closeDynamicWorkflowRuns: () => {
              // Stop auto-continuation first: a closing service rejects resume, and a due timer should not hit it anymore.
              quotaAutoResume?.dispose();
              return dynamicWorkflowRunPort.close();
            },
          }),
      configResult,
      getConfiguredMcpServers: () =>
        mcpConfigurationSource?.getSnapshot().servers ?? configuredMcpServers,
      ...(options.configuredDefaultModelSelection
        ? {
            configuredDefaultModelSelection: options.configuredDefaultModelSelection,
          }
        : {}),
      executionPort,
      localSettingStore,
      logger,
      loggerFactory,
      mcpPort,
      ownsExecutionPort,
      ownsMcpPort,
      closeNodeReplBrowserBroker: async () => {
        await ownedNodeReplBrowserBroker?.close();
      },
      closeSkillCatalog: () => catalogSkillPort?.close(),
      ownsSessionStore,
      prepareUserExecutionBoundary,
      prepareResume,
      projectID,
      providerRegistry: options.providerRegistry,
      resolveUiLocale: (locale) => resolveEffectiveLocale(locale, options),
      runtime,
      sessionId,
      sessionStore,
      traceContext,
      untrustedProjectMcpServers,
      workingDirectory,
    });

    const closeSession = sessionFacade.close;
    const resolvePromptAttachment = async (input: {
      ref: string;
      mime: string;
      messageId?: string;
      attachmentIndex?: number;
    }): Promise<{ ref: string; mediaType: string; artifactUri?: string }> => {
      let ref = input.ref;
      let mediaType = input.mime;
      let artifactUri: string | undefined;
      if (input.messageId && input.attachmentIndex !== undefined) {
        // Previewing a single attachment once decoded the whole session through messages(); a long session would synchronously scan
        // all parts, and an unrelated bad row would also fail the target preview. Point-reading by session/message is enough.
        const persistedMessage = await sessionStore.messageWithParts({
          sessionID: sessionId,
          messageID: input.messageId as MessageId,
        });
        const persistedAttachment = persistedMessage?.parts.filter((part) => part.type === "file")[
          input.attachmentIndex
        ];
        if (persistedAttachment?.type === "file") {
          mediaType = persistedAttachment.mime;
          // A live row ref is still the original path; reading it directly would make the hot preview
          // inconsistent with the cold-recovery artifact after the source file is deleted or overwritten. The same message/index must prefer the immutable copy.
          artifactUri =
            persistedAttachment.metadata?.artifactUri ??
            (persistedAttachment.url.startsWith("spark-artifact://") || persistedAttachment.url.startsWith("zcode-artifact://")
              ? persistedAttachment.url
              : undefined);
          ref =
            artifactUri ??
            (!persistedAttachment.url.startsWith("data:") ? persistedAttachment.url : input.ref);
        }
        // The message row lands before the later FileParts one by one; while the target part is not yet visible,
        // the input.ref already authorized by the current projection must still be used, never creating a brief preview-failure window.
      }
      return { ref, mediaType, ...(artifactUri ? { artifactUri } : {}) };
    };
    const app: SparkApp = {
      sessionId,
      traceId: traceContext.traceId,
      runtime,
      respondWorkspaceHookReview: (input) =>
        workspaceHookRuntimeSecurity?.respond(
          {
            sessionId: input.sessionId,
            taskId: input.taskId,
            runId: input.runId,
            ...(input.remoteSessionId ? { remoteSessionId: input.remoteSessionId } : {}),
            workspaceIdentity: input.workspaceIdentity,
            bundleDigest: input.bundleDigest,
            reviewFlowId: input.reviewFlowId,
            generation: input.generation,
            interactionId: input.interactionId,
          },
          input.decision,
        ) ??
        Promise.resolve({
          accepted: false as const,
          reasonCode: "workspace_hooks_require_trust_capable_host" as const,
        }),
      toggleWorkspaceHookReviewItem: (input) =>
        workspaceHookRuntimeSecurity?.toggle(
          {
            sessionId: input.sessionId,
            taskId: input.taskId,
            runId: input.runId,
            ...(input.remoteSessionId ? { remoteSessionId: input.remoteSessionId } : {}),
            workspaceIdentity: input.workspaceIdentity,
            bundleDigest: input.bundleDigest,
            reviewFlowId: input.reviewFlowId,
            generation: input.generation,
            interactionId: input.interactionId,
          },
          input.reviewItemId,
          input.enabled,
        ) ??
        Promise.resolve({
          accepted: false as const,
          reasonCode: "workspace_hooks_require_trust_capable_host" as const,
        }),
      revokeWorkspaceHookTrust: (input) =>
        ("hookDeclarationDigests" in input
          ? workspaceHookRuntimeSecurity?.revokeCurrent(input)
          : workspaceHookRuntimeSecurity?.revoke(
              {
                sessionId: input.sessionId,
                taskId: input.taskId,
                runId: input.runId,
                ...(input.remoteSessionId ? { remoteSessionId: input.remoteSessionId } : {}),
                workspaceIdentity: input.workspaceIdentity,
                bundleDigest: input.bundleDigest,
                reviewFlowId: input.reviewFlowId,
                generation: input.generation,
                interactionId: input.interactionId,
              },
              input.reviewItemIds,
            )) ??
        Promise.resolve({
          accepted: false as const,
          reasonCode: "workspace_hooks_require_trust_capable_host" as const,
        }),
      requestWorkspaceHookReview: (input) =>
        workspaceHookRuntimeSecurity?.requestReview({
          workspaceIdentity: input.workspaceIdentity,
          bundleDigest: input.bundleDigest,
        }) ??
        Promise.resolve({
          accepted: false as const,
          reasonCode: "workspace_hooks_require_trust_capable_host" as const,
        }),
      // After Settings pretrust writes to disk, the server calls per workspace: reload the Trust store into this
      // session coordinator and re-emit the admission state (see the types.ts comment).
      reloadWorkspaceHookTrust: () =>
        workspaceHookRuntimeSecurity?.reloadTrust() ?? Promise.resolve(),
      reloadWorkspaceMcpTrust: () =>
        mcpPort?.refreshWorkspaceTrustAdmission?.() ?? Promise.resolve(),
      setModelIoFullRetentionEnabled: (enabled) =>
        modelAdapter.setModelIoFullRetentionEnabled(enabled),
      setModelIoRecordingEnabled: (enabled) => modelAdapter.setModelIoRecordingEnabled(enabled),
      setGitContextSharingEnabled: (enabled) => setGitContextSharingEnabled(enabled),
      readToolResultArtifact: (uri) =>
        artifactStore.readToolResultArtifact({ uri, trace: traceContext }),
      // wire/staging is decoded chunk all the way; only after a complete checksum commit does the
      // CLI process restore the existing data-URL artifact form, keeping the provider read chain compatible.
      writePromptAttachment: async (input) => {
        const artifact = await artifactStore.writeToolResultArtifact({
          content: `data:${input.mime};base64,${Buffer.from(input.bytes).toString("base64")}`,
          contentType: "text/plain",
          retention: "session",
          sessionId,
          toolCallId: `prompt-attachment-upload-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
          toolName: "prompt-attachment:upload",
          trace: traceContext,
        });
        if (
          input.mime.startsWith("image/") ||
          input.mime.startsWith("video/") ||
          input.mime.split(";", 1)[0]?.trim().toLowerCase() === "application/pdf"
        ) {
          // Derived media is only a rebuildable cache; a real IO failure does not break the durable data URL, and the final request projection ensures again.
          void artifactStore
            .primeMediaAttachmentPath?.({
              bytes: input.bytes,
              mediaType: input.mime,
              uri: artifact.uri,
            })
            .catch(() => undefined);
        }
        return { ref: artifact.uri };
      },
      readPromptAttachment: async (input) => {
        const { ref, mediaType } = await resolvePromptAttachment(input);
        // Reads must stay inside the session runtime: artifacts go through the session store, paths through the current
        // FileSystemPort, so SSH/WSL/Docker hit the correct remote filesystem.
        // LEGACY COMPAT: references written before the scheme rename use the old scheme.
        if (ref.startsWith("spark-artifact://") || ref.startsWith("zcode-artifact://")) {
          const artifact = await artifactStore.readToolResultArtifact({
            uri: ref,
            trace: traceContext,
          });
          return decodePromptAttachmentDataUrl(artifact.content, mediaType, input.maxBytes);
        }
        const read = await fileSystemPort.readBinaryFile({
          path: ref,
          maxBytes: input.maxBytes,
          trace: traceContext,
        });
        return { bytes: read.content, mediaType };
      },
      statPromptAttachment: async (input) => {
        const { ref, mediaType, artifactUri } = await resolvePromptAttachment(input);
        if (artifactUri) {
          if (!artifactStore.statToolResultArtifact) {
            throw new SparkAttachmentFaultError(SPARK_ATTACHMENT_FAULT_CODES.statUnsupported);
          }
          const result = await artifactStore.statToolResultArtifact({
            uri: artifactUri,
            trace: traceContext,
          });
          // Root cause: it once returned the artifact file size directly (the data URL text length, about 4/3 of the original image) and the file own
          // contentType (text/plain). The Share preflight compared it against the original byte count recorded on the row, so every attachment saved via artifact
          // was misjudged as "changed before sharing" and skipped, and an attachment near the cap was also misjudged as over limit.
          // Uploaded attachments are always persisted as data URLs; when not a data URL, treat as an invalid artifact like the read path.
          if (result.dataUrlPayloadBytes === undefined) {
            throw new Error("fault.attachment.previewArtifactInvalid");
          }
          return {
            totalBytes: result.dataUrlPayloadBytes,
            mediaType,
            ...(result.mtimeMs === undefined ? {} : { mtimeMs: result.mtimeMs }),
          };
        }
        const result = await fileSystemPort.stat({ path: ref, trace: traceContext });
        if (result.kind !== "file") {
          // Directory/symlink/vanished all mean "this attachment is no longer a shareable file"; raise with a stable code,
          // letting the share preflight handle a definite classification instead of guessing from error text.
          throw new SparkAttachmentFaultError(SPARK_ATTACHMENT_FAULT_CODES.statNotFile);
        }
        return {
          totalBytes: result.sizeBytes,
          mediaType,
          ...(result.mtimeMs === undefined ? {} : { mtimeMs: result.mtimeMs }),
        };
      },
      resolvePromptAttachmentPreviewSource: async (input) => {
        const resolved = await resolvePromptAttachment(input);
        if (!resolved.mediaType.startsWith("video/")) return { kind: "chunked" };
        if (resolved.artifactUri) {
          if (!artifactStore.ensureMediaAttachmentPath) return { kind: "chunked" };
          try {
            const materialized = await artifactStore.ensureMediaAttachmentPath({
              uri: resolved.artifactUri,
              mediaType: resolved.mediaType,
            });
            if (materialized.status === "ready" && materialized.path.trim()) {
              return {
                kind: "local_path",
                path: materialized.path,
                mediaType: resolved.mediaType,
              };
            }
          } catch {
            // The artifact stays the immutable fact; a derived-file failure only lets the gateway fall back to artifact chunks.
          }
          return { kind: "chunked" };
        }
        if (isAbsolute(resolved.ref)) {
          return {
            kind: "local_path",
            path: resolved.ref,
            mediaType: resolved.mediaType,
          };
        }
        return { kind: "chunked" };
      },
      ...sessionFacade,
      close: async () => {
        try {
          // First close the manager admission and wait for the background root interruption to land on disk, then let the initiating session close the shared storage it owns.
          try {
            await standaloneSessionControl?.close();
          } finally {
            await closeSession?.();
          }
        } finally {
          try {
            providerModelRuntime?.dispose();
          } finally {
            try {
              await modelTelemetry.shutdown();
            } catch (error) {
              // A telemetry failure does not mean the session still holds runtime resources, and must not override the real close error.
              logger.warn("Session telemetry shutdown failed", {
                event: "session.telemetry_shutdown.failed",
                error: error instanceof Error ? error.message : String(error),
              });
            }
          }
        }
      },
      ...workflowFacade,
      ...scriptWorkflowFacade,
      // The read face of the dwf event log. **Optional capability**: when the journal is unavailable the run service is not constructed at all,
      // and this method is absent with it; the v4 gateway answers a structured capability-unsupported error from this - "no events" and
      // "this session does not have this capability" must be distinguishable by the renderer.
      ...(dynamicWorkflowRunPort === undefined
        ? {}
        : {
            listDynamicWorkflowRunEvents: async (input: {
              runId: string;
              afterSequence?: number;
              limit?: number;
              maxBytes?: number;
            }) =>
              dynamicWorkflowRunPort.listEvents(input.runId, {
                ...(input.afterSequence === undefined
                  ? {}
                  : { afterSequence: input.afterSequence }),
                ...(input.limit === undefined ? {} : { limit: input.limit }),
                ...(input.maxBytes === undefined ? {} : { maxBytes: input.maxBytes }),
              }),
          }),
      // The **user-facing artifact** read face of a workflow run. The three register together and
      // are absent together: they are three slices of the same journal read face, and partial presence would only give the UI a side panel with a card
      // that cannot open. All three port members are optional (a stub port does not tag along), so probe one by one.
      // Note on terminology: artifact = output a script publishes to the user, not the port `output` (the top-level return value).
      ...(dynamicWorkflowRunPort === undefined ||
      typeof dynamicWorkflowRunPort.listArtifacts !== "function" ||
      typeof dynamicWorkflowRunPort.listArtifactItems !== "function" ||
      typeof dynamicWorkflowRunPort.readArtifact !== "function"
        ? {}
        : {
            listDynamicWorkflowRunArtifacts: async (input: { runId: string }) =>
              dynamicWorkflowRunPort.listArtifacts!(input.runId),
            listDynamicWorkflowRunArtifactItems: async (input: {
              runId: string;
              artifactId: string;
              afterSequence?: number;
              limit: number;
              maxBytes: number;
              fields?: readonly string[];
            }) =>
              dynamicWorkflowRunPort.listArtifactItems!(input.runId, input.artifactId, {
                ...(input.afterSequence === undefined
                  ? {}
                  : { afterSequence: input.afterSequence }),
                limit: input.limit,
                maxBytes: input.maxBytes,
                ...(input.fields === undefined ? {} : { fields: input.fields }),
              }),
            readDynamicWorkflowRunArtifact: async (input: {
              runId: string;
              artifactId: string;
              version: number;
            }) =>
              dynamicWorkflowRunPort.readArtifact!(input.runId, input.artifactId, input.version),
          }),
      // The workspace transcript of a workflow run: the two register together and
      // are absent together, same reason as the three artifact ones.
      ...(dynamicWorkflowRunPort === undefined ||
      typeof dynamicWorkflowRunPort.listWorkspaceNodes !== "function" ||
      typeof dynamicWorkflowRunPort.readWorkspaceNodeResult !== "function"
        ? {}
        : {
            listDynamicWorkflowRunWorkspaceNodes: async (input: { runId: string }) =>
              dynamicWorkflowRunPort.listWorkspaceNodes!(input.runId),
            readDynamicWorkflowRunNodeResult: async (input: {
              runId: string;
              siteId: string;
              ordinal: number;
              maxBytes: number;
            }) =>
              dynamicWorkflowRunPort.readWorkspaceNodeResult!(
                input.runId,
                input.siteId,
                input.ordinal,
                { maxBytes: input.maxBytes },
              ),
          }),
      // The session-level lifecycle read face of dwf runs (in-flight count + settlement subscription). The consumer is the host provider registry
      // security boundary: sub-agents share this session live adapter, and replacing the registry during an in-flight run would dispose
      // the request resources they bound. Absence condition same as above.
      ...(dynamicWorkflowRunPort === undefined ? {} : {}),
      // The enumeration face of dwf runs (discovery queries after a restart). Capability absence condition same as above; the port listRunsForSession
      // is an optional member, and when the method is absent this capability likewise does not register.
      ...(dynamicWorkflowRunPort === undefined ||
      typeof dynamicWorkflowRunPort.listRunsForSession !== "function"
        ? {}
        : {
            listDynamicWorkflowRuns: async (input: { limit?: number }) =>
              dynamicWorkflowRunPort.listRunsForSession!(input.limit),
          }),
      ...(dynamicWorkflowRunPort?.getActivityHistory
        ? { getWorkflowActivityHistory: () => dynamicWorkflowRunPort.getActivityHistory!() }
        : {}),
      // The cold replay of a workflow run. Capability absence condition same as above.
      ...(dynamicWorkflowRunPort === undefined ||
      typeof dynamicWorkflowRunPort.replayProgressForSession !== "function"
        ? {}
        : {
            replayDynamicWorkflowRuns: async (input: { excludeRunIds: ReadonlySet<string> }) =>
              dynamicWorkflowRunPort.replayProgressForSession!(input),
          }),
      // The resume of a dwf run. Capability absence condition same as above; in addition,
      // the port resume is an optional member (a stub port does not tag along), and when the method is absent this capability likewise does not register -
      // to the renderer, "port absent" and "method absent" are the same business fact.
      ...(dynamicWorkflowRunPort === undefined ||
      typeof dynamicWorkflowRunPort.resume !== "function"
        ? {}
        : {
            resumeWorkflowRun: async (input: { workId: string; name?: string }) => {
              const result = await dynamicWorkflowRunPort.resume!(input.workId);
              if (result.ok) {
                // Re-arming the tracker must immediately follow a successful resume: registry registration (reclaim guardrail), backgroundWorks
                // entry (cancellable), terminal notification. port.resume already replaced the registry entry first,
                // so the waiter hangs on the new settlement promise (run service file-header invariant 5).
                await getRuntime().trackResumedDynamicWorkflowRun({
                  runId: result.runId,
                  ...(result.toolCallId === undefined ? {} : { toolCallId: result.toolCallId }),
                  ...(input.name === undefined ? {} : { name: input.name }),
                  traceContext,
                });
              }
              return result;
            },
          }),
      // The hub directly starts a saved workflow. The capability absence condition matches the
      // resumeWorkflowRun family: when the dwf port is absent wholesale (stub / unit-test host) it does not register - the GUI gets
      // the capability-unsupported error and shows it verbatim, instead of mistaking "no direct start support" for a failed start.
      // Same structure as the /goal control turn: first walk the unified user execution boundary (read shell settings and finish resume preparation),
      // then runtime resolves + validates + compiles + lands the start turn + submits.
      ...(dynamicWorkflowRunPort === undefined
        ? {}
        : {
            startSavedWorkflow: async (input: {
              name: string;
              scope?: "project" | "global";
              args?: Record<string, unknown>;
            }) => {
              await prepareUserExecutionBoundary({ traceContext });
              return await getRuntime().startSavedWorkflowRun({ ...input, traceContext });
            },
          }),
      // GUI "settings". It
      // reuses the predecessor script, so the port must both amend and read the script back; with either missing it does not register, and the GUI gets capability-unsupported.
      // The same user execution boundary as startSavedWorkflow: a cold-recovered session restores the Session boundary first, then lands the settings turn.
      ...(dynamicWorkflowRunPort === undefined ||
      typeof dynamicWorkflowRunPort.amend !== "function" ||
      typeof dynamicWorkflowRunPort.getScript !== "function"
        ? {}
        : {
            amendWorkflowRunSettings: async (
              input: Omit<AmendWorkflowRunSettingsInput, "traceContext">,
            ) => {
              await prepareUserExecutionBoundary({ traceContext });
              return await getRuntime().amendWorkflowRunSettings({ ...input, traceContext });
            },
          }),
      ...createPluginFacadeForApp({ configResult, options, workingDirectory }),
      getPluginReferenceCatalog: () => pluginReferenceCatalog,
      getSkillCatalog: async () => {
        // The Skill catalog belongs to the context initialization result. Cold recovery must restore the Session boundary first, then read
        // the new runtime snapshot, never bypassing resume and scanning independently with the old working directory.
        await prepareUserExecutionBoundary({ traceContext });
        return await getRuntime().getSkillCatalog(traceContext);
      },
      resume: resumeFromStore,
      ...inputFacade,
    };
    standaloneSessionControl?.attachRoot(app, standaloneRootProvenance);
    return app;
  } catch (error) {
    await standaloneSessionControl?.close();
    mcpConfigurationSource?.close();
    // On a start failure runtime does not close the port; release the catalog reference after the fetch completes.
    void skillCatalogPending?.then(
      (port) => port.close(),
      () => undefined,
    );
    providerModelRuntime?.dispose();
    void modelTelemetry.shutdown().catch(() => undefined);
    void ownedNodeReplBrowserBroker?.close();
    startupTimer.fail("Spark app startup failed", error, {
      context: { sessionId, workingDirectory },
      event: "bootstrap.app.startup.failed",
      stage: "total",
    });
    throw error;
  }
}
