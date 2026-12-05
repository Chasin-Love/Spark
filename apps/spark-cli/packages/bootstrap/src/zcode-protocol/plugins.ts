import {
  sparkPluginsConfigureParamsSchema,
  sparkPluginsResetConfigParamsSchema,
  sparkPluginsInstallParamsSchema,
  sparkPluginsMarketplaceAddParamsSchema,
  sparkPluginsMarketplaceRemoveParamsSchema,
  sparkPluginsMarketplaceUpdateParamsSchema,
  sparkPluginsOverviewParamsSchema,
  sparkPluginsListParamsSchema,
  sparkPluginsSetEnabledParamsSchema,
  sparkPluginsHookConsentParamsSchema,
  sparkPluginsWorkspaceTrustParamsSchema,
  sparkPluginsUninstallParamsSchema,
  sparkPluginsUpdateParamsSchema,
  sparkPluginsValidateParamsSchema,
  sparkPluginsDescribeParamsSchema,
  sparkPluginsRestoreBuiltinParamsSchema,
  type SparkAvailablePluginSummary,
  type SparkInstalledPluginSummary,
  type SparkPluginComponentGroup,
  type SparkPluginDiagnostic,
  type SparkPluginInfo,
  type SparkPluginExtensionSummary,
  type SparkPluginMarketplaceSummary,
  type SparkPluginStoreListing,
  type SparkPluginsConfigureResult,
  type SparkPluginsDescribeResult,
  type SparkPluginsInstallResult,
  type SparkPluginsListResult,
  type SparkPluginsMarketplaceMutationResult,
  type SparkPluginsOverviewResult,
  type SparkPluginsRestoreBuiltinResult,
  type SparkPluginsSetEnabledResult,
  type SparkPluginsUninstallResult,
  type SparkPluginsValidateResult,
  type SparkPluginsHookConsentResult,
  type SparkPluginsWorkspaceTrustResult,
  isUserFacingPlugin,
} from "@spark/shared";
import type { PluginDiagnostic, PluginMetadata } from "@spark/contracts";
import {
  addSparkPluginMarketplace,
  configureSparkPlugin,
  describeSparkPlugin,
  enrichCachedClaudeMarketplaceIconsForOverview,
  getSparkPluginsOverview,
  installSparkMarketplacePlugin,
  removeSparkPluginMarketplace,
  resolveSparkPluginConfigWithSecrets,
  resolveSparkPlugins,
  resetSparkPluginConfig,
  restoreBuiltinPlugin as restoreBuiltinPluginCore,
  setSparkPluginEnabled,
  uninstallSparkMarketplacePlugin,
  updateSparkPluginMarketplace,
  validateSparkPlugin,
} from "../plugins.js";
import { listInstalledPluginRecords } from "@spark/adapters/plugins";
import { setPluginHookConsent } from "../plugin-hook-consent/index.js";
import { setWorkspacePluginTrust } from "../workspace-plugin-trust/index.js";
import { withPluginStorageLock } from "../lib/plugin-storage-lock.js";
import { getCliStorageRoot, getPluginStorageRoot } from "../app/paths.js";
import {
  createConfig,
  createConfigWithPluginMigrations,
  resolvePath,
  type ConfigResult,
} from "@spark/adapters/config";
import { parseParams, type ZCodeProtocolAgentServerContext } from "./server-types.js";

// Project the CLI PluginMetadata into the protocol-serializable SparkPluginInfo (only the fields the UI needs).
function toPluginInfo(plugin: PluginMetadata, configResult?: ConfigResult): SparkPluginInfo {
  const configuredOptions = Object.fromEntries(
    Object.entries(plugin.configuredOptions ?? {}).filter(
      ([key]) => plugin.userConfig?.[key]?.sensitive !== true,
    ),
  );
  const enabledSource = configResult?.sources.plugins.enabled[plugin.id];
  const optionSources = configResult?.sources.plugins.options[plugin.id];
  const rootSource =
    plugin.source === "inline" && configResult
      ? resolveInlinePluginRootSource(plugin.rootPath, configResult)
      : undefined;
  return {
    id: plugin.id,
    name: plugin.name,
    ...(plugin.description !== undefined ? { description: plugin.description } : {}),
    ...(plugin.version !== undefined ? { version: plugin.version } : {}),
    enabled: plugin.enabled,
    source: plugin.source,
    marketplace: plugin.marketplace,
    // The manifest author/homepage fallback fields (the store listing takes precedence).
    ...(plugin.author !== undefined ? { author: plugin.author } : {}),
    ...(plugin.authorUrl !== undefined ? { authorUrl: plugin.authorUrl } : {}),
    ...(plugin.homepage !== undefined ? { homepage: plugin.homepage } : {}),
    skillCount: plugin.skillCount,
    skillRootCount: plugin.skillRootCount,
    commandRootCount: plugin.commandRootCount,
    // The authoritative component manifest ships with list; name+description are enumerated by the loader (regardless of enabled state), for the details UI to show directly.
    components: plugin.components.map((group) => ({
      kind: group.kind,
      items: group.items.map((item) => ({
        name: item.name,
        ...(item.description ? { description: item.description } : {}),
      })),
    })),
    declaredMcpServerNames: plugin.declaredMcpServerNames,
    ...(plugin.hookConsentRequired === true ? { hookConsentRequired: true } : {}),
    ...(plugin.hookDigest !== undefined ? { hookDigest: plugin.hookDigest } : {}),
    ...(plugin.uiSurfaces?.length
      ? {
          uiSurfaces: plugin.uiSurfaces.map((surface) => ({
            pluginId: plugin.id,
            pluginName: plugin.name,
            id: surface.id,
            title: surface.title,
            ...(surface.icon ? { icon: surface.icon } : {}),
            server: surface.server,
            resourceUri: surface.resourceUri,
            availability: surface.availability,
          })),
        }
      : {}),
    mcpServerNames: plugin.mcpServerNames,
    hookDetails: plugin.hookDetails,
    rootPath: plugin.rootPath,
    // The plugin persistent data directory: handed by the App to the extension as ctx.extension.dataPath (plugin-compat.md "Storage Layout").
    dataPath: plugin.dataPath,
    ...(plugin.userConfig ? { userConfig: plugin.userConfig } : {}),
    ...(Object.keys(configuredOptions).length > 0 ? { configuredOptions } : {}),
    ...(rootSource ? { rootSource } : {}),
    ...(enabledSource ? { enabledSource } : {}),
    ...(optionSources && Object.keys(optionSources).length > 0 ? { optionSources } : {}),
    ...(plugin.workspaceTrust ? { workspaceTrust: plugin.workspaceTrust } : {}),
  };
}

function resolveInlinePluginRootSource(
  pluginRootPath: string,
  configResult: ConfigResult,
): "user" | "workspace" | undefined {
  const resolvedPluginRoot = normalizePluginRootForComparison(pluginRootPath);
  // Workspace first: when the same path appears in both config layers, the project declaration is the higher-priority attribution evidence.
  if (
    configResult.sources.plugins.dirs.workspace.some(
      (rootPath) => normalizePluginRootForComparison(rootPath) === resolvedPluginRoot,
    )
  ) {
    return "workspace";
  }
  if (
    configResult.sources.plugins.dirs.user.some(
      (rootPath) => normalizePluginRootForComparison(rootPath) === resolvedPluginRoot,
    )
  ) {
    return "user";
  }
  return undefined;
}

async function createPluginConfigView(
  context: ZCodeProtocolAgentServerContext,
  workspacePath: string,
  configScope: "user" | "workspace" | undefined,
): Promise<ConfigResult> {
  // Settings User and Workspace are now two config views of the same batch of Host Plugins.
  // If the User view kept loading project config, a Workspace override would be projected as the User current value;
  // not passing workingDirectory keeps the User/default layer, while package storage and the relative execution context are still decided by
  // the caller workspacePath.
  return createConfigWithPluginMigrations({
    env: context.deps?.env,
    ...(configScope === "user" ? {} : { workingDirectory: workspacePath }),
  });
}

function createMissingConfiguredPluginInfos(
  configResult: ConfigResult,
  discoveredPluginIds: ReadonlySet<string>,
): SparkPluginInfo[] {
  const configuredPluginIds = new Set([
    ...Object.keys(configResult.config.plugins.enabledPlugins),
    ...Object.keys(configResult.config.plugins.options),
  ]);
  return [...configuredPluginIds].flatMap((pluginId) => {
    if (discoveredPluginIds.has(pluginId)) return [];
    const separatorIndex = pluginId.lastIndexOf("@");
    if (separatorIndex <= 0 || separatorIndex === pluginId.length - 1) {
      return [];
    }
    const enabledSource = configResult.sources.plugins.enabled[pluginId];
    const optionSources = configResult.sources.plugins.options[pluginId];
    return [
      {
        id: pluginId,
        name: pluginId.slice(0, separatorIndex),
        enabled: configResult.config.plugins.enabledPlugins[pluginId] ?? false,
        source: "missing",
        marketplace: pluginId.slice(separatorIndex + 1),
        skillCount: 0,
        skillRootCount: 0,
        commandRootCount: 0,
        components: [],
        declaredMcpServerNames: [],
        mcpServerNames: [],
        rootPath: "",
        packageStatus: "missing",
        ...(enabledSource ? { enabledSource } : {}),
        ...(optionSources && Object.keys(optionSources).length > 0 ? { optionSources } : {}),
      },
    ];
  });
}

export function normalizePluginRootForComparison(
  rootPath: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const resolvedRoot = resolvePath(rootPath);
  // Windows paths are case-insensitive, and config and loader may return forward and back slashes respectively.
  // A direct string compare would misjudge the same Workspace plugins.dirs root as unowned.
  return platform === "win32" ? resolvedRoot.replaceAll("\\", "/").toLowerCase() : resolvedRoot;
}

function toPluginDiagnostic(diagnostic: PluginDiagnostic): SparkPluginDiagnostic {
  return {
    code: diagnostic.code,
    message: diagnostic.message,
    severity: diagnostic.severity,
    ...(diagnostic.pluginId !== undefined ? { pluginId: diagnostic.pluginId } : {}),
  };
}

export async function listPlugins(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<SparkPluginsListResult> {
  const params = parseParams(sparkPluginsListParamsSchema, rawParams);
  context.deps?.pluginPreparation?.signal.throwIfAborted();
  // optionSources must include sensitive keys migrated into the private file (values still filtered), or the settings page scope marker and
  // "Clear" button would disappear after the migration; so the projection uses the config view with the private file overlaid.
  const configResult = await resolveSparkPluginConfigWithSecrets({
    configResult: await createPluginConfigView(
      context,
      params.workspace.workspacePath,
      params.configScope,
    ),
    workingDirectory: params.workspace.workspacePath,
  });
  const outcome = await resolveSparkPlugins({
    pluginPreparation: context.deps?.pluginPreparation,
    pluginDiscovery: context.deps?.pluginDiscovery,
    workspaceIdentity: params.workspace.workspaceIdentity,
    remoteSessionId: params.workspace.remoteSessionId,
    configResult,
    logger: context.logger,
    workingDirectory: params.workspace.workspacePath,
  });
  // The startup fallback only means the capability is temporarily unavailable; management queries must not project it as a missing package on disk.
  context.deps?.pluginPreparation?.signal.throwIfAborted();
  const plugins = outcome.plugins.map((plugin) => toPluginInfo(plugin, configResult));
  return {
    plugins: [
      ...plugins,
      ...createMissingConfiguredPluginInfos(
        configResult,
        new Set(plugins.map((plugin) => plugin.id)),
      ),
    ].filter((plugin) => isUserFacingPlugin(plugin.id)),
    diagnostics: outcome.diagnostics.map(toPluginDiagnostic),
  };
}

export async function setPluginEnabled(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
  abortSignal?: AbortSignal,
): Promise<SparkPluginsSetEnabledResult> {
  const params = parseParams(sparkPluginsSetEnabledParamsSchema, rawParams);
  abortSignal?.throwIfAborted();
  const result = await setSparkPluginEnabled({
    abortSignal,
    pluginPreparation: context.deps?.pluginPreparation,
    pluginDiscovery: context.deps?.pluginDiscovery,
    workspaceIdentity: params.workspace.workspaceIdentity,
    remoteSessionId: params.workspace.remoteSessionId,
    enabled: params.enabled,
    logger: context.logger,
    plugin: params.pluginId,
    scope: params.scope,
    workingDirectory: params.workspace.workspacePath,
  });
  // The enable-config write is not rollbackable today; a cancel arriving mid-IO only blocks later responses and UI writes.
  abortSignal?.throwIfAborted();
  return {
    plugin: {
      ...toPluginInfo(result.plugin),
      enabledSource: params.scope ?? "user",
    },
    enabled: result.enabled,
  };
}

/** Trust a project-directory plugin in the settings page "Project" view; writes only the user-domain record, effective for sessions created afterwards. */
export async function setPluginWorkspaceTrust(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<SparkPluginsWorkspaceTrustResult> {
  const params = parseParams(sparkPluginsWorkspaceTrustParamsSchema, rawParams);
  const result = await setWorkspacePluginTrust({
    workingDirectory: params.workspace.workspacePath,
    workspaceIdentity: params.workspace.workspaceIdentity,
    env: context.deps?.env,
    pluginRoot: params.pluginRoot,
    declarationDigest: params.declarationDigest,
    trusted: params.trusted,
  });
  context.logger?.info("Workspace plugin trust decided", {
    pluginRoot: params.pluginRoot,
    trusted: params.trusted,
    accepted: result.accepted,
    ...(result.reasonCode ? { reasonCode: result.reasonCode } : {}),
  });
  return result;
}

/**
 * #41a: the settings page "Allow hook" button. Before consenting, re-discover the plugin and re-check the current hook declaration digest -
 * refuse if the declarations changed after being shown (avoiding "approved A, executed B"); revoking does not require the digest to match.
 */
export async function setPluginHookConsentHandler(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<SparkPluginsHookConsentResult> {
  const params = parseParams(sparkPluginsHookConsentParamsSchema, rawParams);
  if (params.consented) {
    const outcome = await resolveSparkPlugins({
      env: context.deps?.env,
      logger: context.logger,
      workingDirectory: params.workspace.workspacePath,
      workspaceIdentity: params.workspace.workspaceIdentity,
      remoteSessionId: params.workspace.remoteSessionId,
    });
    const current = outcome.plugins.find((plugin) => plugin.id === params.pluginId);
    if (!current?.hookDigest || current.hookDigest !== params.hookDigest) {
      context.logger?.info("Plugin hook consent rejected: declarations changed", {
        pluginId: params.pluginId,
      });
      return { accepted: false, reasonCode: "plugin_hooks_changed" };
    }
  }
  const result = await setPluginHookConsent({
    pluginId: params.pluginId,
    hookDigest: params.hookDigest,
    consented: params.consented,
  });
  context.logger?.info("Plugin hook consent decided", {
    pluginId: params.pluginId,
    consented: params.consented,
    accepted: result.accepted,
  });
  return result.accepted
    ? { accepted: true }
    : { accepted: false, reasonCode: "plugin_hook_consent_unavailable" };
}

export async function getPluginsOverview(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<SparkPluginsOverviewResult> {
  const params = parseParams(sparkPluginsOverviewParamsSchema, rawParams);
  context.deps?.pluginPreparation?.signal.throwIfAborted();
  enrichCachedClaudeMarketplaceIconsForOverview({
    logger: context.logger,
    workingDirectory: params.workspace.workspacePath,
  });
  const overview = await getSparkPluginsOverview({
    pluginPreparation: context.deps?.pluginPreparation,
    pluginDiscovery: context.deps?.pluginDiscovery,
    workspaceIdentity: params.workspace.workspaceIdentity,
    remoteSessionId: params.workspace.remoteSessionId,
    configResult: await createPluginConfigView(
      context,
      params.workspace.workspacePath,
      params.configScope,
    ),
    logger: context.logger,
    workingDirectory: params.workspace.workspacePath,
  });
  // A budget expiring mid-query walks the established failure channel too, avoiding overwriting the installed state with an empty discovery result.
  context.deps?.pluginPreparation?.signal.throwIfAborted();
  // The extension summary enters the listing only when asked: both listing and results are strict, and the CLI old services parsing a new key would break
  // the whole store page (docs/plugins/plugin-publishing.md section 4.3). Services able to ask this way have read the capability bit first.
  const withSummary = params.includeExtensionSummary === true;
  return {
    marketplaces: overview.marketplaces.map(toMarketplaceSummary),
    availablePlugins: overview.availablePlugins
      .filter((plugin) => isUserFacingPlugin(plugin.id))
      .map((plugin) => toAvailablePluginSummary(withExtensionSummary(plugin, withSummary))),
    installedPlugins: overview.installedPlugins
      .filter((plugin) => isUserFacingPlugin(plugin.id))
      .map((plugin) => toInstalledPluginSummary(withExtensionSummary(plugin, withSummary))),
    restorableBuiltins: overview.restorableBuiltins
      .filter((plugin) => isUserFacingPlugin(plugin.id))
      .map(toAvailablePluginSummary),
    diagnostics: overview.diagnostics.map(toPluginDiagnostic),
    capability: { supported: true },
  };
}

export async function addPluginMarketplace(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
  abortSignal?: AbortSignal,
): Promise<SparkPluginsMarketplaceMutationResult> {
  const params = parseParams(sparkPluginsMarketplaceAddParamsSchema, rawParams);
  const marketplace = await addSparkPluginMarketplace({
    abortSignal,
    dryRun: params.dryRun,
    logger: context.logger,
    source: params.source,
    workingDirectory: params.workspace.workspacePath,
  });
  return { marketplace: toMarketplaceSummary(marketplace), diagnostics: [] };
}

export async function removePluginMarketplace(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<SparkPluginsMarketplaceMutationResult> {
  const params = parseParams(sparkPluginsMarketplaceRemoveParamsSchema, rawParams);
  await removeSparkPluginMarketplace({
    logger: context.logger,
    marketplace: params.marketplace,
    workingDirectory: params.workspace.workspacePath,
  });
  return { diagnostics: [] };
}

export async function updatePluginMarketplace(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
  abortSignal?: AbortSignal,
): Promise<SparkPluginsMarketplaceMutationResult> {
  const params = parseParams(sparkPluginsMarketplaceUpdateParamsSchema, rawParams);
  const result = await updateSparkPluginMarketplace({
    abortSignal,
    logger: context.logger,
    marketplace: params.marketplace,
    workingDirectory: params.workspace.workspacePath,
  });
  return {
    marketplaces: result.marketplaces.map(toMarketplaceSummary),
    diagnostics: result.diagnostics.map(toPluginDiagnostic),
  };
}

export async function installPlugin(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
  abortSignal?: AbortSignal,
): Promise<SparkPluginsInstallResult> {
  const params = parseParams(sparkPluginsInstallParamsSchema, rawParams);
  const result = await installSparkMarketplacePlugin({
    pluginPreparation: context.deps?.pluginPreparation,
    pluginDiscovery: context.deps?.pluginDiscovery,
    workspaceIdentity: params.workspace.workspaceIdentity,
    remoteSessionId: params.workspace.remoteSessionId,
    abortSignal,
    dryRun: params.dryRun,
    logger: context.logger,
    marketplace: params.marketplace,
    pluginName: params.pluginName,
    scope: params.scope,
    workingDirectory: params.workspace.workspacePath,
  });
  return {
    dependencyClosure: result.dependencyClosure,
    installedPlugins: result.installedPlugins.map(toInstalledPluginSummary),
    diagnostics: result.diagnostics.map(toPluginDiagnostic),
  };
}

export async function uninstallPlugin(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<SparkPluginsUninstallResult> {
  const params = parseParams(sparkPluginsUninstallParamsSchema, rawParams);
  const removed = await uninstallSparkMarketplacePlugin({
    pluginPreparation: context.deps?.pluginPreparation,
    pluginDiscovery: context.deps?.pluginDiscovery,
    workspaceIdentity: params.workspace.workspaceIdentity,
    remoteSessionId: params.workspace.remoteSessionId,
    logger: context.logger,
    marketplace: params.marketplace,
    pluginId: params.pluginId,
    pluginName: params.pluginName,
    removeCache: params.removeCache,
    workingDirectory: params.workspace.workspacePath,
  });
  return {
    ...(removed ? { removedPlugin: toInstalledPluginSummary(removed) } : {}),
    diagnostics: [],
  };
}

export async function updatePlugin(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<SparkPluginsInstallResult> {
  const params = parseParams(sparkPluginsUpdateParamsSchema, rawParams);
  const pluginStorageRoot = resolvePluginStorageRoot(params.workspace.workspacePath);
  // Pick the records to update inside the same write lock, avoiding reinstalling a plugin unloaded while waiting for the lock.
  return withPluginStorageLock(pluginStorageRoot, async (lock) => {
    const installed = listInstalledPluginRecords(pluginStorageRoot).filter((record) => {
      if (params.pluginId) return record.id === params.pluginId;
      if (params.marketplace) return record.marketplace === params.marketplace;
      return true;
    });
    const installedPlugins: SparkInstalledPluginSummary[] = [];
    const dependencyClosure: string[] = [];
    // Aggregate the diagnostics each record reinstall produced: installSparkMarketplacePlugin does not throw on failure, but returns
    // a CLI-shaped PluginDiagnostic (see toMarketplaceInstallDiagnostic on its error branch),
    // projected entry by entry through the protocol-side toPluginDiagnostic into SparkPluginDiagnostic and returned,
    // so a failed reinstall is exposed explicitly instead of silently "succeeding".
    const diagnostics: SparkPluginDiagnostic[] = [];
    for (const record of installed) {
      const result = await installSparkMarketplacePlugin({
        pluginStorageRoot: lock.root,
        pluginStorageLock: lock,
        pluginPreparation: context.deps?.pluginPreparation,
        pluginDiscovery: context.deps?.pluginDiscovery,
        workspaceIdentity: params.workspace.workspaceIdentity,
        remoteSessionId: params.workspace.remoteSessionId,
        logger: context.logger,
        marketplace: record.marketplace,
        pluginName: record.name,
        scope: record.scope,
        workingDirectory: params.workspace.workspacePath,
      });
      installedPlugins.push(...result.installedPlugins.map(toInstalledPluginSummary));
      dependencyClosure.push(...result.dependencyClosure);
      diagnostics.push(...result.diagnostics.map(toPluginDiagnostic));
    }
    return { dependencyClosure, installedPlugins, diagnostics };
  });
}

// Restore a suppressed ("uninstalled") builtin plugin: clear the suppressedBuiltins marker and re-seed immediately.
// The bootstrap-side function of the same name is aliased restoreBuiltinPluginCore, avoiding a clash with this protocol handler.
export async function restoreBuiltinPlugin(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<SparkPluginsRestoreBuiltinResult> {
  const params = parseParams(sparkPluginsRestoreBuiltinParamsSchema, rawParams);
  await restoreBuiltinPluginCore({
    pluginPreparation: context.deps?.pluginPreparation,
    pluginDiscovery: context.deps?.pluginDiscovery,
    workspaceIdentity: params.workspace.workspaceIdentity,
    remoteSessionId: params.workspace.remoteSessionId,
    logger: context.logger,
    pluginId: params.pluginId,
    workingDirectory: params.workspace.workspacePath,
  });
  return { pluginId: params.pluginId, diagnostics: [] };
}

export async function configurePlugin(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<SparkPluginsConfigureResult> {
  const params = parseParams(sparkPluginsConfigureParamsSchema, rawParams);
  await configureSparkPlugin({
    pluginPreparation: context.deps?.pluginPreparation,
    pluginDiscovery: context.deps?.pluginDiscovery,
    workspaceIdentity: params.workspace.workspaceIdentity,
    remoteSessionId: params.workspace.remoteSessionId,
    clearOptionKeys: params.clearOptionKeys,
    dryRun: params.dryRun,
    logger: context.logger,
    options: params.options,
    pluginId: params.pluginId,
    scope: params.scope,
    workingDirectory: params.workspace.workspacePath,
  });
  return { pluginId: params.pluginId, diagnostics: [] };
}

export async function resetPluginConfig(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<SparkPluginsConfigureResult> {
  const params = parseParams(sparkPluginsResetConfigParamsSchema, rawParams);
  await resetSparkPluginConfig({
    logger: context.logger,
    pluginId: params.pluginId,
    scope: params.scope,
    workingDirectory: params.workspace.workspacePath,
  });
  return { pluginId: params.pluginId, diagnostics: [] };
}

export async function validatePlugin(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<SparkPluginsValidateResult> {
  const params = parseParams(sparkPluginsValidateParamsSchema, rawParams);
  const diagnostics = await validateSparkPlugin({
    logger: context.logger,
    marketplace: params.marketplace,
    pluginName: params.pluginName,
    source: params.source,
    workingDirectory: params.workspace.workspacePath,
  });
  return {
    ok: diagnostics.every((diagnostic) => diagnostic.severity !== "error"),
    diagnostics: diagnostics.map(toPluginDiagnostic),
    compatibility: {
      runnable: ["skills", "commands", "hooks", "mcpServers", "userConfig"],
      diagnosticOnly: ["agents", "lspServers", "outputStyles", "channels", "settings"],
      unsupported: ["mcpb", "dxt", "npm", "hostPattern", "pathPattern"],
    },
  };
}

export async function describePlugin(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): Promise<SparkPluginsDescribeResult> {
  const params = parseParams(sparkPluginsDescribeParamsSchema, rawParams);
  // The installed directories, cached manifests and temporary source resolution hold no lock; only lazy manifest writes enter the lock.
  const result = await describeSparkPlugin({
    logger: context.logger,
    marketplace: params.marketplace,
    pluginName: params.pluginName,
    workingDirectory: params.workspace.workspacePath,
  });
  const components: SparkPluginComponentGroup[] = result.components.map((group) => ({
    kind: group.kind,
    items: group.items.map((item) => ({
      name: item.name,
      ...(item.description ? { description: item.description } : {}),
    })),
  }));
  const diagnostics = result.diagnostics.map(toPluginDiagnostic);
  return {
    components,
    ...(diagnostics.length > 0 ? { diagnostics } : {}),
    ...(result.metadata ? { metadata: result.metadata } : {}),
  };
}

function toMarketplaceSummary(input: {
  id: string;
  name: string;
  source: Record<string, unknown>;
  description?: string;
  lastUpdated?: string;
  pluginCount: number;
  isOfficial?: boolean;
  featured?: string[];
  refreshFailure?: SparkPluginMarketplaceSummary["refreshFailure"];
}): SparkPluginMarketplaceSummary {
  return {
    id: input.id,
    name: input.name,
    source: input.source,
    ...(input.description ? { description: input.description } : {}),
    ...(input.lastUpdated ? { lastUpdated: input.lastUpdated } : {}),
    pluginCount: input.pluginCount,
    ...(input.isOfficial !== undefined ? { isOfficial: input.isOfficial } : {}),
    ...(input.featured ? { featured: input.featured } : {}),
    ...(input.refreshFailure ? { refreshFailure: input.refreshFailure } : {}),
  };
}

/** Merge the CLI-internal extension summary into the listing when asked; returned verbatim otherwise (the summary never goes on the wire). */
function withExtensionSummary<
  T extends { listing?: SparkPluginStoreListing; extensionSummary?: SparkPluginExtensionSummary },
>(plugin: T, include: boolean): T {
  if (!include || !plugin.extensionSummary) return plugin;
  return { ...plugin, listing: { ...plugin.listing, extensionSummary: plugin.extensionSummary } };
}

function toAvailablePluginSummary(input: {
  id: string;
  name: string;
  marketplace: string;
  description?: string;
  version?: string;
  installed: boolean;
  componentTypes?: string[];
  listing?: SparkAvailablePluginSummary["listing"];
}): SparkAvailablePluginSummary {
  return {
    id: input.id,
    name: input.name,
    marketplace: input.marketplace,
    ...(input.description ? { description: input.description } : {}),
    ...(input.version ? { version: input.version } : {}),
    installed: input.installed,
    ...(input.componentTypes ? { componentTypes: input.componentTypes } : {}),
    ...(input.listing ? { listing: input.listing } : {}),
  };
}

function toInstalledPluginSummary(input: {
  id: string;
  name: string;
  marketplace: string;
  description?: string;
  version?: string;
  enabled: boolean;
  scope: "user" | "workspace";
  installPath?: string;
  installedAt?: string;
  componentTypes?: string[];
  hookDetails?: SparkInstalledPluginSummary["hookDetails"];
  updateStatus?: "none" | "update-available" | "version-changed";
  latestVersion?: string;
  listing?: SparkInstalledPluginSummary["listing"];
}): SparkInstalledPluginSummary {
  return {
    id: input.id,
    name: input.name,
    marketplace: input.marketplace,
    ...(input.description ? { description: input.description } : {}),
    ...(input.version ? { version: input.version } : {}),
    enabled: input.enabled,
    scope: input.scope,
    ...(input.installPath ? { installPath: input.installPath } : {}),
    ...(input.installedAt ? { installedAt: input.installedAt } : {}),
    ...(input.componentTypes ? { componentTypes: input.componentTypes } : {}),
    ...(input.hookDetails ? { hookDetails: input.hookDetails } : {}),
    ...(input.updateStatus ? { updateStatus: input.updateStatus } : {}),
    ...(input.latestVersion ? { latestVersion: input.latestVersion } : {}),
    ...(input.listing ? { listing: input.listing } : {}),
  };
}

function resolvePluginStorageRoot(workingDirectory: string): string {
  const config = createConfig({ workingDirectory });
  const storageRoot = resolvePath(config.config.storage.dir);
  return getPluginStorageRoot(getCliStorageRoot(storageRoot));
}
