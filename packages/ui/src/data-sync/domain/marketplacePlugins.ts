import type {
  DataSyncBlockedReason,
  DataSyncListItem,
  SparkInstalledPluginSummary,
  SparkPluginInfo,
  SparkPluginMarketplaceSummary,
  SparkPluginsOverviewResult,
} from "@spark/shared";

/**
 * The pure mapping of the marketplace plugin category (docs/remote/data-sync.md "Plugins · marketplace plugins").
 * Both sides use the same rules to project the plugin management overview into data sync entries, and comparison is left to compare.ts.
 */

/** How a marketplace source is prepared on the target side. */
export type MarketplaceSourcePlan =
  /** The official marketplace: present on both sides by default, not added (the official id is also not allowed to be added by users). */
  | { kind: "official" }
  /** Network sources (github / git / url): added directly on the target. */
  | { kind: "network"; input: string }
  /** Local directory-type sources of Personal Source (file / directory / settings): mirrored to the target first, then added. */
  | { kind: "mirror"; source: Record<string, unknown> }
  | { kind: "unsupported" };

const MIRROR_SOURCE_KINDS = new Set(["file", "directory", "settings"]);

function readTrimmed(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** The same source serialization as the old plugin sync dialog: github takes `repo[#ref]`, git takes `url[#ref]`, url takes `url`. */
export function resolveMarketplaceSourcePlan(
  marketplace: SparkPluginMarketplaceSummary,
): MarketplaceSourcePlan {
  if (marketplace.isOfficial) return { kind: "official" };
  const source = marketplace.source;
  const kind = readTrimmed(source.source) ?? "";
  const ref = readTrimmed(source.ref);
  const refSuffix = ref ? `#${ref}` : "";
  const repo = readTrimmed(source.repo);
  const url = readTrimmed(source.url);
  if (kind === "github" && repo) return { kind: "network", input: `${repo}${refSuffix}` };
  if (kind === "git" && url) return { kind: "network", input: `${url}${refSuffix}` };
  if (kind === "url" && url) return { kind: "network", input: url };
  if (MIRROR_SOURCE_KINDS.has(kind)) return { kind: "mirror", source };
  return { kind: "unsupported" };
}

export function marketplacePluginKey(pluginId: string): string {
  return pluginId.trim().toLowerCase();
}

export interface UserMarketplacePlugin {
  installed: SparkInstalledPluginSummary;
  info?: SparkPluginInfo;
  /** undefined means this side does not have this marketplace (Orphaned Installed Plugin). */
  marketplace?: SparkPluginMarketplaceSummary;
}

/**
 * Marketplace plugins under this side's User scope: only install records with scope user are taken;
 * those in listPlugins whose source is official (Builtin Plugin, plugins shipped with the official resource pack) are not listed.
 */
export function selectUserMarketplacePlugins(
  overview: SparkPluginsOverviewResult,
  plugins: readonly SparkPluginInfo[],
): UserMarketplacePlugin[] {
  const infoById = new Map(plugins.map((plugin) => [plugin.id, plugin]));
  const marketplaceById = new Map(overview.marketplaces.map((item) => [item.id, item]));
  return overview.installedPlugins.flatMap((installed) => {
    if (installed.scope !== "user") return [];
    const info = infoById.get(installed.id);
    if (info?.source === "official") return [];
    const marketplace = marketplaceById.get(installed.marketplace);
    return [{ installed, ...(info ? { info } : {}), ...(marketplace ? { marketplace } : {}) }];
  });
}

function resolveExportBlockedReason(
  plugin: UserMarketplacePlugin,
  mirrorBlocked: ReadonlySet<string>,
): DataSyncBlockedReason | undefined {
  if (!plugin.marketplace) return "source-removed";
  const plan = resolveMarketplaceSourcePlan(plugin.marketplace);
  if (plan.kind === "unsupported") return "unsupported-source";
  if (mirrorBlocked.has(plugin.installed.id)) return "cross-marketplace-dependency";
  return undefined;
}

/**
 * Project into data sync entries: compared by version only; `latestVersion` takes the plugin's version in this side's catalog,
 * and as the target side decides whether "update" is possible (a version cannot be specified, only the source's current latest can be installed).
 */
export function buildMarketplacePluginSyncItems(params: {
  overview: SparkPluginsOverviewResult;
  plugins: readonly UserMarketplacePlugin[];
  /** The plugin ids the mirror preflight judged cannot be mirrored. */
  mirrorBlocked: ReadonlySet<string>;
}): DataSyncListItem[] {
  const catalogVersionById = new Map(
    params.overview.availablePlugins.map((plugin) => [plugin.id, plugin.version]),
  );
  return params.plugins.map((plugin) => {
    const { installed } = plugin;
    const description = [installed.marketplace, installed.description ?? plugin.info?.description]
      .filter(Boolean)
      .join(" · ");
    const latestVersion = catalogVersionById.get(installed.id);
    const exportBlockedReason = resolveExportBlockedReason(plugin, params.mirrorBlocked);
    return {
      key: marketplacePluginKey(installed.id),
      name: installed.name,
      pluginId: installed.id,
      description,
      ...(installed.version ? { version: installed.version } : {}),
      versionOnly: true,
      ...(latestVersion ? { latestVersion } : {}),
      enabled: installed.enabled,
      ...(exportBlockedReason ? { exportBlockedReason } : {}),
    };
  });
}

/** Plugins from local-directory sources grouped by marketplace, for the mirror preflight and mirror export. */
export function groupMirrorMarketplacePlugins(
  plugins: readonly UserMarketplacePlugin[],
): Map<string, { source: Record<string, unknown>; plugins: UserMarketplacePlugin[] }> {
  const groups = new Map<
    string,
    { source: Record<string, unknown>; plugins: UserMarketplacePlugin[] }
  >();
  for (const plugin of plugins) {
    if (!plugin.marketplace) continue;
    const plan = resolveMarketplaceSourcePlan(plugin.marketplace);
    if (plan.kind !== "mirror") continue;
    const group = groups.get(plugin.marketplace.id) ?? { source: plan.source, plugins: [] };
    group.plugins.push(plugin);
    groups.set(plugin.marketplace.id, group);
  }
  return groups;
}
