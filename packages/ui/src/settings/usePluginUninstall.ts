import { useCallback, useMemo, useState } from "react";
import type { SparkInstalledPluginSummary, SparkPluginInfo } from "@spark/shared";
import type { IPluginManagementService } from "@spark/services";
import { usePluginManagementStore } from "@/store/pluginManagementStore.js";

interface UsePluginUninstallInput {
  store?: typeof usePluginManagementStore;
  pluginService: IPluginManagementService;
  installedPlugins: SparkInstalledPluginSummary[];
  plugins: SparkPluginInfo[];
  activeOperations: ReadonlyArray<{ id: string }>;
  // Uninstalling invalidates the skills/commands provided by the plugin, and the caller passes in the unified "refresh after capability change" wrap-up logic.
  onAfterUninstall: () => Promise<void>;
}

export interface PluginUninstallController {
  pendingPlugin: SparkPluginInfo | SparkInstalledPluginSummary | null;
  uninstalling: boolean;
  requestUninstall: (pluginId: string) => void;
  cancelUninstall: () => void;
  confirmUninstall: () => Promise<void>;
}

/**
 * Centrally manage the confirmation flow of plugin uninstall: every UI entry (installed detail, market panel) initiates uninstall through it,
 * sharing the same pending state, confirmation dialog target resolution and uninstall wrap-up logic.
 */
export function usePluginUninstall({
  store = usePluginManagementStore,
  pluginService,
  installedPlugins,
  plugins,
  activeOperations,
  onAfterUninstall,
}: UsePluginUninstallInput): PluginUninstallController {
  const uninstallPlugin = store((state) => state.uninstallPlugin);
  const [pendingId, setPendingId] = useState<string | null>(null);

  const pendingPlugin = useMemo(() => {
    if (!pendingId) return null;
    return (
      installedPlugins.find((item) => item.id === pendingId) ??
      plugins.find((item) => item.id === pendingId) ??
      null
    );
  }, [installedPlugins, pendingId, plugins]);

  const uninstalling =
    pendingId !== null &&
    activeOperations.some((operation) => operation.id === `plugin:uninstall:${pendingId}`);

  const requestUninstall = useCallback((pluginId: string) => {
    setPendingId(pluginId);
  }, []);

  const cancelUninstall = useCallback(() => {
    setPendingId(null);
  }, []);

  const confirmUninstall = useCallback(async () => {
    if (!pendingId) return;
    await uninstallPlugin(pendingId, pluginService);
    if (store.getState().error) return;
    await onAfterUninstall();
    setPendingId(null);
  }, [pluginService, onAfterUninstall, pendingId, store, uninstallPlugin]);

  return { pendingPlugin, uninstalling, requestUninstall, cancelUninstall, confirmUninstall };
}
