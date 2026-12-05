// The protocol handler of the Plugin conversation reference catalog.
// Separate file from plugins.ts (the install/marketplace/enable-disable management face): this query is the session/draft Picker read-only projection,
// and plugins.ts is already near the max-lines gate.
import {
  SPARK_OFFICIAL_PLUGIN_MARKETPLACE_ID,
  zcodeProtocolNotifications,
  sparkPluginsReferenceCatalogParamsSchema,
  sparkPluginsResolveSuggestedReferenceParamsSchema,
  type SparkPluginReferenceCatalogEntry,
  type SparkPluginDiagnostic as SharedPluginDiagnostic,
  type SparkPluginsReferenceCatalogResult,
  type SparkPluginsResolveSuggestedReferenceResult,
} from "@spark/shared";
import type { PluginReferenceCatalogEntry } from "@spark/contracts";
import { buildPluginReferenceCatalog } from "@spark/core";
import {
  enrichCachedClaudeMarketplaceIconsForOverview,
  getSparkPluginsOverview,
  resolveSparkPlugins,
  type ResolveSparkPluginsOptions,
  updateSparkPluginMarketplace,
} from "../plugins.js";
import {
  parseParams,
  requireSession,
  type ZCodeProtocolAgentServerContext,
} from "./server-types.js";

// Picker authority: with sessionId -> the identity catalog frozen at that Sessions creation (session-owned);
// without -> the workspace current catalog (a new draft). A missing session fails closed as a protocol error,
// never silently falling back to workspace authority - otherwise draft and session authorities would be confused.
export async function getPluginReferenceCatalog(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
  includeCategory = false,
): Promise<SparkPluginsReferenceCatalogResult> {
  const params = parseParams(sparkPluginsReferenceCatalogParamsSchema, rawParams);
  if (params.sessionId) {
    const record = requireSession(context, params.sessionId);
    const displayByPluginId = await resolveReferenceListingDisplayByPluginId({
      ...params.workspace,
      workingDirectory: params.workspace.workspacePath,
      pluginPreparation: context.deps?.pluginPreparation,
      pluginDiscovery: context.deps?.pluginDiscovery,
    });
    return {
      authority: "session",
      plugins: record.app
        .getPluginReferenceCatalog()
        .plugins.map((entry) => toReferenceCatalogEntry(entry, displayByPluginId, includeCategory)),
    };
  }
  const outcome = await resolveSparkPlugins({
    pluginPreparation: context.deps?.pluginPreparation,
    pluginDiscovery: context.deps?.pluginDiscovery,
    workspaceIdentity: params.workspace.workspaceIdentity,
    remoteSessionId: params.workspace.remoteSessionId,
    workingDirectory: params.workspace.workspacePath,
  });
  const displayByPluginId = await resolveReferenceListingDisplayByPluginId({
    ...params.workspace,
    workingDirectory: params.workspace.workspacePath,
    pluginPreparation: context.deps?.pluginPreparation,
    pluginDiscovery: context.deps?.pluginDiscovery,
  });
  return {
    authority: "workspace",
    plugins: buildPluginReferenceCatalog(outcome.plugins).plugins.map((entry) =>
      toReferenceCatalogEntry(entry, displayByPluginId, includeCategory),
    ),
  };
}

const SUGGESTED_PLUGIN_MARKETPLACE = SPARK_OFFICIAL_PLUGIN_MARKETPLACE_ID;
const SUGGESTED_PLUGIN_MARKETPLACE_REFRESH_TIMEOUT_MS = 10_000;

/** Trusted pre-install resolution of a recommended Prompt; a missing must first refresh the official catalog, and on failure installing from the old snapshot is forbidden. */
export async function resolveSuggestedPluginReference(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
  signal?: AbortSignal,
): Promise<SparkPluginsResolveSuggestedReferenceResult> {
  const params = parseParams(sparkPluginsResolveSuggestedReferenceParamsSchema, rawParams);
  const stableId = params.stableId.trim();
  const at = stableId.lastIndexOf("@");
  const pluginName = at > 0 ? stableId.slice(0, at) : "";
  const marketplace = at > 0 ? stableId.slice(at + 1) : "";
  const diagnostic = (code: string, message: string): SharedPluginDiagnostic => ({
    code,
    message,
    severity: "error",
    pluginId: stableId,
  });
  const unavailable = (code: string, message: string) => ({
    stableId,
    status: "unavailable" as const,
    diagnostics: [diagnostic(code, message)],
  });

  if (
    !pluginName ||
    marketplace !== SUGGESTED_PLUGIN_MARKETPLACE ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]*@[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(stableId)
  ) {
    return unavailable(
      "plugin_suggested_reference_untrusted_source",
      "Recommended plugin is not from the trusted official spark-plugins-official source",
    );
  }

  const workingDirectory = params.workspace.workspacePath;
  const readState = async () => {
    const outcome = await resolveSparkPlugins({
      logger: context.logger,
      workingDirectory,
      pluginPreparation: context.deps?.pluginPreparation,
      pluginDiscovery: context.deps?.pluginDiscovery,
      workspaceIdentity: params.workspace.workspaceIdentity,
      remoteSessionId: params.workspace.remoteSessionId,
    });
    const entry = buildPluginReferenceCatalog(outcome.plugins).plugins.find(
      (candidate) => candidate.pluginId === stableId,
    );
    return { outcome, entry };
  };
  let displayByPluginId: Map<string, PluginReferenceListingDisplay> | undefined;
  const resolveIcon = async () => {
    // The icon comes only from the official listing already cached on the target Host, returned once with the trusted resolution; the UI no longer reads
    // the workspace referenceCatalog for it. overview does not wait for the network and degrades iconless when absent.
    displayByPluginId ??= await resolveReferenceListingDisplayByPluginId({
      ...params.workspace,
      workingDirectory,
      pluginPreparation: context.deps?.pluginPreparation,
      pluginDiscovery: context.deps?.pluginDiscovery,
    });
    return displayByPluginId.get(stableId)?.icon;
  };
  const toResult = async (entry: PluginReferenceCatalogEntry) => {
    const icon = await resolveIcon();
    return {
      stableId,
      status: (entry.conflictingPluginIds.length > 0
        ? "conflict"
        : entry.enabled
          ? "ready"
          : "disabled") as "conflict" | "ready" | "disabled",
      marketplace,
      pluginName,
      sourceTrust: "official" as const,
      ...(icon ? { icon } : {}),
      diagnostics:
        entry.conflictingPluginIds.length > 0
          ? [
              diagnostic(
                "plugin_suggested_reference_conflict",
                "A recommended plugin has a name conflict and cannot be auto-installed or referenced",
              ),
            ]
          : [],
    };
  };

  const initial = await readState();
  if (initial.entry) return toResult(initial.entry);

  // The old flow returned the missing result to the UI only after the official Marketplace refresh finished, giving no
  // feedback during the network wait, so the user could think the click did not land. On the first local-check miss, the same operation is notified into loading first.
  context.notify({
    method: zcodeProtocolNotifications.pluginOperationProgress,
    params: { operationId: params.operationId, state: "refreshing" },
  });

  const refreshController = new AbortController();
  const abortRefresh = () => refreshController.abort(signal?.reason);
  if (signal?.aborted) abortRefresh();
  else signal?.addEventListener("abort", abortRefresh, { once: true });
  let refreshTimedOut = false;
  let refreshTimeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const refreshRequest = updateSparkPluginMarketplace({
      abortSignal: refreshController.signal,
      logger: context.logger,
      marketplace: SUGGESTED_PLUGIN_MARKETPLACE,
      workingDirectory,
    });
    const refreshTimeoutRequest = new Promise<never>((_, reject) => {
      // A refresh timeout must abort the underlying network/process; merely ending the protocol wait would let the old operation keep rewriting the catalog snapshot.
      refreshTimeout = setTimeout(() => {
        refreshTimedOut = true;
        const timeoutError = new Error("Refreshing spark-plugins-official timed out (10000 ms)");
        timeoutError.name = "TimeoutError";
        refreshController.abort(timeoutError);
        reject(timeoutError);
      }, SUGGESTED_PLUGIN_MARKETPLACE_REFRESH_TIMEOUT_MS);
    });
    const refreshed = await Promise.race([refreshRequest, refreshTimeoutRequest]);
    if (signal?.aborted) return unavailable("plugin_operation_cancelled", "Plugin operation cancelled");
    const failure = refreshed.diagnostics.find(
      (item) => item.pluginId === SUGGESTED_PLUGIN_MARKETPLACE,
    );
    if (failure) return unavailable("marketplace_refresh_failed", failure.message);
  } catch (error) {
    if (refreshTimedOut) {
      return unavailable(
        "marketplace_refresh_failed",
        error instanceof Error ? error.message : String(error),
      );
    }
    if (signal?.aborted) {
      return unavailable("plugin_operation_cancelled", "Plugin operation cancelled");
    }
    return unavailable(
      "marketplace_refresh_failed",
      error instanceof Error ? error.message : String(error),
    );
  } finally {
    if (refreshTimeout !== undefined) clearTimeout(refreshTimeout);
    signal?.removeEventListener("abort", abortRefresh);
  }

  const afterRefresh = await readState();
  if (afterRefresh.entry) return toResult(afterRefresh.entry);
  const overview = await getSparkPluginsOverview({
    logger: context.logger,
    workingDirectory,
    pluginPreparation: context.deps?.pluginPreparation,
    pluginDiscovery: context.deps?.pluginDiscovery,
    workspaceIdentity: params.workspace.workspaceIdentity,
    remoteSessionId: params.workspace.remoteSessionId,
  });
  const candidate = overview.availablePlugins.find((item) => item.id === stableId);
  if (
    !candidate ||
    candidate.name !== pluginName ||
    candidate.marketplace !== SUGGESTED_PLUGIN_MARKETPLACE
  ) {
    return unavailable("plugin_suggested_reference_not_listed", "Plugin not found in the refreshed official catalog");
  }
  const icon = candidate.listing?.icon?.trim();
  return {
    stableId,
    status: "missing",
    marketplace: SUGGESTED_PLUGIN_MARKETPLACE,
    pluginName: candidate.name,
    sourceTrust: "official",
    ...(icon ? { icon } : {}),
    ...(candidate.listing ? { listing: candidate.listing } : {}),
    diagnostics: [],
  };
}

/**
 * icon/displayName(I18n) are mutable display projections of the target Host Marketplace listing, not part of the frozen
 * Session identity. Root cause: the store listing is the fact source of the original icon / localized display name, and the plugin
 * manifest/runtime metadata does not carry them. workingDirectory is only used to locate data along the established Host/config
 * boundary; joined here by stable ID, used only for Picker/chip display and search,
 * while reminders still consume only the core identity catalog.
 */
interface PluginReferenceListingDisplay {
  category?: string;
  icon?: string;
  displayName?: string;
  displayNameI18n?: Record<string, string>;
  description?: string;
  descriptionI18n?: Record<string, string>;
}

async function resolveReferenceListingDisplayByPluginId(
  options: ResolveSparkPluginsOptions,
): Promise<Map<string, PluginReferenceListingDisplay>> {
  enrichCachedClaudeMarketplaceIconsForOverview(options);
  const overview = await getSparkPluginsOverview(options);
  const displayByPluginId = new Map<string, PluginReferenceListingDisplay>();
  for (const plugin of [
    ...overview.availablePlugins,
    ...overview.installedPlugins,
    ...overview.restorableBuiltins,
  ]) {
    const category = plugin.listing?.category?.trim();
    const icon = plugin.listing?.icon?.trim();
    const displayName = plugin.listing?.displayName?.trim();
    const displayNameI18n = plugin.listing?.displayNameI18n;
    const description = plugin.description?.trim();
    const descriptionI18n = plugin.listing?.descriptionI18n;
    if (!category && !icon && !displayName && !displayNameI18n && !description && !descriptionI18n)
      continue;
    displayByPluginId.set(plugin.id, {
      ...displayByPluginId.get(plugin.id),
      ...(category ? { category } : {}),
      ...(icon ? { icon } : {}),
      ...(displayName ? { displayName } : {}),
      ...(displayNameI18n ? { displayNameI18n } : {}),
      ...(description ? { description } : {}),
      ...(descriptionI18n ? { descriptionI18n } : {}),
    });
  }
  return displayByPluginId;
}

// The identity/capability projection explicitly drops rootPath (runtime-internal provenance only; paths never leave the protocol);
// icon/displayName(I18n)/description(I18n) are display-only, not changing the identifiers-only reminder contract.
function toReferenceCatalogEntry(
  entry: PluginReferenceCatalogEntry,
  displayByPluginId: ReadonlyMap<string, PluginReferenceListingDisplay>,
  includeCategory = false,
): SparkPluginReferenceCatalogEntry {
  const display = displayByPluginId.get(entry.pluginId);
  return {
    ...(includeCategory ? { category: display?.category ?? "other" } : {}),
    pluginId: entry.pluginId,
    name: entry.name,
    marketplace: entry.marketplace,
    ...(display?.icon ? { icon: display.icon } : {}),
    ...(display?.displayName ? { displayName: display.displayName } : {}),
    ...(display?.displayNameI18n ? { displayNameI18n: display.displayNameI18n } : {}),
    ...(display?.description ? { description: display.description } : {}),
    ...(display?.descriptionI18n ? { descriptionI18n: display.descriptionI18n } : {}),
    enabled: entry.enabled,
    conflictingPluginIds: entry.conflictingPluginIds,
    skillQualifiedNames: entry.skillQualifiedNames,
    mcpServerNames: entry.mcpServerNames,
    subagentNames: entry.subagentNames ?? [],
  };
}
