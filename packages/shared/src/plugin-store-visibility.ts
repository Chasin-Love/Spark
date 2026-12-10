import { SPARK_OFFICIAL_PLUGIN_MARKETPLACE_ID } from "./plugin-marketplaces.js";

/**
 * Retired plugins: removed from the built-in definitions and the seed, but the local state of old installs (CDN catalog shards, user config,
 * installed_plugins.json) still replays these rows. The store, Agent discovery, catalog merging and config loading share
 * this one list, to avoid an entry being hidden and then exposed again by an old cache / featured / recommendation.
 */
export const RETIRED_STORE_PLUGIN_IDS: ReadonlySet<string> = new Set([
  `restore-legacy-sessions@${SPARK_OFFICIAL_PLUGIN_MARKETPLACE_ID}`,
  `forge-site@${SPARK_OFFICIAL_PLUGIN_MARKETPLACE_ID}`,
]);
/** The store and Agent discovery share the retirement rule, to avoid an entry being hidden and then exposed again by conversation recommendations. */
export function isPluginStoreVisible(pluginId: string): boolean {
  return !RETIRED_STORE_PLUGIN_IDS.has(pluginId);
}
const NODE_REPL_HOST_PLUGIN_ID = `node-repl-host@${SPARK_OFFICIAL_PLUGIN_MARKETPLACE_ID}`;
export function isUserFacingPlugin(pluginId: string): boolean {
  return pluginId !== NODE_REPL_HOST_PLUGIN_ID;
}
export function isDiscoverableOfficialPlugin(pluginId: string): boolean {
  return (
    // LEGACY COMPAT: plugins installed under the previous official marketplace id stay store-visible.
    /^[A-Za-z0-9][A-Za-z0-9._-]*@(spark-plugins-official|forge-plugins-official)$/u.test(pluginId) &&
    isUserFacingPlugin(pluginId) &&
    isPluginStoreVisible(pluginId)
  );
}
