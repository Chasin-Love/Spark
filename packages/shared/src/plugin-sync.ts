export interface PluginSyncMarketplaceSourceArchiveExportResult {
  archive: Uint8Array;
  archiveBytes: number;
  marketplaceId: string;
  pluginNames: string[];
}

export interface PluginSyncMarketplaceSourceImportResult {
  marketplaceId: string;
  path: string;
  status: "skipped" | "synced";
}

/** Data sync: the size limit of a single inline plugin directory (excluding `data/`); beyond it the plugin is marked as not syncable, and no hash is computed. */
export const PLUGIN_DATA_SYNC_MAX_ITEM_BYTES = 50 * 1024 * 1024;

/** Data sync: the result of an inline plugin export, which is also the input of the import. */
export interface PluginDataSyncPayload {
  archive: Uint8Array;
  sourceHomeDir: string;
  items: Array<{
    key: string;
    /** `name@inline`, keeping case, used as the key of enabledPlugins / options in config.json. */
    pluginId: string;
    /** The top-level directory inside the archive. */
    directoryName: string;
    enabled: boolean;
    /** The options configured on the source side, non-sensitive, not path-like, with type and schema matching; the target side filters once more by its own schema. */
    options: Record<string, string | number | boolean>;
  }>;
}

export type PluginOptionSyncValue = string | number | boolean;

function isPluginOptionSchemaRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The safe subset of plugin options (shared by inline and marketplace plugins): configured, non-sensitive, not file / directory types,
 * with the value type matching the schema. Keys not declared in the schema are not synced. The source side filters once by the source schema before export
 * (sensitive values do not leave the machine), and the target side filters once more by the target schema before writing.
 */
export function pickPortablePluginOptions(
  options: Readonly<Record<string, unknown>>,
  userConfig: Readonly<Record<string, unknown>>,
): Record<string, PluginOptionSyncValue> {
  const portable: Record<string, PluginOptionSyncValue> = {};
  for (const [key, value] of Object.entries(options)) {
    const option = userConfig[key];
    if (!isPluginOptionSchemaRecord(option) || option.sensitive === true) continue;
    if (option.type === "file" || option.type === "directory") continue;
    const expectedType = typeof option.type === "string" ? option.type : undefined;
    const valueType = typeof value;
    if (valueType !== "string" && valueType !== "number" && valueType !== "boolean") continue;
    if (expectedType && expectedType !== valueType) continue;
    portable[key] = value as PluginOptionSyncValue;
  }
  return portable;
}

/** Data sync: the result of the marketplace plugin mirror pre-check (Personal Source local-directory-type sources). */
export interface PluginSyncMarketplaceMirrorInspection {
  /** Plugin name -> reason for plugins that cannot be mirrored; lists only the plugins that are certain to be unmirrorable. */
  blocked: Record<string, "cross-marketplace-dependency">;
}
