import type { Event, IDisposable } from "@spark/rpc";
import type { SparkPluginUserConfigOption } from "@spark/shared";
import {
  ExtensionError,
  type ExtensionSettings,
  type ExtensionSettingsUpdate,
} from "@spark/shared/extension-host";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { IPluginManagementService } from "#src/plugins/pluginManagement.js";
import type { PluginUserOptionsReader } from "#src/spark-agent/pluginHostQueriesClient.js";

// Plugin settings backend (docs/plugins/extension-host.md sections 16.7, 18.1 H1, (1) call an existing service):
// the capabilities settings.get / settings.onDidChange / settings.update.
// - The owner of values is the CLI: read plugins/readUserOptions (the effective user-layer values, including sensitive values). The reader is only inside the Window Host process,
//   not on any RPC channel; here only the caller's own plugin's values are handed out (the gateway injects the plugin id).
// - An old CLI has no plugins/readUserOptions: take non-sensitive values from plugins/list (user view), and warn only once for the whole Window Host.
// - The change signal comes from the successful return of the plugin management service (configure / reset_config, user scope), and files are not watched.
// - settings.update: validate the key and value type against this plugin's userConfig, then write the user layer through the same plugin management service
//   (the same path as saving on the settings page); the success signal fires onDidChange as usual.
// The log contains no values, only the plugin id and key count.

export interface SettingsBackendDeps {
  /** The reader inside the Window Host process (getPluginUserOptionsReader); when absent it is handled as an old CLI. */
  reader: PluginUserOptionsReader | undefined;
  pluginManagement: Pick<IPluginManagementService, "listPlugins" | "configurePlugin">;
  /** The local directory used to read the user-level plugin manifest (the same one as the static table). */
  inventoryWorkspacePath: string;
  logger: Pick<ServiceLogger, "info" | "warn">;
}

export interface SettingsBackend {
  get(pluginId: string): Promise<ExtensionSettings>;
  /** Pushed only to this plugin's subscribers; no initial value is pushed after subscribing. */
  onDidChange(pluginId: string): Event<ExtensionSettings>;
  /** Write this plugin's user-layer settings (section 18.1 H1). Throws invalid-input when the key is not in userConfig or the value type does not match. */
  update(pluginId: string, input: ExtensionSettingsUpdate): Promise<undefined>;
  /** This plugin's user-layer settings were saved or reset successfully: when there are subscribers, read the current value once and push it. Serialized in call order. */
  notifyChanged(pluginId: string): void;
  dispose(): void;
}

function describe(error: unknown): string {
  if (typeof error === "object" && error !== null) {
    const data = (error as { data?: { code?: unknown } }).data;
    if (typeof data?.code === "string") return data.code;
  }
  return error instanceof Error ? error.name : "unknown";
}

/** The value type follows the option type in userConfig: number needs a number, boolean needs a boolean, and the rest (string, directory, file, unspecified) need a string. */
function matchesOptionType(
  option: SparkPluginUserConfigOption,
  value: ExtensionSettings["values"][string],
): boolean {
  if (option.type === "number") return typeof value === "number";
  if (option.type === "boolean") return typeof value === "boolean";
  return typeof value === "string";
}

export function createSettingsBackend(deps: SettingsBackendDeps): SettingsBackend {
  const listeners = new Map<string, Set<(settings: ExtensionSettings) => void>>();
  let warnedUnsupported = false;
  let notifyChain: Promise<void> = Promise.resolve();
  let disposed = false;

  /** This plugin in the user view (the same manifest directory as the static table): manifest defaults, userConfig and non-sensitive configured values. */
  const readPlugin = async (pluginId: string) => {
    const result = await deps.pluginManagement.listPlugins({
      workspacePath: deps.inventoryWorkspacePath,
      configScope: "user",
    });
    const plugin = result.plugins.find((candidate) => candidate.id === pluginId);
    if (!plugin) throw new ExtensionError("internal", `plugin is not installed: ${pluginId}`);
    return plugin;
  };

  /** Old CLI: manifest defaults (non-sensitive keys) combined with configuredOptions (sensitive values already filtered by plugins/list). */
  const readNonSensitive = async (pluginId: string): Promise<ExtensionSettings> => {
    const plugin = await readPlugin(pluginId);
    const values: ExtensionSettings["values"] = {};
    for (const [key, option] of Object.entries(plugin.userConfig ?? {})) {
      if (option.sensitive !== true && option.default !== undefined) values[key] = option.default;
    }
    return { values: { ...values, ...plugin.configuredOptions } };
  };

  const get = async (pluginId: string): Promise<ExtensionSettings> => {
    let result: Awaited<ReturnType<PluginUserOptionsReader["readPluginUserOptions"]>>;
    try {
      result = deps.reader
        ? await deps.reader.readPluginUserOptions({ pluginId })
        : { supported: false };
    } catch (error) {
      // Errors carry only the plugin id and error code; the CLI's error message itself does not contain values either.
      deps.logger.warn(undefined, `settings read failed plugin=${pluginId} (${describe(error)})`);
      throw new ExtensionError("internal", `settings are not available: ${pluginId}`);
    }
    if (result.supported) return { values: result.values };
    if (!warnedUnsupported) {
      warnedUnsupported = true;
      deps.logger.warn(
        undefined,
        "plugins/readUserOptions is not supported by this CLI; settings.get returns non-sensitive values only",
      );
    }
    return readNonSensitive(pluginId);
  };

  const update = async (pluginId: string, input: ExtensionSettingsUpdate): Promise<undefined> => {
    const userConfig = (await readPlugin(pluginId)).userConfig ?? {};
    const values = input.values ?? {};
    const clear = input.clear ?? [];
    // The CLI does not check whether a key belongs to the manifest (it writes it as is), so it is rejected here by userConfig. The message lists only key names, not values.
    const unknown = [...new Set([...Object.keys(values), ...clear])].filter(
      (key) => !Object.hasOwn(userConfig, key),
    );
    if (unknown.length > 0) {
      throw new ExtensionError(
        "invalid-input",
        `settings.update: not in this plugin's userConfig: ${unknown.join(", ")}`,
      );
    }
    const mismatched = Object.entries(values)
      .filter(([key, value]) => !matchesOptionType(userConfig[key]!, value))
      .map(([key]) => key);
    if (mismatched.length > 0) {
      throw new ExtensionError(
        "invalid-input",
        `settings.update: value type does not match userConfig: ${mismatched.join(", ")}`,
      );
    }
    try {
      // The same service and scope as saving on the settings page: the CLI writes sensitive keys into a private file per the manifest; the success signal fires onDidChange.
      await deps.pluginManagement.configurePlugin({
        workspacePath: deps.inventoryWorkspacePath,
        pluginId,
        options: values,
        ...(clear.length > 0 ? { clearOptionKeys: clear } : {}),
        scope: "user",
      });
    } catch (error) {
      deps.logger.warn(undefined, `settings update failed plugin=${pluginId} (${describe(error)})`);
      throw new ExtensionError("internal", `settings could not be saved: ${pluginId}`);
    }
    deps.logger.info(
      undefined,
      `settings update plugin=${pluginId} keys=${Object.keys(values).length} cleared=${clear.length}`,
    );
    return undefined;
  };

  return {
    get,
    update,
    onDidChange: (pluginId) =>
      ((listener: (settings: ExtensionSettings) => void): IDisposable => {
        let set = listeners.get(pluginId);
        if (!set) {
          set = new Set();
          listeners.set(pluginId, set);
        }
        set.add(listener);
        return {
          dispose() {
            const current = listeners.get(pluginId);
            current?.delete(listener);
            if (current?.size === 0) listeners.delete(pluginId);
          },
        };
      }) satisfies Event<ExtensionSettings>,
    notifyChanged(pluginId) {
      if (disposed) return;
      // Serialized: read the value first, then push, with the later one queued after the earlier, so subscribers always end up with the latest value.
      notifyChain = notifyChain.then(async () => {
        const subscribers = listeners.get(pluginId);
        if (disposed || !subscribers?.size) {
          deps.logger.info(undefined, `settings changed plugin=${pluginId} subscribers=0`);
          return;
        }
        const settings = await get(pluginId).catch(() => null);
        if (!settings || disposed) return;
        const current = [...(listeners.get(pluginId) ?? [])];
        deps.logger.info(
          undefined,
          `settings changed plugin=${pluginId} keys=${Object.keys(settings.values).length} subscribers=${current.length}`,
        );
        for (const listener of current) listener(settings);
      });
    },
    dispose() {
      disposed = true;
      listeners.clear();
    },
  };
}
