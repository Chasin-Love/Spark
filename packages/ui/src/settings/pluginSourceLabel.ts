import type { SparkPluginMarketplaceSummary } from "@spark/shared";
import { SPARK_OFFICIAL_PLUGIN_MARKETPLACE_ID } from "@spark/shared";
import { DEFAULT_MARKETPLACE_ID } from "@/settings/recommendedPlugins.js";

// The source value of the official plugin on the agent side; all other values (such as an inline local directory) are uniformly treated as "Built-in".
// Note: a plugin installed from the market has source "cache", and its real ownership is on plugin.marketplace.
const MARKETPLACE_INSTALLED_SOURCE = "cache";

/**
 * Resolve a marketplace id to a user-friendly display name:
 * prefer the name in the marketplaces overview, and fall back to the raw id when missing.
 * A pure function, so the same naming is reused between the catalog title bar and the installed source label.
 */
export function resolveMarketplaceDisplayName(
  marketplaceId: string,
  marketplaces: readonly SparkPluginMarketplaceSummary[],
  claudeCodePluginsLabel: string,
): string {
  if (marketplaceId === DEFAULT_MARKETPLACE_ID) {
    return claudeCodePluginsLabel;
  }
  // Spark's own catalog has an internal id that carries the old product name; show a plain name.
  if (marketplaceId === SPARK_OFFICIAL_PLUGIN_MARKETPLACE_ID) {
    return "Spark plugins";
  }
  const matched = marketplaces.find((marketplace) => marketplace.id === marketplaceId);
  return matched?.name ?? marketplaceId;
}

/**
 * The source label of an installed plugin, with only two kinds:
 * - installed from the market (source==="cache") -> "Installed from {market name}";
 * - others (official / inline and so on) -> "Built-in".
 */
export function resolvePluginSourceLabel(input: {
  source: string;
  marketplace: string;
  marketplaces: readonly SparkPluginMarketplaceSummary[];
  builtinLabel: string;
  claudeCodePluginsLabel: string;
  formatFromMarketplace: (marketplaceName: string) => string;
}): string {
  if (input.source !== MARKETPLACE_INSTALLED_SOURCE) {
    return input.builtinLabel;
  }
  const marketplaceName = resolveMarketplaceDisplayName(
    input.marketplace,
    input.marketplaces,
    input.claudeCodePluginsLabel,
  );
  return input.formatFromMarketplace(marketplaceName);
}
