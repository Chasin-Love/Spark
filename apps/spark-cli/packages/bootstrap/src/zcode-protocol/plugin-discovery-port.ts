import {
  SuggestPluginInstallOutputSchema,
  type PluginActivationPort,
  type PluginActivationStatus,
  type PluginDiscoveryCandidate,
  type PluginDiscoveryPort,
  type SessionId,
} from "@spark/contracts";
import { boundPluginLocalizedText } from "@spark/shared/zcode-protocol-v4";
import { buildPluginReferenceCatalog } from "@spark/core";
import {
  createConfig,
  createConfigWithPluginMigrations,
  resolvePath,
} from "@spark/adapters/config";
import {
  isDiscoverableOfficialPlugin,
  SPARK_OFFICIAL_PLUGIN_MARKETPLACE_ID,
  type SparkWorkspaceRef,
} from "@spark/shared";
import {
  getSparkPluginsOverview,
  resolveSparkPlugins,
  installSparkMarketplacePlugin,
  setSparkPluginEnabled,
  updateSparkPluginMarketplace,
} from "../plugins.js";
import { getCliStorageRoot, getPluginStorageRoot } from "../app/paths.js";
import { type PluginStorageLock, withPluginStorageLock } from "../lib/plugin-storage-lock.js";
import { createPluginDiscoveryPort } from "../plugin-discovery/port.js";
import { officialPluginCatalogRefresh } from "../plugin-discovery/refresh.js";
import { requestPluginSessionReload } from "./session-residency.js";
import { confirmPluginInstall } from "./plugin-install-interaction.js";
import type {
  ZCodeProtocolAgentServerContext,
  ZCodeProtocolSessionRecord,
} from "./server-types.js";

const DESCRIPTION_LIMIT = 4_000;
const boundText = (value?: string) => value?.slice(0, DESCRIPTION_LIMIT);

/** Discovery, install and session init use the same Host identity and plugin preparation cache. */
export function createProtocolPluginDiscoveryPort(
  server: ZCodeProtocolAgentServerContext,
  workspace: SparkWorkspaceRef,
  sessionId: string,
  activationPort?: PluginActivationPort,
  owner?: () => ZCodeProtocolSessionRecord | undefined,
): PluginDiscoveryPort {
  const options = {
    workingDirectory: workspace.workspacePath,
    logger: server.logger,
    workspaceIdentity: workspace.workspaceIdentity,
    remoteSessionId: workspace.remoteSessionId,
    pluginDiscovery: server.deps.pluginDiscovery,
    pluginPreparation: server.deps.pluginPreparation,
  };
  function invalidate() {
    options.pluginPreparation?.invalidate();
    options.pluginDiscovery?.invalidate?.();
  }
  const storageRoot = getPluginStorageRoot(
    getCliStorageRoot(resolvePath(createConfig(options).config.storage.dir)),
  );
  async function catalog(
    pluginStorageLock?: PluginStorageLock,
  ): Promise<PluginDiscoveryCandidate[]> {
    const configResult = await createConfigWithPluginMigrations(options);
    const overview = await getSparkPluginsOverview({
      ...options,
      configResult,
      pluginStorageRoot: storageRoot,
      pluginStorageLock,
    });
    const outcome = await resolveSparkPlugins({
      ...options,
      configResult,
      pluginStorageRoot: storageRoot,
    });
    const references = buildPluginReferenceCatalog(outcome.plugins).plugins;
    const loaded = new Map(outcome.plugins.map((plugin) => [plugin.id, plugin]));
    const entries = new Map(
      [...overview.availablePlugins, ...overview.restorableBuiltins].map((entry) => [
        entry.id,
        entry,
      ]),
    );
    return [...entries.values()]
      .filter((entry) => isDiscoverableOfficialPlugin(entry.id))
      .flatMap((entry) => {
        const reference = references.find((plugin) => plugin.pluginId === entry.id);
        if (reference?.conflictingPluginIds.length) return [];
        const plugin = loaded.get(entry.id);
        if (
          outcome.plugins.some(
            (other) => other.enabled && other.name === entry.name && other.id !== entry.id,
          )
        )
          return [];
        const installed = Boolean(plugin) || entry.installed;
        const enabled = plugin?.enabled ?? false;
        const listing = entry.listing;
        return [
          {
            pluginId: entry.id,
            name: entry.name,
            displayName: listing?.displayName,
            displayNameI18n: boundPluginLocalizedText(listing?.displayNameI18n),
            description: boundText(entry.description ?? plugin?.description),
            descriptionI18n: boundPluginLocalizedText(listing?.descriptionI18n),
            category: listing?.category,
            icon: listing?.icon,
            examplePrompts: [
              ...(listing?.examplePrompts ?? []),
              ...Object.values(listing?.examplePromptsI18n ?? {}).flat(),
            ]
              .slice(0, 20)
              .map((text) => text.slice(0, 1_000)),
            installed,
            enabled,
            action: !installed
              ? ("install" as const)
              : enabled
                ? ("none" as const)
                : ("enable" as const),
            // Session confirmation authorizes only the current workspace; user-level disables and other-workspace overrides stay untouched.
            scope: "workspace" as const,
          },
        ];
      });
  }
  async function resolve(pluginId: string, lock?: PluginStorageLock) {
    return (await catalog(lock)).find((entry) => entry.pluginId === pluginId);
  }
  return createPluginDiscoveryPort({
    list: () => catalog(),
    resolve,
    refresh: async (request) => {
      const lastUpdated = (await getSparkPluginsOverview(options)).marketplaces.find(
        (market) => market.id === SPARK_OFFICIAL_PLUGIN_MARKETPLACE_ID,
      )?.lastUpdated;
      return officialPluginCatalogRefresh.ensure(
        storageRoot,
        lastUpdated,
        async (signal) => {
          const result = await updateSparkPluginMarketplace({
            ...options,
            pluginStorageRoot: storageRoot,
            marketplace: SPARK_OFFICIAL_PLUGIN_MARKETPLACE_ID,
            abortSignal: signal,
          });
          invalidate();
          if (result.diagnostics.some((item) => item.severity === "error"))
            throw new Error("official_marketplace_refresh_failed");
        },
        request,
      );
    },
    confirm: (plugin, reason, context) => confirmPluginInstall(server, plugin, reason, context),
    async apply(expected, context) {
      return withPluginStorageLock(
        storageRoot,
        async (lock) => {
          context.signal.throwIfAborted();
          const current = await resolve(expected.pluginId, lock);
          if (!current) throw new Error("plugin_no_longer_available");
          if (current.action === "none") return false;
          if (current.action !== expected.action || current.scope !== expected.scope)
            throw new Error("plugin_state_changed");
          if (current.action === "install") {
            const result = await installSparkMarketplacePlugin({
              ...options,
              pluginStorageRoot: lock.root,
              pluginStorageLock: lock,
              pluginName: current.name,
              marketplace: SPARK_OFFICIAL_PLUGIN_MARKETPLACE_ID,
              scope: "user",
              abortSignal: context.signal,
            });
            const error = result.diagnostics.find((item) => item.severity === "error");
            if (error || result.installedPlugins.length === 0)
              throw new Error(error?.message ?? "plugin_install_empty");
            invalidate();
          }
          try {
            // The old flow wrote only the user install, and a workspace leftover false overrode it; confirmation now also authorizes the current-workspace enable.
            await setSparkPluginEnabled({
              ...options,
              pluginStorageRoot: lock.root,
              pluginStorageLock: lock,
              plugin: current.pluginId,
              abortSignal: context.signal,
              enabled: true,
              scope: current.scope,
            });
          } catch (error) {
            if (current.action !== "install") throw error;
            throw new Error(
              `Plugin is installed, but could not enable it in this workspace: ${error instanceof Error ? error.message : String(error)}`,
              { cause: error },
            );
          }
          invalidate();
          const installed = await resolve(current.pluginId, lock);
          if (!installed?.installed || !installed.enabled)
            throw new Error("plugin_install_verification_failed");
          return true;
        },
        undefined,
        context.signal,
      );
    },
    async activate(pluginId, context, changed) {
      // Once installed to disk, reload is registered; missing config or OAuth does not equal install failure.
      let status: PluginActivationStatus = "refreshRequired";
      if (changed) {
        if (activationPort)
          status = await activationPort.activate({ sessionId, pluginId, ...workspace }, context);
        else {
          const record = owner?.();
          if (record) requestPluginSessionReload(server, record);
        }
      }
      const plugin = (await resolveSparkPlugins(options)).plugins.find(
        (entry) => entry.id === pluginId,
      );
      if (plugin && !plugin.enabled) return "disabled";
      if (!plugin) return "needsConfiguration";
      if (
        plugin?.userConfig &&
        Object.entries(plugin.userConfig).some(([key, option]) => {
          const value = plugin.configuredOptions?.[key] ?? option.default;
          return option.required === true && (value === undefined || value === "");
        })
      ) {
        return "needsConfiguration";
      }
      return status;
    },
    async readSkipped() {
      const skipped = new Map<string, string | undefined>();
      const messages =
        (await server.deps.sessionStore?.messages({ sessionID: sessionId as SessionId })) ?? [];
      for (const message of messages)
        for (const part of message.parts) {
          if (
            part.type !== "tool" ||
            part.tool !== "SuggestPluginInstall" ||
            part.state.status !== "completed"
          )
            continue;
          try {
            const result = SuggestPluginInstallOutputSchema.safeParse(
              JSON.parse(part.state.output),
            );
            if (result.success && result.data.status === "skipped")
              skipped.set(result.data.pluginId, message.info.anchor?.turnId);
            else if (
              result.success &&
              ["installed", "enabled", "alreadyAvailable"].includes(result.data.status)
            )
              skipped.delete(result.data.pluginId);
          } catch {
            /* Historical tool output may be non-JSON; install intent must not be inferred from arbitrary bodies. */
          }
        }
      return skipped;
    },
  });
}
