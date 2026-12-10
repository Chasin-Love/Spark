import { useEffect, useMemo } from "react";
import { create } from "zustand";
import type {
  SparkAvailablePluginSummary,
  SparkInstalledPluginSummary,
  SparkPluginDiagnostic,
  SparkPluginInfo,
  SparkPluginMarketplaceSummary,
  SparkPluginScope,
  SparkPluginsDescribeResult,
} from "@spark/shared";
import {
  CLAUDE_OFFICIAL_PLUGIN_MARKETPLACE_ID,
  SPARK_OFFICIAL_PLUGIN_MARKETPLACE_ID,
  isSparkCatalogOff,
} from "@spark/shared";
import type { IPluginManagementService } from "@spark/services";
import { logger } from "@/logger.js";
import {
  beginPluginOperation,
  loadInto,
  runWorkspaceOperation,
  subscribePluginManagementChanges,
  isPluginManagementChangeRelevant,
  notifyPluginManagementChange,
} from "@/store/pluginManagementStoreLoading.js";
import { setPluginEnabledOptimistically } from "@/store/pluginManagementStoreEnabled.js";

// Component list cache pulled on demand for market details: recorded by pluginId as loading/data/error, to avoid duplicate requests and switch flicker.
export interface PluginDescribeEntry {
  status: "loading" | "loaded" | "error";
  data?: SparkPluginsDescribeResult;
  error?: string;
}

// The data source of the settings page "Plugin management": provided by zcode-cli via the thin IPluginManagementService service (list + enable/disable).
// The UI no longer touches ISparkAgentService directly, and consumption of the legacy plugins/* protocol terms is consolidated in one place in the service implementation.
// Unrelated to the retired marketplace pluginStore, so a separate slim store is created.
export interface PluginManagementState {
  workspacePath: string | null;
  workspaceIdentity: string | null;
  /** Source cache authority: projections of different Sources under the same home path must not reuse each other. */
  authorityKey: string | null;
  configScope: SparkPluginScope | null;
  plugins: SparkPluginInfo[];
  marketplaces: SparkPluginMarketplaceSummary[];
  /** Whether the latest overview succeeded; false means source existence is unknown, and orphan state cannot be derived. */
  marketplaceAvailabilityKnown: boolean;
  availablePlugins: SparkAvailablePluginSummary[];
  installedPlugins: SparkInstalledPluginSummary[];
  restorableBuiltins: SparkAvailablePluginSummary[];
  diagnostics: SparkPluginDiagnostic[];
  loading: boolean;
  error: string | null;
  /**
   * The owning plugin of the most recent failed operation: an operation with a pluginId (such as setEnabled) writes that
   * id on failure; an operation with no plugin target (marketplace add/update/validate, list loading, refresh) writes null.
   * Consumers (the CUA input box button etc.) should treat only an error whose "target is itself" as their own error, to avoid the shared
   * error field mapping an unrelated failure to their own error state.
   */
  lastFailedPluginId: string | null;
  togglingPluginId: string | null;
  activeOperations: ReadonlyArray<{ id: string }>;
  operationVersion: number;
  describeCache: Record<string, PluginDescribeEntry>;
  initialize: (params: {
    workspacePath: string;
    workspaceIdentity?: string;
    authorityKey?: string;
    configScope?: SparkPluginScope;
    pluginService: IPluginManagementService;
  }) => Promise<void>;
  refresh: (
    pluginService?: IPluginManagementService,
    options?: { background?: boolean },
  ) => Promise<void>;
  addMarketplace: (source: string, pluginService: IPluginManagementService) => Promise<boolean>;
  updateMarketplace: (
    marketplace: string | null,
    pluginService: IPluginManagementService,
  ) => Promise<boolean>;
  removeMarketplace: (
    marketplace: string,
    pluginService: IPluginManagementService,
  ) => Promise<void>;
  installPlugin: (
    pluginName: string,
    marketplace: string,
    pluginService: IPluginManagementService,
    scope?: SparkPluginScope,
  ) => Promise<boolean>;
  uninstallPlugin: (
    pluginId: string,
    pluginService: IPluginManagementService,
    removeCache?: boolean,
  ) => Promise<void>;
  updatePlugin: (pluginId: string, pluginService: IPluginManagementService) => Promise<boolean>;
  restoreBuiltin: (pluginId: string, pluginService: IPluginManagementService) => Promise<boolean>;
  configurePlugin: (
    pluginId: string,
    options: Record<string, string | number | boolean>,
    pluginService: IPluginManagementService,
    scope?: SparkPluginScope,
    clearOptionKeys?: string[],
  ) => Promise<boolean>;
  resetPluginConfig: (
    pluginId: string,
    pluginService: IPluginManagementService,
    scope?: SparkPluginScope,
  ) => Promise<boolean>;
  validateSource: (source: string, pluginService: IPluginManagementService) => Promise<void>;
  setEnabled: (
    pluginId: string,
    enabled: boolean,
    pluginService: IPluginManagementService,
    scope?: SparkPluginScope,
  ) => Promise<boolean>;
  /**
   * Trust the directory plugins declared by the project `plugins.dirs` (docs/plugins/workspace-plugin-dir-trust.md).
   * After writing the target Host's user-scope record, re-pull the list; when the declaration changed after review, return declaration_changed.
   */
  trustWorkspacePlugin: (
    pluginId: string,
    pluginService: IPluginManagementService,
  ) => Promise<"accepted" | "declaration_changed" | "failed">;
  // Pull the plugin component list (name + description) on demand; force skips the cache and retries.
  describePlugin: (
    pluginId: string,
    pluginName: string,
    marketplace: string,
    pluginService: IPluginManagementService,
    force?: boolean,
  ) => Promise<void>;
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function throwForErrorDiagnostic(diagnostics: SparkPluginDiagnostic[]): void {
  const blockingDiagnostic = diagnostics.find((diagnostic) => diagnostic.severity === "error");
  if (blockingDiagnostic) {
    throw new Error(blockingDiagnostic.message);
  }
}

export const createPluginManagementStore = (initialService?: IPluginManagementService) => {
  let lastService = initialService;
  return create<PluginManagementState>((set, get) => ({
    workspacePath: null,
    workspaceIdentity: null,
    authorityKey: null,
    configScope: null,
    plugins: [],
    marketplaces: [],
    marketplaceAvailabilityKnown: false,
    availablePlugins: [],
    installedPlugins: [],
    restorableBuiltins: [],
    diagnostics: [],
    loading: false,
    error: null,
    lastFailedPluginId: null,
    togglingPluginId: null,
    activeOperations: [],
    operationVersion: 0,
    describeCache: {},

    async initialize({
      workspacePath,
      workspaceIdentity,
      authorityKey,
      configScope,
      pluginService,
    }) {
      lastService = pluginService;
      const normalizedIdentity = workspaceIdentity?.trim() || null;
      const normalizedAuthorityKey = authorityKey?.trim() || null;
      const normalizedConfigScope = configScope ?? null;
      const current = get();
      const contextChanged =
        current.workspacePath !== workspacePath ||
        current.workspaceIdentity !== normalizedIdentity ||
        current.authorityKey !== normalizedAuthorityKey ||
        current.configScope !== normalizedConfigScope;
      const hasCache =
        current.plugins.length > 0 &&
        current.workspacePath === workspacePath &&
        current.workspaceIdentity === normalizedIdentity &&
        current.authorityKey === normalizedAuthorityKey &&
        current.configScope === normalizedConfigScope;
      set({
        workspacePath,
        workspaceIdentity: normalizedIdentity,
        authorityKey: normalizedAuthorityKey,
        configScope: normalizedConfigScope,
        // When there is a cache, refresh in the background and keep the list, to avoid flicker when switching workspace; show blocking loading only when there is no cache.
        loading: !hasCache,
        marketplaceAvailabilityKnown: hasCache ? current.marketplaceAvailabilityKnown : false,
        error: null,
        lastFailedPluginId: null,
        // The overview refresh after a config save may not have finished, and the user has switched to another config layer view;
        // the old layer's activeOperations must not keep greying out the new layer's input controls. When the old operation ends, a separate entry prevents
        // it from wrongly cleaning up a same-named operation the new layer started later.
        // First clear the old target's projection, to avoid still being able to operate old project cards or reuse the describe cache while the new project loads.
        ...(contextChanged
          ? {
              activeOperations: [],
              operationVersion: current.operationVersion + 1,
              togglingPluginId: null,
              plugins: [],
              marketplaces: [],
              availablePlugins: [],
              installedPlugins: [],
              restorableBuiltins: [],
              diagnostics: [],
              describeCache: {},
            }
          : {}),
      });
      await loadInto(set, get, {
        workspacePath,
        workspaceIdentity: normalizedIdentity,
        authorityKey: normalizedAuthorityKey,
        configScope: normalizedConfigScope,
        pluginService,
      });
    },

    async refresh(pluginService = lastService, options = {}) {
      const { workspacePath, workspaceIdentity, authorityKey, configScope } = get();
      if (!workspacePath || !pluginService) return;
      lastService = pluginService;
      if (!options.background) set({ error: null, lastFailedPluginId: null });
      await loadInto(set, get, {
        workspacePath,
        workspaceIdentity,
        authorityKey,
        configScope,
        pluginService,
        fresh: !options.background,
        background: options.background,
      });
      if (!options.background)
        notifyPluginManagementChange({
          owner: get,
          workspacePath,
          workspaceIdentity,
          authorityKey,
          scope: "user",
        });
    },

    async addMarketplace(source, pluginService) {
      return runWorkspaceOperation(
        set,
        get,
        pluginService,
        `marketplace:add:${source}`,
        async (workspace) => {
          await pluginService.addPluginMarketplace({
            ...workspace,
            source,
          });
        },
      );
    },

    async updateMarketplace(marketplace, pluginService) {
      let refreshError: string | null = null;
      // Spark's own catalog is off: never try to fetch it (it cannot work and would show
      // "fetch failed"). Refresh-all becomes refresh of every other source.
      if (isSparkCatalogOff(get().marketplaces)) {
        if (marketplace === SPARK_OFFICIAL_PLUGIN_MARKETPLACE_ID) return true;
        if (!marketplace) {
          const others = get().marketplaces.filter(
            (item) => item.id !== SPARK_OFFICIAL_PLUGIN_MARKETPLACE_ID,
          );
          let allOk = true;
          for (const item of others) {
            if (!(await get().updateMarketplace(item.id, pluginService))) allOk = false;
          }
          return allOk;
        }
      }
      const succeeded = await runWorkspaceOperation(
        set,
        get,
        pluginService,
        `marketplace:update:${marketplace ?? "__all__"}`,
        async (workspace) => {
          const result = await pluginService.updatePluginMarketplace({
            ...workspace,
            ...(marketplace ? { marketplace } : {}),
          });
          // Refresh allows partial success, so the overview is still reloaded to keep the successful sources; but only warn
          // and return true, and both desktop and phone Web would misreport the old snapshot as a successful refresh. First remember the error, and after reload write it into
          // the shared store's visible error state, while returning false, so all entries get consistent partial-failure semantics.
          const blockingDiagnostic = result.diagnostics?.find(
            (diagnostic) =>
              diagnostic.severity === "error" &&
              diagnostic.pluginId !== CLAUDE_OFFICIAL_PLUGIN_MARKETPLACE_ID &&
              // Spark's own catalog is off (vendor switch): its refresh failing is expected.
              !(
                diagnostic.pluginId === SPARK_OFFICIAL_PLUGIN_MARKETPLACE_ID &&
                isSparkCatalogOff(get().marketplaces)
              ),
          );
          if (blockingDiagnostic) {
            refreshError = blockingDiagnostic.message;
            logger.warn("[plugins] marketplace refresh partially failed", {
              diagnostics: result.diagnostics,
            });
          }
        },
      );
      if (succeeded && refreshError) {
        // A list refresh failure has no plugin target, so ownership is cleared (pointing to no plugin).
        set({ error: refreshError, lastFailedPluginId: null });
        return false;
      }
      return succeeded;
    },

    async removeMarketplace(marketplace, pluginService) {
      await runWorkspaceOperation(
        set,
        get,
        pluginService,
        `marketplace:remove:${marketplace}`,
        async (workspace) => {
          await pluginService.removePluginMarketplace({
            ...workspace,
            marketplace,
          });
        },
      );
    },

    async installPlugin(pluginName, marketplace, pluginService, scope = "user") {
      return runWorkspaceOperation(
        set,
        get,
        pluginService,
        `plugin:install:${pluginName}@${marketplace}`,
        async (workspace) => {
          const result = await pluginService.installPlugin({
            ...workspace,
            pluginName,
            marketplace,
            scope,
          });
          // To preserve structured diagnostics, the CLI returns a successful RPC envelope on install failure,
          // and put the actual error into diagnostics. The old UI ignored the return value and kept refreshing, looking like the button did not respond,
          // with no error and no retry entry; here the error diagnostic converges into the existing operation error state.
          throwForErrorDiagnostic(result.diagnostics);
        },
      );
    },

    async uninstallPlugin(pluginId, pluginService, removeCache = true) {
      await runWorkspaceOperation(
        set,
        get,
        pluginService,
        `plugin:uninstall:${pluginId}`,
        async (workspace) => {
          await pluginService.uninstallPlugin({
            ...workspace,
            pluginId,
            removeCache,
          });
        },
      );
    },

    async updatePlugin(pluginId, pluginService) {
      return runWorkspaceOperation(
        set,
        get,
        pluginService,
        `plugin:update:${pluginId}`,
        async (workspace) => {
          const result = await pluginService.updatePlugin({ ...workspace, pluginId });
          // update and install share the same diagnostic-style failure contract. Once thrown into runWorkspaceOperation it does not
          // overwrite the current overview, so the old version and the update badge stay until the user retries successfully.
          throwForErrorDiagnostic(result.diagnostics);
        },
      );
    },

    async restoreBuiltin(pluginId, pluginService) {
      return runWorkspaceOperation(
        set,
        get,
        pluginService,
        `plugin:restore:${pluginId}`,
        async (workspace) => {
          const result = await pluginService.restoreBuiltinPlugin({ ...workspace, pluginId });
          throwForErrorDiagnostic(result.diagnostics);
        },
      );
    },

    async configurePlugin(pluginId, options, pluginService, scope = "user", clearOptionKeys = []) {
      return await runWorkspaceOperation(
        set,
        get,
        pluginService,
        `plugin:configure:${pluginId}`,
        async (workspace) => {
          await pluginService.configurePlugin({
            ...workspace,
            pluginId,
            options,
            scope,
            ...(clearOptionKeys.length > 0 ? { clearOptionKeys } : {}),
          });
        },
        scope,
      );
    },

    async resetPluginConfig(pluginId, pluginService, scope = "workspace") {
      return await runWorkspaceOperation(
        set,
        get,
        pluginService,
        `plugin:reset-config:${pluginId}`,
        async (workspace) => {
          await pluginService.resetPluginConfig({
            ...workspace,
            pluginId,
            scope,
          });
        },
        scope,
      );
    },

    async validateSource(source, pluginService) {
      const { workspacePath, workspaceIdentity } = get();
      if (!workspacePath) return;
      const finish = beginPluginOperation(set, get, `marketplace:validate:${source}`);
      const version = get().operationVersion;
      try {
        const result = await pluginService.validatePlugin({
          workspacePath,
          ...(workspaceIdentity ? { workspaceIdentity } : {}),
          source,
        });
        if (get().operationVersion === version) set({ diagnostics: result.diagnostics });
      } catch (error) {
        logger.error("[plugins] validate source failed", { source, error: toMessage(error) });
        if (get().operationVersion === version) {
          set({ error: toMessage(error), lastFailedPluginId: null });
        }
      } finally {
        finish();
      }
    },

    async setEnabled(pluginId, enabled, pluginService, scope = "user") {
      return setPluginEnabledOptimistically(set, get, pluginId, enabled, pluginService, scope);
    },

    async trustWorkspacePlugin(pluginId, pluginService) {
      const { workspacePath, workspaceIdentity, authorityKey, configScope } = get();
      const trust = get().plugins.find((plugin) => plugin.id === pluginId)?.workspaceTrust;
      if (!workspacePath || !trust) return "failed";
      set({ togglingPluginId: pluginId, error: null, lastFailedPluginId: null });
      try {
        const result = await pluginService.setWorkspacePluginTrust({
          workspacePath,
          ...(workspaceIdentity ? { workspaceIdentity } : {}),
          pluginRoot: trust.pluginRoot,
          declarationDigest: trust.declarationDigest,
          trusted: true,
        });
        logger.info("[plugins] workspace plugin trust", {
          pluginId,
          accepted: result.accepted,
          reasonCode: result.reasonCode,
        });
        // Refetch regardless of success or failure: when the declaration changed, show the new summary pending trust; on success, show the trusted state.
        await loadInto(set, get, {
          workspacePath,
          workspaceIdentity,
          authorityKey,
          configScope,
          pluginService,
          fresh: true,
        });
        if (!result.accepted) {
          return result.reasonCode === "workspace_plugin_declaration_changed"
            ? "declaration_changed"
            : "failed";
        }
        notifyPluginManagementChange({
          owner: get,
          workspacePath,
          workspaceIdentity,
          authorityKey,
          scope: "workspace",
        });
        return "accepted";
      } catch (error) {
        logger.error("[plugins] workspace plugin trust failed", {
          pluginId,
          error: error instanceof Error ? error.message : String(error),
        });
        set({ lastFailedPluginId: pluginId });
        return "failed";
      } finally {
        if (get().togglingPluginId === pluginId) set({ togglingPluginId: null });
      }
    },

    async describePlugin(pluginId, pluginName, marketplace, pluginService, force = false) {
      const { workspacePath, workspaceIdentity, describeCache } = get();
      if (!workspacePath) return;
      const cached = describeCache[pluginId];
      // When already loaded or loading, hit the cache and do not request again; with force, force a retry.
      if (!force && cached && cached.status !== "error") return;
      const request: PluginDescribeEntry = { status: "loading" };
      set({ describeCache: { ...get().describeCache, [pluginId]: request } });
      try {
        const data = await pluginService.describePlugin({
          workspacePath,
          ...(workspaceIdentity ? { workspaceIdentity } : {}),
          marketplace,
          pluginName,
        });
        // A describe response from an old project or one superseded by a retry must not backfill the current detail cache.
        if (get().describeCache[pluginId] !== request) return;
        const blockingDiagnostic = data.diagnostics?.find(
          (diagnostic) => diagnostic.severity === "error",
        );
        if (data.components.length === 0 && blockingDiagnostic) {
          // The CLI's describe uses a diagnostics reply rather than an RPC reject for unparseable sources.
          // The old UI cached that reply as loaded, the detail showed only blank and never had a retry entry; here an error diagnostic with no components
          // is mapped to a recoverable error state, while a normal partial-success reply is kept.
          set({
            describeCache: {
              ...get().describeCache,
              [pluginId]: { status: "error", error: blockingDiagnostic.message },
            },
          });
          return;
        }
        set({
          describeCache: {
            ...get().describeCache,
            [pluginId]: { status: "loaded", data },
          },
        });
      } catch (error) {
        if (get().describeCache[pluginId] !== request) return;
        logger.error("[plugins] describe failed", {
          pluginId,
          marketplace,
          error: toMessage(error),
        });
        set({
          describeCache: {
            ...get().describeCache,
            [pluginId]: { status: "error", error: toMessage(error) },
          },
        });
      }
    },
  }));
};

export const usePluginManagementStore = createPluginManagementStore();

// Global settings consumers and the market projection use the same invalidation channel, to avoid updating only one kind of view.
function subscribeStore(store: ReturnType<typeof createPluginManagementStore>) {
  return subscribePluginManagementChanges((change) => {
    if (
      change.owner !== store.getState &&
      isPluginManagementChangeRelevant(store.getState(), change)
    ) {
      return store.getState().refresh(undefined, { background: true });
    }
  });
}
subscribeStore(usePluginManagementStore);

/** Each market/management view holds an independent query projection, and writes are still handled by the same CLI plugin service. */
export function useScopedPluginManagementStore(pluginService: IPluginManagementService) {
  // After a service switch, the old host's directory and in-flight write state must not be reused.
  const store = useMemo(() => createPluginManagementStore(pluginService), [pluginService]);
  useEffect(() => subscribeStore(store), [store]);
  return store;
}
