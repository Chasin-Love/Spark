import {
  collectTelemetryRendererContext,
  resolveWorkspaceTelemetryDetail,
  SPARK_OFFICIAL_PLUGIN_MARKETPLACE_ID,
  type RendererTelemetryEventPayload,
} from "@spark/shared";
import type { ConversationTelemetryFact } from "@spark/shared/forge-protocol-v4";
// Thin service implementation for plugin management on the settings page -- the only host-side consumption point of the old plugins/* protocol words.
// The source of truth for plugin install/marketplace/enable-disable is in the forge-cli process (it reads and writes the ~/.spark plugin directory and hot-updates
// the runtime state); the host has no copy, so the implementation keeps the agent-protocol round trip; the value of consolidation is that the UI layer no longer touches
// ISparkAgentService directly, and the consumption surface of the vocabulary is gathered from scattered UI points into this one file.
import type { ISparkAgentService } from "../spark-agent/sparkAgent.js";
import type { IPluginManagementService } from "./pluginManagement.js";

/** Signal of a successful plugin management change (Window Host side). The action is the same as the telemetry action name. */
export interface PluginMutationSucceededEvent {
  /** install, uninstall, update, restore, configure, reset_config, enable, disable, source_*, etc. */
  action: string;
  pluginId?: string;
  scope?: "user" | "workspace";
}

export interface PluginManagementServiceDependencies {
  reportTelemetryEvent?: (event: RendererTelemetryEventPayload) => void | Promise<void>;
  /**
   * Window Host side signal that the plugin manifest "changed": called after a change such as install, uninstall, enable/disable or configure returns successfully.
   * The extension process re-reads the plugin manifest accordingly (docs/plugins/extension-host.md sections 3.4 and 13); configure and reset also notify that plugin's
   * settings.onDidChange (section 16.7). A dryRun does not trigger it.
   */
  onMutationSucceeded?: (event: PluginMutationSucceededEvent) => void;
  now?: () => number;
  sparkAgentService: Pick<
    ISparkAgentService,
    | "listPlugins"
    | "getPluginReferenceCatalog"
    | "resolveSuggestedPluginReference"
    | "onDynamicPluginOperationProgress"
    | "getPluginsOverview"
    | "addPluginMarketplace"
    | "removePluginMarketplace"
    | "updatePluginMarketplace"
    | "installPlugin"
    | "cancelPluginOperation"
    | "uninstallPlugin"
    | "updatePlugin"
    | "restoreBuiltinPlugin"
    | "configurePlugin"
    | "resetPluginConfig"
    | "validatePlugin"
    | "describePlugin"
    | "setPluginEnabled"
    | "setWorkspacePluginTrust"
  >;
}

export function createPluginManagementService(
  dependencies: PluginManagementServiceDependencies,
): IPluginManagementService {
  const agent = dependencies.sparkAgentService;
  const now = dependencies.now ?? Date.now;
  type Params =
    import("../spark-agent/sparkAgentPluginParams.js").SparkAgentPluginMutationTarget & {
      pluginId?: string;
      pluginName?: string;
      marketplace?: string;
      scope?: "user" | "workspace";
      dryRun?: boolean;
      removeCache?: boolean;
    };
  type Result = {
    diagnostics?: Array<{ severity?: string; code?: string }>;
    installedPlugins?: Array<{
      id: string;
      marketplace: string;
      version?: string;
      scope: string;
      listing?: { publisherType?: string };
    }>;
    removedPlugin?: { id: string; marketplace: string; version?: string };
    pluginId?: string;
    marketplaces?: unknown[];
    marketplace?: { id: string };
    plugin?: { id: string; marketplace: string; source: string; version?: string };
  };
  const report = (
    action: string,
    params: Params,
    startedAt: number,
    result?: Result,
    error?: unknown,
  ) => {
    if (params.dryRun || !dependencies.reportTelemetryEvent) return;
    const diagnostics = result?.diagnostics ?? [];
    const hasError = diagnostics.some((item) => item.severity === "error");
    // JSON-RPC keeps the original exception type in data.name; it must not be inferred from the ACK of a cancel request or the error text.
    const errorData =
      error instanceof Error && "data" in error && error.data && typeof error.data === "object"
        ? (error.data as { name?: unknown; code?: unknown })
        : undefined;
    const cancelled =
      errorData?.name === "AbortError" ||
      errorData?.code === "plugin_operation_cancelled" ||
      (error instanceof Error &&
        (error.name === "AbortError" ||
          ("code" in error && error.code === "plugin_operation_cancelled"))) ||
      diagnostics.some((item) => item.code === "plugin_operation_cancelled");
    const pluginId =
      params.pluginId ??
      (params.pluginName && params.marketplace
        ? `${params.pluginName}@${params.marketplace}`
        : result?.pluginId);
    const installed = result?.installedPlugins?.find((item) => item.id === pluginId);
    const status = cancelled
      ? "cancelled"
      : error
        ? "failure"
        : hasError
          ? action === "update" && !params.pluginId && result?.installedPlugins?.length
            ? "partial"
            : "failure"
          : action === "uninstall" && !result?.removedPlugin
            ? "noop"
            : action === "install" && !installed
              ? "failure"
              : action === "update" && !result?.installedPlugins?.length
                ? "noop"
                : "success";
    const detail: Record<string, string> = {
      schema_version: "1",
      action,
      result: status,
      duration_ms: String(Math.max(0, now() - startedAt)),
      entry: params.telemetry?.entry ?? "unknown",
      trigger: params.telemetry?.trigger ?? "user",
      client_kind: params.telemetry?.client_kind ?? "unknown",
      scope: params.scope ?? installed?.scope ?? "unknown",
      ...resolveWorkspaceTelemetryDetail(params),
      ...(pluginId || result?.removedPlugin
        ? { plugin_id: pluginId ?? result!.removedPlugin!.id }
        : {}),
      ...(params.marketplace || installed || result?.removedPlugin || result?.marketplace
        ? {
            marketplace:
              params.marketplace ??
              installed?.marketplace ??
              result?.removedPlugin?.marketplace ??
              result!.marketplace!.id,
          }
        : {}),
      ...(installed?.version ? { version_after: installed.version } : {}),
      ...(result?.removedPlugin?.version ? { version_before: result.removedPlugin.version } : {}),
      ...(installed?.listing?.publisherType
        ? { publisher_type: installed.listing.publisherType }
        : {}),
      ...(action === "uninstall" ? { remove_cache: String(params.removeCache ?? true) } : {}),
      ...(status === "failure" || status === "partial" || status === "cancelled"
        ? { error_category: cancelled ? "cancelled" : hasError ? "diagnostic" : "transport" }
        : {}),
    };
    // Reporting only observes the final result, does not wait for the network, and a failure must neither change the original business return nor trigger a business retry.
    try {
      void Promise.resolve(
        dependencies.reportTelemetryEvent({
          elementName: "plugin_lifecycle",
          eventRegion: "app",
          eventType: "result",
          context: collectTelemetryRendererContext(),
          eventExtraDetail: detail,
        }),
      ).catch(() => {});
    } catch {
      /* Observer-side faults are isolated from the business. */
    }
  };
  const observe = async <T extends Result>(
    action: string,
    params: Params,
    invoke: (clean: Params) => Promise<T>,
  ): Promise<T> => {
    const startedAt = now();
    const { telemetry: _telemetry, ...clean } = params;
    try {
      const result = await invoke(clean);
      report(action, params, startedAt, result);
      if (!params.dryRun) {
        // A fault of the notifier must not change a business return that already succeeded.
        try {
          dependencies.onMutationSucceeded?.({
            action,
            ...(params.pluginId ? { pluginId: params.pluginId } : {}),
            ...(params.scope ? { scope: params.scope } : {}),
          });
        } catch {
          /* The observer records errors itself. */
        }
      }
      return result;
    } catch (error) {
      report(action, params, startedAt, undefined, error);
      throw error;
    }
  };
  return {
    listPlugins: (params) => agent.listPlugins(params),
    getPluginReferenceCatalog: (params) => agent.getPluginReferenceCatalog(params),
    resolveSuggestedPluginReference: (params) => agent.resolveSuggestedPluginReference(params),
    onDynamicPluginOperationProgress: (operationId) =>
      agent.onDynamicPluginOperationProgress(operationId),
    getPluginsOverview: (params) => agent.getPluginsOverview(params),
    addPluginMarketplace: (params) =>
      observe("source_add", params, (clean) => agent.addPluginMarketplace(clean as typeof params)),
    removePluginMarketplace: (params) =>
      observe("source_remove", params, (clean) =>
        agent.removePluginMarketplace(clean as typeof params),
      ),
    updatePluginMarketplace: (params) =>
      observe("source_refresh", params, (clean) =>
        agent.updatePluginMarketplace(clean as typeof params),
      ),
    installPlugin: (params) =>
      observe("install", params, (clean) => agent.installPlugin(clean as typeof params)),
    cancelPluginOperation: (params) => agent.cancelPluginOperation(params),
    uninstallPlugin: (params) =>
      observe("uninstall", params, (clean) => agent.uninstallPlugin(clean as typeof params)),
    updatePlugin: (params) =>
      observe("update", params, (clean) => agent.updatePlugin(clean as typeof params)),
    restoreBuiltinPlugin: (params) =>
      observe("restore", params, (clean) => agent.restoreBuiltinPlugin(clean as typeof params)),
    configurePlugin: (params) =>
      observe("configure", params, (clean) => agent.configurePlugin(clean as typeof params)),
    resetPluginConfig: (params) =>
      observe("reset_config", params, (clean) => agent.resetPluginConfig(clean as typeof params)),
    validatePlugin: (params) => agent.validatePlugin(params),
    describePlugin: (params) => agent.describePlugin(params),
    setPluginEnabled: (params) =>
      observe(params.enabled ? "enable" : "disable", params, (clean) =>
        agent.setPluginEnabled(clean as typeof params),
      ),
    setWorkspacePluginTrust: (params) => agent.setWorkspacePluginTrust(params),
  };
}

type PluginDiscoveryFact = Extract<ConversationTelemetryFact, { kind: "plugin.discovery" }>;

const DISCOVERY_ACTION = {
  searched: "agent_search",
  card_shown: "recommend_view",
  card_resolved: "recommend_decision",
} as const;

/** CLI facts of the Agent recommendation chain -> plugin business instrumentation; a single call point in the Host, see docs/monitoring/plugin-lifecycle-telemetry.md. */
export function toAgentPluginDiscoveryTelemetry(
  fact: PluginDiscoveryFact,
  workspace: { workspaceIdentity?: string | null; remoteSessionId?: string | null },
): RendererTelemetryEventPayload {
  const detail: Record<string, string> = {
    schema_version: "1",
    entry: "agent_recommendation",
    ...resolveWorkspaceTelemetryDetail(workspace),
    ...(fact.pluginId
      ? { plugin_id: fact.pluginId, marketplace: SPARK_OFFICIAL_PLUGIN_MARKETPLACE_ID }
      : {}),
    ...(fact.result ? { result: fact.result } : {}),
    ...(fact.decision ? { decision: fact.decision } : {}),
    ...(fact.resultCount !== undefined ? { result_count: String(fact.resultCount) } : {}),
  };
  if (fact.phase === "install_settled") {
    return {
      elementName: "plugin_lifecycle",
      eventRegion: "app",
      eventType: "result",
      context: collectTelemetryRendererContext(),
      eventExtraDetail: {
        ...detail,
        action: fact.action ?? "install",
        trigger: "user",
        scope: "workspace",
        ...(fact.durationMs !== undefined ? { duration_ms: String(fact.durationMs) } : {}),
      },
    };
  }
  return {
    elementName: "plugin_discovery",
    eventRegion: "app",
    eventType: fact.phase === "card_resolved" ? "ck" : "view",
    context: collectTelemetryRendererContext(),
    eventExtraDetail: { ...detail, action: DISCOVERY_ACTION[fact.phase] },
  };
}
