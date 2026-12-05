import type { ConfigResult } from "@spark/adapters/config";
import type { PluginLoadOutcome } from "@spark/contracts";
import { SPARK_OFFICIAL_PLUGIN_MARKETPLACE } from "@spark/contracts";
import {
  listSparkPlugins,
  setSparkPluginEnabled,
  uninstallSparkMarketplacePlugin,
} from "../plugins.js";
import type {
  SparkApp,
  SparkAppOptions,
  SparkPluginSetResult,
  SparkPluginUninstallResult,
} from "./types.js";

type PluginFacade = Pick<SparkApp, "listPlugins" | "setPluginEnabled" | "uninstallPlugin">;

interface CreatePluginFacadeOptions {
  workspaceIdentity?: string;
  remoteSessionId?: string;
  pluginPreparation?: SparkAppOptions["pluginPreparation"];
  pluginDiscovery?: SparkAppOptions["pluginDiscovery"];
  configResult: ConfigResult;
  env?: NodeJS.ProcessEnv;
  officialPluginRoots?: string[];
  pluginStorageRoot?: string;
  workingDirectory: string;
}

function createPluginFacade(options: CreatePluginFacadeOptions): PluginFacade {
  let enabledPlugins = { ...options.configResult.config.plugins.enabledPlugins };
  // suppressedBuiltins must also be mirrored in-session: after uninstalling a built-in plugin, keeping the startup-time suppression set would have a later list
  // resolve it back out. Maintain a local copy just like enabledPlugins, updated on uninstall.
  let suppressedBuiltins = [...options.configResult.config.plugins.suppressedBuiltins];
  const commonOptions = () => ({
    configResult: currentConfigResult(options.configResult, enabledPlugins, suppressedBuiltins),
    env: options.env,
    officialPluginRoots: options.officialPluginRoots,
    pluginStorageRoot: options.pluginStorageRoot,
    pluginPreparation: options.pluginPreparation,
    pluginDiscovery: options.pluginDiscovery,
    workspaceIdentity: options.workspaceIdentity,
    remoteSessionId: options.remoteSessionId,
    workingDirectory: options.workingDirectory,
  });

  return {
    listPlugins: async (): Promise<PluginLoadOutcome> => listSparkPlugins(commonOptions()),
    setPluginEnabled: async (plugin: string, enabled: boolean): Promise<SparkPluginSetResult> => {
      const result = await setSparkPluginEnabled({
        ...commonOptions(),
        enabled,
        plugin,
      });
      enabledPlugins = {
        ...enabledPlugins,
        [result.plugin.id]: result.enabled,
      };
      return result;
    },
    uninstallPlugin: async (plugin: string): Promise<SparkPluginUninstallResult> => {
      const removed = await uninstallSparkMarketplacePlugin({
        ...commonOptions(),
        pluginId: plugin,
      });
      if (removed) {
        // Uninstalling clears enabledPlugins[id] in the user config; sync the local cache so a later list does not resolve the enabled state by the stale value.
        const next = { ...enabledPlugins };
        delete next[removed.id];
        enabledPlugins = next;
        // Uninstalling a built-in (official) plugin writes a suppressedBuiltins marker; sync the local suppression set,
        // or a later list in the same session would use the startup-time stale set and resolve it back out.
        if (removed.marketplace === SPARK_OFFICIAL_PLUGIN_MARKETPLACE) {
          if (!suppressedBuiltins.includes(removed.id)) {
            suppressedBuiltins = [...suppressedBuiltins, removed.id];
          }
        }
      }
      return { removed };
    },
  };
}

export function createPluginFacadeForApp(input: {
  configResult: ConfigResult;
  options: SparkAppOptions;
  workingDirectory: string;
}): PluginFacade {
  return createPluginFacade({
    configResult: input.configResult,
    env: input.options.env,
    officialPluginRoots: input.options.officialPluginRoots,
    pluginStorageRoot: input.options.pluginStorageRoot,
    pluginPreparation: input.options.pluginPreparation,
    pluginDiscovery: input.options.pluginDiscovery,
    workspaceIdentity: input.options.runtimeConfig?.memory?.workspaceIdentity,
    remoteSessionId: input.options.runtimeConfig?.remoteSessionId,
    workingDirectory: input.workingDirectory,
  });
}

function currentConfigResult(
  configResult: ConfigResult,
  enabledPlugins: Record<string, boolean>,
  suppressedBuiltins: string[],
): ConfigResult {
  return {
    ...configResult,
    config: {
      ...configResult.config,
      plugins: {
        ...configResult.config.plugins,
        enabledPlugins,
        suppressedBuiltins,
      },
    },
  };
}
