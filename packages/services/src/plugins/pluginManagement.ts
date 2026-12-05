// Platform capability surface consolidation: the thin service interface for "Plugin management" on the settings page.
//
// Background: pluginManagementStore / usePluginUninstall used to inject ISparkAgentService directly,
// so the UI layer scattered 13 consumption points of the old plugins/* protocol words. After consolidating into a separate thin service, the UI depends only on
// this interface; the host-side consumption points of the plugins/* vocabulary are gathered into pluginManagementService in one place (the plugin's
// source of truth is in the zcode-cli process, and the service implementation still goes through the agent protocol round trip -- the ownership of closing out the plugins vocabulary
// belongs to the protocol evolution of the plugin capability surface itself, outside the scope of the session v4 vocabulary).
// Note the distinction from the existing IPluginsService (the retired marketplace pluginStore channel):
// that interface is addressed by pluginName+marketplace and its method semantics are outdated; it is not reused, to avoid signature conflicts.
import type { Event } from "@spark/rpc";
import type {
  SparkPluginOperationProgressNotification,
  SparkPluginsConfigureResult,
  SparkPluginsCancelOperationResult,
  SparkPluginsDescribeResult,
  SparkPluginsInstallResult,
  SparkPluginsListResult,
  SparkPluginsMarketplaceMutationResult,
  SparkPluginsOverviewResult,
  SparkPluginsReferenceCatalogResult,
  SparkPluginsRestoreBuiltinResult,
  SparkPluginsSetEnabledResult,
  SparkPluginsWorkspaceTrustResult,
  SparkPluginsUninstallResult,
  SparkPluginsValidateResult,
} from "@spark/shared";
import { ServiceChannels } from "@spark/shared";
import { createServiceDescriptor } from "../descriptors.js";
import type {
  SparkAgentAddPluginMarketplaceParams,
  SparkAgentConfigurePluginParams,
  SparkAgentCancelPluginOperationParams,
  SparkAgentDescribePluginParams,
  SparkAgentInstallPluginParams,
  SparkAgentPluginReferenceCatalogParams,
  SparkAgentResolveSuggestedPluginReferenceParams,
  SparkAgentResetPluginConfigParams,
  SparkAgentPluginViewParams,
  SparkAgentRemovePluginMarketplaceParams,
  SparkAgentRestoreBuiltinPluginParams,
  SparkAgentSetPluginEnabledParams,
  SparkAgentSetWorkspacePluginTrustParams,
  SparkAgentUninstallPluginParams,
  SparkAgentUpdatePluginMarketplaceParams,
  SparkAgentUpdatePluginParams,
  SparkAgentValidatePluginParams,
} from "../spark-agent/sparkAgentPluginParams.js";

export interface IPluginManagementService {
  listPlugins(params: SparkAgentPluginViewParams): Promise<SparkPluginsListResult>;
  /**
   * Plugin conversation reference catalog:
   * With sessionId -> the session-owned frozen catalog; without -> the workspace's current catalog.
   * The implementation routes to the workspace-level agent client, not the separate plugin management process.
   */
  getPluginReferenceCatalog(
    params: SparkAgentPluginReferenceCatalogParams,
  ): Promise<SparkPluginsReferenceCatalogResult>;
  resolveSuggestedPluginReference(
    params: SparkAgentResolveSuggestedPluginReferenceParams,
  ): Promise<import("@spark/shared").SparkPluginsResolveSuggestedReferenceResult>;
  onDynamicPluginOperationProgress(
    operationId: string,
  ): Event<SparkPluginOperationProgressNotification>;
  getPluginsOverview(params: SparkAgentPluginViewParams): Promise<SparkPluginsOverviewResult>;
  addPluginMarketplace(
    params: SparkAgentAddPluginMarketplaceParams,
  ): Promise<SparkPluginsMarketplaceMutationResult>;
  removePluginMarketplace(
    params: SparkAgentRemovePluginMarketplaceParams,
  ): Promise<SparkPluginsMarketplaceMutationResult>;
  updatePluginMarketplace(
    params: SparkAgentUpdatePluginMarketplaceParams,
  ): Promise<SparkPluginsMarketplaceMutationResult>;
  installPlugin(params: SparkAgentInstallPluginParams): Promise<SparkPluginsInstallResult>;
  cancelPluginOperation(
    params: SparkAgentCancelPluginOperationParams,
  ): Promise<SparkPluginsCancelOperationResult>;
  uninstallPlugin(params: SparkAgentUninstallPluginParams): Promise<SparkPluginsUninstallResult>;
  updatePlugin(params: SparkAgentUpdatePluginParams): Promise<SparkPluginsInstallResult>;
  restoreBuiltinPlugin(
    params: SparkAgentRestoreBuiltinPluginParams,
  ): Promise<SparkPluginsRestoreBuiltinResult>;
  configurePlugin(params: SparkAgentConfigurePluginParams): Promise<SparkPluginsConfigureResult>;
  resetPluginConfig(
    params: SparkAgentResetPluginConfigParams,
  ): Promise<SparkPluginsConfigureResult>;
  validatePlugin(params: SparkAgentValidatePluginParams): Promise<SparkPluginsValidateResult>;
  describePlugin(params: SparkAgentDescribePluginParams): Promise<SparkPluginsDescribeResult>;
  setPluginEnabled(params: SparkAgentSetPluginEnabledParams): Promise<SparkPluginsSetEnabledResult>;
  /** Trust project directory plugins: writes only the target Host's user-domain record, taking effect for sessions created afterwards. */
  setWorkspacePluginTrust(
    params: SparkAgentSetWorkspacePluginTrustParams,
  ): Promise<SparkPluginsWorkspaceTrustResult>;
}

export const IPluginManagementService = createServiceDescriptor<IPluginManagementService>(
  ServiceChannels.PluginManagement,
);

/** The entry only attaches observation context; RPC methods are provided dynamically by a Proxy and cannot be copied by object spread. */
export function withPluginTelemetry(
  service: IPluginManagementService,
  telemetry: NonNullable<SparkAgentInstallPluginParams["telemetry"]>,
): IPluginManagementService {
  const mutations = new Set<PropertyKey>([
    "addPluginMarketplace",
    "removePluginMarketplace",
    "updatePluginMarketplace",
    "installPlugin",
    "uninstallPlugin",
    "updatePlugin",
    "restoreBuiltinPlugin",
    "configurePlugin",
    "resetPluginConfig",
    "setPluginEnabled",
  ]);
  return new Proxy(service, {
    get(target, property) {
      const method = Reflect.get(target, property, target);
      if (typeof method !== "function") return method;
      if (!mutations.has(property)) return method.bind(target);
      return (params: SparkAgentInstallPluginParams) =>
        method.call(target, { ...params, telemetry });
    },
  });
}
