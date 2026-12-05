import type {
  OAuthProviderId,
  PluginStoreModeOrder,
  SparkAvailablePluginSummary,
  SparkInstalledPluginSummary,
  SparkPluginInfo,
  SparkPluginMarketplaceSummary,
  SparkPluginStoreListing,
  SparkPluginStoreRegion,
} from "@spark/shared";
import {
  BIGMODEL_PROVIDER_ID,
  ZAI_CN_PROVIDER_ID,
  ZAI_PROVIDER_ID,
  sortPluginStoreEntries,
  compareDocumentPluginPriority,
  resolvePluginStoreCategory as resolveStoreCategory,
  FALLBACK_PLUGIN_STORE_CATEGORY as FALLBACK_CATEGORY,
  formatCanonicalPluginName,
  isPublicStoreMarketplaceId,
  resolveLocalizedText,
  resolvePluginDisplayName,
  SPARK_OFFICIAL_PLUGIN_MARKETPLACE_ID,
} from "@spark/shared";
import { isExtensionEngineCompatible } from "@spark/shared/extension-host";
import { DEFAULT_MARKETPLACE_ID } from "@/settings/recommendedPlugins.js";
import { pluginSearchMatches } from "@/settings/pluginSearch.js";

export {
  formatCanonicalPluginName,
  resolveLocalizedText,
  resolvePluginDisplayName,
} from "@spark/shared";

export { isPublicStoreMarketplaceId };
export { isTrustedImageUrl } from "@/lib/trustedImageUrl.js";

/**
 * Allow falling back to resolve the listing from a catalog entry only when the name is unique.
 * The old payload of the capability protocol may have no pluginId; continuing to join by bare name when same-named plugins coexist
 * would attach a third-party entry's brand and icon to another marketplace by mistake, and safely degrading to the slug is more reliable.
 */
export function resolveUniquePluginListingByName(
  plugins: readonly Pick<SparkAvailablePluginSummary, "name" | "listing">[],
  name: string,
): SparkPluginStoreListing | undefined {
  const normalizedName = name.trim().toLocaleLowerCase();
  let match: SparkPluginStoreListing | undefined;
  let count = 0;
  for (const plugin of plugins) {
    if (plugin.name.trim().toLocaleLowerCase() !== normalizedName) continue;
    count += 1;
    match = plugin.listing;
  }
  return count === 1 ? match : undefined;
}

/**
 * Store entry: join the overview's catalog entry (listing/install state), the runtime plugin info (enabled state/components) and
 * the installed record (update badge/install time) by id into a single UI view model.
 */
export interface StorePluginItem {
  id: string;
  name: string;
  marketplace: string;
  installed: boolean;
  /** An uninstalled built-in plugin (restorable): the install button goes through restoreBuiltin. */
  restorable: boolean;
  /** Installed but its original marketplace has been removed; it can still run and be managed, but cannot be updated. */
  orphaned: boolean;
  listing?: SparkPluginStoreListing;
  summary?: SparkAvailablePluginSummary;
  /** Runtime info (only installed plugins that have been discovered have it): enabled state, components, manifest fallback fields. */
  info?: SparkPluginInfo;
  installedMeta?: SparkInstalledPluginSummary;
}

// The market and the recommendations on the right share the per-plugin busy judgment, to avoid disabling the whole recommendation list while installing one plugin.
export function isItemBusy(
  item: StorePluginItem,
  actions: { activeOperations: ReadonlyArray<{ id: string }>; togglingPluginId: string | null },
): boolean {
  return (
    actions.activeOperations.some(
      (operation) => operation.id === `plugin:install:${item.name}@${item.marketplace}`,
    ) ||
    actions.activeOperations.some((operation) => operation.id === `plugin:restore:${item.id}`) ||
    actions.activeOperations.some((operation) => operation.id === `plugin:uninstall:${item.id}`) ||
    actions.activeOperations.some((operation) => operation.id === `plugin:update:${item.id}`) ||
    actions.activeOperations.some(
      (operation) => operation.id === `plugin:reset-config:${item.id}`,
    ) ||
    // Saving config is also a write operation on the same plugin; if it were missed, restore default and update could be clicked during the save.
    actions.activeOperations.some((operation) => operation.id === `plugin:configure:${item.id}`) ||
    actions.togglingPluginId === item.id
  );
}

export type PluginUpdateStatus = NonNullable<SparkInstalledPluginSummary["updateStatus"]>;

export function isPluginUpdatePending(
  updateStatus: PluginUpdateStatus | undefined,
): updateStatus is Exclude<PluginUpdateStatus, "none"> {
  return updateStatus === "update-available" || updateStatus === "version-changed";
}

/**
 * This version in the catalog carries an extension, and this App's plugin API version cannot run it (docs/plugins/plugin-publishing.md §3.2, §4.3).
 * It uses the same judgment as when the extension process loads the manifest; an unrecognized range notation also counts as incompatible (a newer App may recognize it).
 * With no extension summary (no extension carried, or the old CLI did not give one) it does not block, and after install the extension process judges "version incompatible".
 */
export function isExtensionIncompatible(
  listing: Pick<SparkPluginStoreListing, "extensionSummary"> | undefined,
): boolean {
  const range = listing?.extensionSummary?.engines.zcode;
  return range !== undefined && !isExtensionEngineCompatible(range);
}

/** An uninstalled entry needs Spark to be updated first before it can be installed. The card, the detail page button and handleInstall share this one judgment. */
export function isStoreItemInstallBlocked(
  item: Pick<StorePluginItem, "installed" | "restorable" | "listing">,
): boolean {
  return !item.installed && !item.restorable && isExtensionIncompatible(item.listing);
}

/**
 * The CLI reports updates by version number only; when the latest catalog version is incompatible the App does not prompt an update (§4.3).
 * The listing of an installed plugin comes from the latest-version catalog entry, so what is looked at here is the extension summary of the latest version.
 */
export function hasInstallableUpdate(
  summary: Pick<SparkInstalledPluginSummary, "updateStatus" | "listing"> | undefined,
): boolean {
  return isPluginUpdatePending(summary?.updateStatus) && !isExtensionIncompatible(summary?.listing);
}

/**
 * An orphaned plugin may keep the updateStatus from before its source was deleted; if every entry judged only that cached state,
 * the detail page would still show an update button while the menu has already disabled the update. Update capability must satisfy both "the source exists" and "there is an installable update".
 */
export function canUpdatePluginItem(
  item: Pick<StorePluginItem, "installedMeta" | "orphaned"> | null | undefined,
): boolean {
  return Boolean(item && !item.orphaned && hasInstallableUpdate(item.installedMeta));
}

/**
 * "Update all" reads the store each round to judge whether an update is still needed: updateStatus only becomes none after loadInto ends,
 * and when an inline update has been issued but not finished it can be recognized only by activeOperations, otherwise the same plugin would run plugins/update twice concurrently.
 */
export function needsPluginUpdate(
  state: {
    installedPlugins: readonly Pick<
      SparkInstalledPluginSummary,
      "id" | "updateStatus" | "listing"
    >[];
    activeOperations: readonly { id: string }[];
  },
  pluginId: string,
): boolean {
  if (state.activeOperations.some((operation) => operation.id === `plugin:update:${pluginId}`)) {
    return false;
  }
  return hasInstallableUpdate(state.installedPlugins.find((plugin) => plugin.id === pluginId));
}

/**
 * "Update all": wait for single-plugin updates one by one, and a single failure (including a throw) does not interrupt the following plugins.
 * The guard reads the current store state: a batch takes long, during which the user may switch Scope or update a plugin inline first.
 * A context change aborts, and the one completed during the switch is not counted (runWorkspaceOperation returns false then, but may already have persisted).
 */
export async function updatePluginsSerially(
  pluginIds: readonly string[],
  update: (pluginId: string) => Promise<boolean>,
  guard: { isCurrent: () => boolean; needsUpdate: (pluginId: string) => boolean },
): Promise<{ succeeded: string[]; failed: string[]; aborted: boolean }> {
  const succeeded: string[] = [];
  const failed: string[] = [];
  for (const pluginId of pluginIds) {
    if (!guard.isCurrent()) return { succeeded, failed, aborted: true };
    if (!guard.needsUpdate(pluginId)) continue;
    const ok = await update(pluginId).catch(() => false);
    if (!guard.isCurrent()) return { succeeded, failed, aborted: true };
    (ok ? succeeded : failed).push(pluginId);
  }
  return { succeeded, failed, aborted: false };
}

export function resolveLocalizedList(
  locale: string,
  base: string[] | undefined,
  i18n: Record<string, string[]> | undefined,
): string[] | undefined {
  if (i18n) {
    const exact = i18n[locale];
    if (exact && exact.length > 0) return exact;
    const language = locale.split("-")[0];
    if (language) {
      const match = Object.entries(i18n).find(([key]) => key.split("-")[0] === language);
      if (match?.[1] && match[1].length > 0) return match[1];
    }
  }
  return base && base.length > 0 ? base : undefined;
}

export function formatCanonicalMarketplaceName(name: string, locale: string): string {
  return formatCanonicalPluginName(name, locale);
}

export function resolveItemDisplayName(item: StorePluginItem, locale: string): string {
  return resolvePluginDisplayName(item, locale);
}

export function resolveItemDescription(item: StorePluginItem, locale: string): string | undefined {
  const base =
    item.summary?.description ?? item.info?.description ?? item.installedMeta?.description;
  return resolveLocalizedText(locale, base, item.listing?.descriptionI18n);
}

/** The management list and the store reuse the display info keyed by full ID, to avoid an English manifest bypassing localization. */
export function resolveManagedPluginDisplay(
  plugin: SparkPluginInfo,
  item: StorePluginItem | undefined,
  locale: string,
): { name: string; description: string | undefined } {
  const matchingItem = item?.id === plugin.id ? item : undefined;
  return {
    name: resolvePluginDisplayName(matchingItem ?? plugin, locale),
    description: matchingItem ? resolveItemDescription(matchingItem, locale) : plugin.description,
  };
}

/** i18n mapping of known categories; unknown categories are shown as is. No category -> the "other" block (sorted last). */
export const KNOWN_CATEGORY_LABEL_IDS: Record<string, string> = {
  "developer-tools": "settings.plugins.store.category.developerTools",
  productivity: "settings.plugins.store.category.productivity",
  utilities: "settings.plugins.store.category.utilities",
  legal: "settings.plugins.store.category.legal",
  template: "settings.plugins.store.category.template",
  finance: "settings.plugins.store.category.finance",
  other: "settings.plugins.store.category.other",
};

export {
  resolvePluginStoreCategory as resolveStoreCategory,
  FALLBACK_PLUGIN_STORE_CATEGORY as FALLBACK_CATEGORY,
  PLUGIN_STORE_CATEGORY_ORDER as KNOWN_CATEGORY_ORDER,
} from "@spark/shared";

export interface StoreCategoryGroup {
  category: string;
  items: StorePluginItem[];
}

export type PluginStoreSegment = "public" | "community" | "personal";

export function resolvePluginStoreSegment(item: StorePluginItem): PluginStoreSegment {
  if (!isPublicStoreMarketplaceId(item.marketplace)) return "personal";
  return item.listing?.publisherType === "community" ? "community" : "public";
}

export function isUiPluginItem(item: StorePluginItem): boolean {
  // The installed manifest takes precedence over catalog promotion; disabled still keeps the validated surface metadata.
  if (item.info) return Boolean(item.info.uiSurfaces?.length);
  return Boolean(
    (item.installedMeta?.componentTypes ?? item.summary?.componentTypes)?.includes("ui"),
  );
}

/** Market group of the personal segment: marketplace is the sort key, and title is the display name. */
export interface PersonalMarketplaceGroup {
  marketplace: string;
  title: string;
  items: StorePluginItem[];
}

const OFFICIAL_MARKETPLACE_ORDER = [
  SPARK_OFFICIAL_PLUGIN_MARKETPLACE_ID,
  DEFAULT_MARKETPLACE_ID,
] as const;

/**
 * Market source management sorting: the official source is fixed at the top; custom sources are in descending order of last refresh time, with never-refreshed ones at the bottom.
 * At the same time a localized name is used as a stable fallback, to keep the market source order from drifting with the history of the persisted array.
 */
export function sortMarketplaceSources(
  marketplaces: readonly SparkPluginMarketplaceSummary[],
  locale: string,
): SparkPluginMarketplaceSummary[] {
  const officialRank = new Map(OFFICIAL_MARKETPLACE_ORDER.map((id, index) => [id, index]));
  return marketplaces.toSorted((left, right) => {
    const leftRank = officialRank.get(left.id);
    const rightRank = officialRank.get(right.id);
    if (leftRank !== undefined || rightRank !== undefined) {
      if (leftRank === undefined) return 1;
      if (rightRank === undefined) return -1;
      return leftRank - rightRank;
    }

    const leftAt = left.lastUpdated ?? "";
    const rightAt = right.lastUpdated ?? "";
    if (leftAt !== rightAt) return rightAt.localeCompare(leftAt);
    const byName = left.name.localeCompare(right.name, locale);
    return byName !== 0 ? byName : left.id.localeCompare(right.id, locale);
  });
}

/**
 * Personal segment market group sorting: descending by lastUpdated - the most recently refreshed/added market is at the top,
 * so the user sees it at first glance after jumping over from a successful add; those without lastUpdated (the official seed never refreshed) sink to the bottom,
 * and at the same instant or when both are missing a stable fallback by alphabetical display name is used. The lexicographic order of ISO time strings is the time order.
 */
export function sortPersonalMarketplaceGroups(
  groups: PersonalMarketplaceGroup[],
  marketplaces: readonly SparkPluginMarketplaceSummary[],
  locale: string,
): PersonalMarketplaceGroup[] {
  const lastUpdatedById = new Map(
    marketplaces.flatMap((marketplace) =>
      marketplace.lastUpdated ? ([[marketplace.id, marketplace.lastUpdated]] as const) : [],
    ),
  );
  return groups.toSorted((left, right) => {
    const leftAt = lastUpdatedById.get(left.marketplace) ?? "";
    const rightAt = lastUpdatedById.get(right.marketplace) ?? "";
    // An empty string is lexicographically smaller than any time string, so the descending comparison naturally sinks a missing time to the bottom.
    if (leftAt !== rightAt) return rightAt.localeCompare(leftAt);
    return left.title.localeCompare(right.title, locale);
  });
}

/**
 * Join the overview data into the set of store entries.
 * Entry universe = availablePlugins ∪ restorableBuiltins ∪ actually discovered plugin packages (covering inline/orphan plugins).
 */
export function buildStoreItems(input: {
  marketplaces: SparkPluginMarketplaceSummary[];
  marketplaceAvailabilityKnown: boolean;
  availablePlugins: SparkAvailablePluginSummary[];
  installedPlugins: SparkInstalledPluginSummary[];
  plugins: SparkPluginInfo[];
  restorableBuiltins: SparkAvailablePluginSummary[];
}): StorePluginItem[] {
  const infoById = new Map(input.plugins.map((plugin) => [plugin.id, plugin]));
  const metaById = new Map(input.installedPlugins.map((item) => [item.id, item]));
  const marketplaceIds = new Set(input.marketplaces.map((item) => item.id));
  const items = new Map<string, StorePluginItem>();

  for (const summary of input.availablePlugins) {
    const info = infoById.get(summary.id);
    items.set(summary.id, {
      id: summary.id,
      name: summary.name,
      marketplace: summary.marketplace,
      installed:
        info?.packageStatus === "missing" ? false : summary.installed || info !== undefined,
      restorable: false,
      orphaned: false,
      ...(summary.listing ? { listing: summary.listing } : {}),
      summary,
      ...(info ? { info } : {}),
      ...(metaById.get(summary.id) ? { installedMeta: metaById.get(summary.id) } : {}),
    });
  }
  for (const summary of input.restorableBuiltins) {
    const existing = items.get(summary.id);
    if (existing) {
      // An uninstalled built-in state exists in both the full Catalog and the restorable list: it is overridden to restorable only when there is no actual
      // Marketplace ownership. If installed/installedMeta/info
      // have already shown that the same-named CDN plugin is owned by the user, installed must be kept, to avoid the detail page wrongly showing Restore.
      const hasMarketplaceOwnership =
        existing.installed || existing.installedMeta !== undefined || existing.info !== undefined;
      if (hasMarketplaceOwnership) continue;
      items.set(summary.id, {
        ...existing,
        installed: false,
        restorable: true,
        ...(existing.listing || summary.listing
          ? { listing: existing.listing ?? summary.listing }
          : {}),
        ...(existing.summary ? {} : { summary }),
      });
      continue;
    }
    items.set(summary.id, {
      id: summary.id,
      name: summary.name,
      marketplace: summary.marketplace,
      installed: false,
      restorable: true,
      orphaned: false,
      ...(summary.listing ? { listing: summary.listing } : {}),
      summary,
    });
  }
  // Plugins discovered at runtime but not in any catalog (inline, leftover installs from a removed market) must also be visible/searchable.
  for (const info of input.plugins) {
    if (items.has(info.id)) continue;
    // After an old plugin is split/delisted, the config still generates a missing-package diagnostic; it is not an installable catalog source.
    // Keep the original plugins for settings page diagnostics, but do not generate a store install entry on that basis; entries with a catalog/restore source were already kept above.
    if (info.packageStatus === "missing") continue;
    items.set(info.id, {
      id: info.id,
      name: info.name,
      marketplace: info.marketplace,
      installed: true,
      restorable: false,
      // A missing catalog entry does not mean the Marketplace Source has been deleted, and when the overview fails the source state is also unknown.
      // official/inline plugins must not be inferred as orphan installs from a missing catalog entry.
      orphaned:
        input.marketplaceAvailabilityKnown &&
        info.source === "cache" &&
        !marketplaceIds.has(info.marketplace),
      info,
      ...(metaById.get(info.id) ? { installedMeta: metaById.get(info.id) } : {}),
    });
  }
  return [...items.values()];
}

/**
 * Login region of the plugin store (docs/plugin-marketplace-ui-ux.md "Targeted display by login region").
 * - `cn` / `global`: a known region, filtered by the entry's regions.
 * - `none`: confirmed not logged in or another channel, no filtering.
 * - `unknown`: login info is being read or the read failed, and entries carrying regions are hidden.
 */
export type PluginLoginRegion = SparkPluginStoreRegion | "none" | "unknown";

/**
 * Derive the store region from the read state of useOAuth. `zai` is the overseas entry; `zai_cn` is the domestic entry, and the old channel `bigmodel` also counts as domestic.
 *
 * Bug root cause: the initial value of activeProvider is null, and it is also null before the read returns and when the read fails; the early implementation treated all these nulls as
 * not logged in with no filtering, so on first screen and on read failure targeted plugins would flash out, and a marketing jump might also open the detail of a hidden plugin.
 * Fix: while reading or on read failure return unknown, and only a successful read that is null counts as confirmed not logged in (none).
 */
export function resolvePluginLoginRegion(input: {
  activeProvider: OAuthProviderId | null;
  loading: boolean;
  readFailed: boolean;
}): PluginLoginRegion {
  if (input.loading || input.readFailed) return "unknown";
  if (input.activeProvider === ZAI_PROVIDER_ID) return "global";
  if (input.activeProvider === ZAI_CN_PROVIDER_ID || input.activeProvider === BIGMODEL_PROVIDER_ID)
    return "cn";
  return "none";
}

/**
 * Whether the store browse list shows this entry. An installed plugin (installed or with runtime info) is always shown, to avoid installed plugins disappearing from the store;
 * an entry that declares no regions is always shown; when the region is none there is no filtering; when the region is unknown it cannot be concluded that the entry belongs to this region, so entries carrying regions are hidden.
 */
export function isPluginVisibleForLoginRegion(
  item: Pick<StorePluginItem, "installed" | "info" | "listing">,
  region: PluginLoginRegion,
): boolean {
  if (item.installed || item.info) return true;
  const regions = item.listing?.regions;
  if (!regions || region === "none") return true;
  return region !== "unknown" && regions.includes(region);
}

/** Public segment: Featured (the CDN featured list in order) + category aggregation (no category goes to other, sorted last). */
export function selectFeaturedItems(
  publicItems: StorePluginItem[],
  marketplaces: SparkPluginMarketplaceSummary[],
): StorePluginItem[] {
  const byName = new Map<string, StorePluginItem>();
  for (const item of publicItems) {
    if (!byName.has(item.name)) byName.set(item.name, item);
  }
  const featured: StorePluginItem[] = [];
  const seen = new Set<string>();
  for (const marketplace of marketplaces) {
    if (!isPublicStoreMarketplaceId(marketplace.id)) continue;
    for (const name of marketplace.featured ?? []) {
      const item = byName.get(name);
      if (item && !seen.has(item.id)) {
        seen.add(item.id);
        featured.push(item);
      }
    }
  }
  return featured;
}

export function groupItemsByCategory(
  items: StorePluginItem[],
  locale: string,
  order?: PluginStoreModeOrder,
): StoreCategoryGroup[] {
  const groups = new Map<string, StorePluginItem[]>();
  const sorted = sortPluginStoreEntries(
    items,
    (item) => ({
      id: item.id,
      category: item.listing?.category,
      displayName: resolveItemDisplayName(item, locale),
    }),
    locale,
    order,
  );
  for (const item of sorted) {
    const category = resolveStoreCategory(item.listing?.category) ?? FALLBACK_CATEGORY;
    const group = groups.get(category) ?? [];
    group.push(item);
    groups.set(category, group);
  }
  return [...groups.entries()].map(([category, items]) => ({ category, items }));
}

export function storeItemMatches(item: StorePluginItem, keyword: string, locale: string): boolean {
  return pluginSearchMatches(
    keyword,
    [
      item.name,
      item.id,
      item.marketplace,
      resolveItemDisplayName(item, locale),
      resolveItemDescription(item, locale) ?? "",
      item.listing?.category ?? "",
      item.listing?.author ?? "",
    ],
    [item.name, item.listing?.displayName, ...Object.values(item.listing?.displayNameI18n ?? {})],
  );
}

/**
 * Installed icon strip sorting: official documentation plugins first, and other built-in/inline ones in stable order by name;
 * market-installed plugins follow in descending order of install time, and at the same time by name.
 */
export function sortInstalledStripItems(
  items: StorePluginItem[],
  locale: string,
): StorePluginItem[] {
  return items.toSorted((left, right) => {
    const documentPriority = compareDocumentPluginPriority(left.id, right.id);
    if (documentPriority !== 0) return documentPriority;

    const leftIsBuiltin = Boolean(left.info && left.info.source !== "cache");
    const rightIsBuiltin = Boolean(right.info && right.info.source !== "cache");
    if (leftIsBuiltin !== rightIsBuiltin) return leftIsBuiltin ? -1 : 1;

    const compareByName = () =>
      resolveItemDisplayName(left, locale).localeCompare(
        resolveItemDisplayName(right, locale),
        locale,
      );
    if (leftIsBuiltin) return compareByName();

    const leftAt = left.installedMeta?.installedAt ?? "";
    const rightAt = right.installedMeta?.installedAt ?? "";
    if (leftAt !== rightAt) return rightAt.localeCompare(leftAt);
    return compareByName();
  });
}
