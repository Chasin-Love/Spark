export interface DefaultPluginMarketplace {
  id: string;
  source: string;
  name: string;
  description: string;
  pluginCount: number;
  lastUpdated?: string;
}

export const SPARK_OFFICIAL_PLUGIN_MARKETPLACE_ID = "spark-plugins-official";

// LEGACY COMPAT: previous canonical marketplace id. User settings written before the rename
// (marketplace registrations, enabled-plugin keys like `name@forge-plugins-official`) and the
// on-disk plugin cache folder still carry it; read both, write only the new id.
export const LEGACY_OFFICIAL_PLUGIN_MARKETPLACE_ID = "forge-plugins-official";

/** True for the official Spark marketplace under either its current or its legacy id. */
export function isSparkOfficialMarketplaceId(id: string): boolean {
  return id === SPARK_OFFICIAL_PLUGIN_MARKETPLACE_ID || id === LEGACY_OFFICIAL_PLUGIN_MARKETPLACE_ID;
}

/** Maps a possibly legacy official marketplace id to the current canonical id; other ids pass through. */
export function canonicalOfficialMarketplaceId(id: string): string {
  return id === LEGACY_OFFICIAL_PLUGIN_MARKETPLACE_ID ? SPARK_OFFICIAL_PLUGIN_MARKETPLACE_ID : id;
}

/**
 * The Claude Code official marketplace (GitHub git source). It is not a hard dependency of Spark: when GitHub is unreachable the refresh necessarily fails,
 * and that failure should not disturb the user as an error prompt; the UI side handles a refresh failure for this id silently (for any reason).
 */
export const CLAUDE_OFFICIAL_PLUGIN_MARKETPLACE_ID = "claude-plugins-official";

/** Shared by the Settings three kinds of resource discovery; the Bootstrap unit test mechanically checks it against the defaultEnabled of the official definitions. */
export const DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS: ReadonlySet<string> = new Set([
  "browser-use@spark-plugins-official",
  "image-search@spark-plugins-official",
  "documents@spark-plugins-official",
  "pdf@spark-plugins-official",
  "presentations@spark-plugins-official",
  "spreadsheets@spark-plugins-official",
  // The node_repl host: it does not enter the marketplace, is not exposed to the user, and contributes no skill/command/subagent, but must
  // always be available -- the registration gate of node_repl is 'either Browser Use or Computer Use is enabled', and the host itself
  // does not take part in that judgment. Browser Use is on by default, and if the host were off by default it would mean there is no host from the start.
  "node-repl-host@spark-plugins-official",
  "skill-creator@spark-plugins-official",
  "plugin-creator@spark-plugins-official",
  "forge-guide@spark-plugins-official",
  // Computer control and the interactive view are off by default, so computer-use and visualize are not in this list.
  // This set must correspond one to one with the plugins marked defaultEnabled in official-plugin-definitions.ts,
  // and the bootstrap unit test 'the Settings default-enabled set matches the CLI's official plugin declarations' mechanically checks the two.
]);

export const DEFAULT_PLUGIN_MARKETPLACES: DefaultPluginMarketplace[] = [
  {
    // The only official Spark marketplace: the local seed shard and the CDN shard are merged inside Agent storage.
    // The name of the CDN manifest must be consistent with this canonical id.
    id: SPARK_OFFICIAL_PLUGIN_MARKETPLACE_ID,
    // Vendor master switch: vendor CDN only when SPARK_ALLOW_VENDOR_ENDPOINTS=1, else inert.
    source: (typeof process !== "undefined" && process.env?.SPARK_ALLOW_VENDOR_ENDPOINTS === "1")
      ? "https://cdn-forge.z.ai/forge/official-plugin/marketplace.json"
      : "http://127.0.0.1:9/forge/official-plugin/marketplace.json",
    name: SPARK_OFFICIAL_PLUGIN_MARKETPLACE_ID,
    description: "Official Spark plugins marketplace: built-in and community plugins for Spark.",
    pluginCount: 0,
  },
  // Spark ships no third-party catalog. The user adds plugin sources in the plugin store (Add marketplace).
];

// The store 'Public' segment has only one official Spark marketplace id, and the built-in and the CDN no longer split the identity.
export const PUBLIC_STORE_MARKETPLACE_IDS = [SPARK_OFFICIAL_PLUGIN_MARKETPLACE_ID] as const;

export function isPublicStoreMarketplaceId(id: string): boolean {
  // LEGACY COMPAT: the previous official id is treated as the same public store entry.
  return (PUBLIC_STORE_MARKETPLACE_IDS as readonly string[]).includes(id) || id === LEGACY_OFFICIAL_PLUGIN_MARKETPLACE_ID;
}

/**
 * True when a marketplace source is the inert placeholder (vendor catalog switched off).
 * Such a source can never be fetched, so a refresh failure there is expected, not an error.
 */
export function isInertMarketplaceSource(source: unknown, depth = 0): boolean {
  if (typeof source === "string") {
    return /^https?:\/\/127\.0\.0\.1:9(\/|$)/.test(source.trim());
  }
  // The agent reports a source as a JSON object (for example { source: "url", url: "..." }),
  // so look at its text values, two levels deep.
  if (source && typeof source === "object" && depth < 2) {
    return Object.values(source as Record<string, unknown>).some((value) =>
      isInertMarketplaceSource(value, depth + 1),
    );
  }
  return false;
}

/** Spark's own catalog is present but switched off (inert source). */
export function isSparkCatalogOff(
  marketplaces: ReadonlyArray<{ id: string; source?: unknown }>,
): boolean {
  const official = marketplaces.find((item) => item.id === SPARK_OFFICIAL_PLUGIN_MARKETPLACE_ID);
  return !!official && isInertMarketplaceSource(official.source);
}

/**
 * Whether a source's saved refresh failure should be shown to the user. The Claude catalog
 * (GitHub may be unreachable) and Spark's own catalog when it is switched off are expected to fail.
 */
export function shouldShowMarketplaceRefreshFailure(marketplace: {
  id: string;
  source?: unknown;
}): boolean {
  if (marketplace.id === CLAUDE_OFFICIAL_PLUGIN_MARKETPLACE_ID) return false;
  return !isSparkCatalogOff([marketplace]);
}

/** LEGACY COMPAT: plugin ids under the previous official marketplace id map to the new id space; other ids pass through. */
export function canonicalizeOfficialPluginId(pluginId: string): string {
  const legacySuffix = `@${LEGACY_OFFICIAL_PLUGIN_MARKETPLACE_ID}`;
  return pluginId.endsWith(legacySuffix)
    ? `${pluginId.slice(0, -legacySuffix.length)}@${SPARK_OFFICIAL_PLUGIN_MARKETPLACE_ID}`
    : pluginId;
}

/**
 * LEGACY COMPAT: rewrites legacy official-marketplace keys of a persisted record to the canonical ids.
 * When both forms of a key are present the canonical entry wins.
 */
export function canonicalizeOfficialPluginIdKeys<T>(record: Record<string, T>): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [key, value] of Object.entries(record)) {
    if (canonicalizeOfficialPluginId(key) === key) out[key] = value;
  }
  for (const [key, value] of Object.entries(record)) {
    const canonical = canonicalizeOfficialPluginId(key);
    if (canonical !== key && !(canonical in out)) out[canonical] = value;
  }
  return out;
}

/** LEGACY COMPAT: rewrites legacy official-marketplace ids in a persisted string list to the canonical ids. */
export function canonicalizeOfficialPluginIdList(ids: string[]): string[] {
  return ids.map((id) => canonicalizeOfficialPluginId(id));
}
