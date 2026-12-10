import { rm } from "node:fs/promises";
import { filterPluginEnv } from "./plugin-env-filter.js";
import { basename, dirname, isAbsolute, join, resolve, sep, win32 } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  addSuppressedBuiltinInFileConfig,
  createConfig,
  createConfigWithPluginMigrations,
  resolvePath,
  enablePluginsByDefaultInFileConfig,
  normalizePluginConfigPathForComparison,
  removePluginEnabledFromFileConfig,
  removePluginFromFileConfig,
  removeSuppressedBuiltinInFileConfig,
  updatePluginEnabledInFileConfig,
  type ConfigResult,
} from "@spark/adapters/config";
import {
  addMarketplace,
  comparePluginUpdate,
  describeMarketplacePlugin,
  enrichCachedClaudeMarketplaceIcons,
  ensureDefaultPluginMarketplaces,
  discoverNodePlugins,
  ensureMarketplaceManifestAvailable,
  getPluginSourceDiagnosticCode,
  getPluginDataDir,
  installMarketplacePlugin,
  listInstalledPluginRecords,
  loadKnownMarketplacesSync,
  loadMarketplaceManifestSync,
  parseMarketplaceSourceInput,
  parseEntryExtensionSummary,
  parseEntryStoreListing,
  readPluginSourceIdentityPin,
  removeMarketplace,
  uninstallMarketplacePlugin,
  updateMarketplace,
  validateLocalPluginPath,
  validateMarketplacePlugin,
  validateMarketplaceSource,
  type DescribeMarketplacePluginResult,
  type InstalledPluginRecord,
  type KnownMarketplaceRecord,
  type MarketplaceSource,
  type PluginExtensionSummary,
  type PluginMarketplaceEntry,
} from "@spark/adapters/plugins";
import type {
  Logger,
  PluginHookDetail,
  PluginLoadOutcome,
  PluginMetadata,
  PluginStoreListing,
  PluginPort,
} from "@spark/contracts";
import { SPARK_OFFICIAL_PLUGIN_MARKETPLACE, isOfficialMarketplaceId, isSparkOfficialMarketplaceId } from "@spark/contracts";
import {
  DEFAULT_PLUGIN_MARKETPLACES,
  SPARK_CUA_OFFICIAL_PLUGIN_ID,
  isSparkCuaInternalFeatureEnabled,
} from "@spark/shared";
import {
  resolveOfficialPluginRoots,
  type OfficialPluginPreparation,
} from "./app/bundled-plugins.js";
import {
  DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS,
  OFFICIAL_NODE_REPL_HOST_PLUGIN_NAME,
  OFFICIAL_PLUGIN_DEFINITIONS,
} from "./app/official-plugin-definitions.js";
import { getCliStorageRoot, getPluginStorageRoot } from "./app/paths.js";
import { type PluginStorageLock, withPluginStorageLock } from "./lib/plugin-storage-lock.js";
import { listPluginHookConsents } from "./plugin-hook-consent/index.js";
import {
  gateWorkspacePluginEnables,
  setWorkspacePluginEnableConsent,
} from "./workspace-plugin-trust/enable-consent.js";
import { resolveWorkspacePluginDiscovery } from "./workspace-plugin-trust/index.js";
import {
  removeStoredPluginSecrets,
  resolvePluginSecretsPath,
  savePluginOptions,
  withPluginSecrets,
} from "./plugin-secrets.js";

export interface ResolveSparkPluginsOptions {
  pluginStorageLock?: PluginStorageLock;
  abortSignal?: AbortSignal;
  workspaceIdentity?: string;
  remoteSessionId?: string;
  pluginPreparation?: OfficialPluginPreparation;
  pluginDiscovery?: PluginPort;
  configResult?: ConfigResult;
  env?: NodeJS.ProcessEnv;
  logger?: Logger;
  officialPluginRoots?: string[];
  pluginStorageRoot?: string;
  projectConfigPath?: string;
  skipUserConfig?: boolean;
  userConfigPath?: string;
  workingDirectory?: string;
}

/** All write entries (including the standalone CLI) share this boundary. Combined operations pass the current lock explicitly, avoiding recursive waiting. */
function pluginMutation<O extends ResolveSparkPluginsOptions, T>(
  operation: (options: O) => Promise<T>,
): (options: O) => Promise<T> {
  return async (options) => {
    const root =
      options.pluginStorageRoot ?? (await resolvePluginContext(options)).pluginStorageRoot;
    return withPluginStorageLock(
      root,
      (lock) =>
        operation({
          ...options,
          pluginStorageRoot: lock.root,
          pluginStorageLock: lock,
        }),
      options.pluginStorageLock,
      options.abortSignal ?? options.pluginPreparation?.signal,
    );
  };
}

export interface ListSparkPluginsOptions extends ResolveSparkPluginsOptions {}

export interface SetSparkPluginEnabledOptions extends ResolveSparkPluginsOptions {
  enabled: boolean;
  plugin: string;
  scope?: "user" | "workspace";
}

export interface SetSparkPluginEnabledResult {
  enabled: boolean;
  path: string;
  plugin: PluginMetadata;
}

export interface SparkMarketplaceSummaryData {
  id: string;
  name: string;
  source: Record<string, unknown>;
  description?: string;
  lastUpdated?: string;
  pluginCount: number;
  isOfficial: boolean;
  refreshFailure?: {
    code: string;
    failedAt: string;
    message: string;
  };
  // The directory-level featured curation list (the Featured section of the store "public" segment), delivered with the manifest.
  featured?: string[];
}

export interface SparkAvailablePluginData {
  id: string;
  name: string;
  marketplace: string;
  description?: string;
  version?: string;
  installed: boolean;
  componentTypes?: string[];
  hookDetails?: PluginHookDetail[];
  // Store info (display name/icon/category/author/links/hero/example prompts), from the catalog entry.
  listing?: PluginStoreListing;
  // The extended summary of a catalog entry (plugin-publishing.md section 4.2). The protocol layer decides by request parameters whether to put it in the listing (section 4.3).
  extensionSummary?: PluginExtensionSummary;
}

export interface SparkInstalledPluginData {
  id: string;
  name: string;
  marketplace: string;
  description?: string;
  version?: string;
  enabled: boolean;
  scope: "user" | "workspace";
  installPath?: string;
  installedAt?: string;
  componentTypes?: string[];
  hookDetails?: PluginHookDetail[];
  updateStatus?: "none" | "update-available" | "version-changed";
  latestVersion?: string;
  // Store info of installed plugins is joined from catalog entries by id (missing when the marketplace is removed; the UI degrades).
  listing?: PluginStoreListing;
  // The extended summary of the latest-version entry in the catalog (not of the installed version); the App judges from it whether the latest version can install.
  extensionSummary?: PluginExtensionSummary;
}

export interface SparkPluginsOverviewData {
  marketplaces: SparkMarketplaceSummaryData[];
  availablePlugins: SparkAvailablePluginData[];
  installedPlugins: SparkInstalledPluginData[];
  restorableBuiltins: SparkAvailablePluginData[];
  diagnostics: PluginLoadOutcome["diagnostics"];
}

export interface SparkMarketplaceUpdateData {
  diagnostics: PluginLoadOutcome["diagnostics"];
  marketplaces: SparkMarketplaceSummaryData[];
}

export interface AddSparkMarketplaceOptions extends ResolveSparkPluginsOptions {
  dryRun?: boolean;
  source: string;
  /** `marketplace add --sparse`: only git/github sources support sparse checkout subdirectories. */
  sparsePaths?: string[];
}

export interface RemoveSparkMarketplaceOptions extends ResolveSparkPluginsOptions {
  marketplace: string;
}

export interface UpdateSparkMarketplaceOptions extends ResolveSparkPluginsOptions {
  marketplace?: string;
}

export interface InstallSparkMarketplacePluginOptions extends ResolveSparkPluginsOptions {
  dryRun?: boolean;
  marketplace: string;
  pluginName: string;
  scope?: "user" | "workspace";
}

export interface UninstallSparkMarketplacePluginOptions extends ResolveSparkPluginsOptions {
  pluginId?: string;
  pluginName?: string;
  marketplace?: string;
  removeCache?: boolean;
  /** Keeps the data/<plugin-id> user data directory (`spark plugins uninstall --keep-data`). */
  keepData?: boolean;
}

export interface UpdateSparkMarketplacePluginOptions extends ResolveSparkPluginsOptions {
  pluginId: string;
}

export interface ValidateSparkPluginPathOptions extends ResolveSparkPluginsOptions {
  path: string;
}

export interface SparkPluginUpdateData extends SparkPluginInstallData {
  previousVersion: string;
}

export interface RestoreBuiltinPluginOptions extends ResolveSparkPluginsOptions {
  pluginId: string;
}

export interface ConfigureSparkPluginOptions extends ResolveSparkPluginsOptions {
  clearOptionKeys?: string[];
  dryRun?: boolean;
  options: Record<string, unknown>;
  pluginId: string;
  scope?: "user" | "workspace";
}

export interface ResetSparkPluginConfigOptions extends ResolveSparkPluginsOptions {
  pluginId: string;
  scope?: "user" | "workspace";
}

export interface ValidateSparkPluginOptions extends ResolveSparkPluginsOptions {
  marketplace?: string;
  pluginName?: string;
  source?: string;
}

export interface DescribeSparkPluginOptions extends ResolveSparkPluginsOptions {
  marketplace: string;
  pluginName: string;
}

export interface SparkPluginInstallData {
  dependencyClosure: string[];
  installedPlugins: SparkInstalledPluginData[];
  diagnostics: PluginLoadOutcome["diagnostics"];
}

/**
 * Marketplace plugin counts only count user-visible entries.
 *
 * node-repl-host is the shared runtime host of Browser Use and Computer Use: it must stay in the official manifest
 * (otherwise it would not be discovered, installed or enabled), but it has no skill, no listing, and should not appear on the settings page. Counting it would make
 * the displayed plugin count one more than the entries it can list.
 *
 * The criterion is deliberately "this named entry in the official marketplace", not "entries without a listing" - the latter would hurt third-party
 * marketplaces: entries in a custom manifest may legitimately carry no listing, and they are real visible plugins.
 */
function countVisibleMarketplacePlugins(
  marketplaceId: string,
  plugins: readonly { name: string }[] | undefined,
): number | undefined {
  if (!plugins) return undefined;
  if (!isSparkOfficialMarketplaceId(marketplaceId)) return plugins.length;
  return plugins.filter((entry) => entry.name !== OFFICIAL_NODE_REPL_HOST_PLUGIN_NAME).length;
}

export async function resolveSparkPlugins(
  options: ResolveSparkPluginsOptions = {},
): Promise<PluginLoadOutcome> {
  const resolve = async (): Promise<PluginLoadOutcome> => {
    options.pluginPreparation?.signal.throwIfAborted();
    const context = await resolvePluginContext(options);
    const { pluginStorageRoot, workingDirectory } = context;
    // Sensitive options live in a private file; layers are stacked before being handed to discovery, so runtime expansion and projection read the same effective value.
    const secrets = await withPluginSecrets(
      context.configResult,
      context.pluginSecretsPath,
      options.logger,
    );
    const configResult = secrets.configResult;

    // #41d (R635): repo-tracked plugins.enabledPlugins must not silently enable installed plugins;
    // enablement from a workspace source needs a consent record of the user domain of this workspace; enablement from the user layer itself is unaffected.
    const enableGate = await gateWorkspacePluginEnables({
      enabledPlugins: configResult.config.plugins.enabledPlugins,
      enabledScopes: configResult.sources.plugins.enabled,
      env: options.env,
      logger: options.logger,
      userConfigPath: configResult.sources.user.path,
      workingDirectory,
      workspaceIdentity: options.workspaceIdentity,
    });

    const outcome = await (
      options.pluginDiscovery
        ? options.pluginDiscovery.discoverPlugins.bind(options.pluginDiscovery)
        : discoverNodePlugins
    )(
      {
        workspaceIdentity: options.workspaceIdentity,
        remoteSessionId: options.remoteSessionId,
        config: {
          ...configResult.config.plugins,
          enabledPlugins: enableGate.enabledPlugins,
        },
        pluginHookConsents: await listPluginHookConsents({
          userConfigPath: configResult.sources.user.path,
        }).then((consents) => {
          // #41a: an unreadable consent store is treated as "no consent" (fail closed), only logging a warn.
          if (consents === undefined)
            options.logger?.warn("Plugin hook-consent store unreadable; hooks stay gated", {});
          return consents;
        }),
        env: filterPluginEnv(options.env ?? process.env),
        officialPluginRoots: await resolveOfficialPluginRoots({
          preparation: options.pluginPreparation,
          extraRoots: options.officialPluginRoots,
          // The cache lock conflict changed from fatal to degraded; ordinary plugin entries must also keep the diagnostic log.
          logger: options.logger,
          storageRoot: pluginStorageRoot,
          suppressedBuiltins: new Set(configResult.config.plugins.suppressedBuiltins),
        }),
        officialPluginsEnabledByDefault: DEFAULT_ENABLED_OFFICIAL_PLUGIN_IDS,
        storageRoot: pluginStorageRoot,
        workingDirectory,
        workspacePlugins: await resolveWorkspacePluginDiscovery({
          configResult,
          env: options.env,
          logger: options.logger,
          workingDirectory,
          workspaceIdentity: options.workspaceIdentity,
        }),
      },
      { signal: options.pluginPreparation?.signal },
    );
    const extraDiagnostics = [...secrets.diagnostics, ...enableGate.diagnostics];
    return extraDiagnostics.length > 0
      ? { ...outcome, diagnostics: [...outcome.diagnostics, ...extraDiagnostics] }
      : outcome;
  };
  return options.pluginPreparation
    ? await options.pluginPreparation.resolvePlugins(resolve)
    : await resolve();
}

/**
 * The config view after stacking the sensitive-option private file, for the protocol projection to read `optionSources`.
 * resolveSparkPlugins stacks the same view once more internally; stacking only reads the raw config layers, so the result is unchanged.
 */
export async function resolveSparkPluginConfigWithSecrets(
  options: ResolveSparkPluginsOptions,
): Promise<ConfigResult> {
  const { configResult, pluginSecretsPath } = await resolvePluginContext(options);
  return (await withPluginSecrets(configResult, pluginSecretsPath)).configResult;
}

export async function getSparkPluginsOverview(
  options: ResolveSparkPluginsOptions = {},
): Promise<SparkPluginsOverviewData> {
  const { configResult, pluginStorageRoot, workingDirectory } = await resolvePluginContext(options);
  const knownIds = new Set(loadKnownMarketplacesSync(pluginStorageRoot).map(({ id }) => id));
  if (DEFAULT_PLUGIN_MARKETPLACES.some(({ id }) => !knownIds.has(id))) {
    // Only writes the default marketplace on its first registration miss, re-read inside the lock; ordinary browsing of an existing catalog does not wait for downloads.
    await withPluginStorageLock(
      pluginStorageRoot,
      async () => ensureDefaultPluginMarketplaces(pluginStorageRoot),
      options.pluginStorageLock,
      options.abortSignal ?? options.pluginPreparation?.signal,
    );
  }
  const outcome = await resolveSparkPlugins({
    ...options,
    configResult,
    pluginStorageRoot,
  });
  const known = loadKnownMarketplacesSync(pluginStorageRoot);
  const effectiveMarketplaces = resolveEffectiveMarketplaceRecords({
    configResult,
    known,
    workingDirectory,
  });
  const marketplaceDeclarationDiagnostics = resolveMarketplaceDeclarationDiagnostics({
    configResult,
    known,
    workingDirectory,
  });
  const installed = listInstalledPluginRecords(pluginStorageRoot);
  const installedIds = new Set(installed.map((record) => record.id));

  // Each marketplace manifest is read only once: entries (catalog entries) and featured (curation list) are taken together.
  // The built-in and CDN shards of the official marketplace are already merged at the adapter layer into the single canonical manifest.
  const catalogs: Array<{
    summary: SparkMarketplaceSummaryData;
    entries: PluginMarketplaceEntry[];
  }> = [];
  for (const { record, useCachedManifest } of effectiveMarketplaces) {
    // Marketplace source only comes from User/Host config. Only when the target Host has already materialized the same source
    // via explicit refresh/install is the Host cache read; the same id with a different source must fail closed, avoiding
    // a different Host or an old config misusing the wrong global marketplace snapshot.
    const manifest = useCachedManifest
      ? loadMarketplaceManifestSync(pluginStorageRoot, record.id)
      : null;
    catalogs.push({
      summary: toMarketplaceSummaryData(
        record,
        manifest?.featured,
        countVisibleMarketplacePlugins(record.id, manifest?.plugins),
      ),
      entries: manifest?.plugins ?? [],
    });
  }

  // While walking the marketplace catalog, record the latest "version pin" of each plugin id for update detection.

  // An entry may carry only version, only sha, or both, so collect both the version and sha
  // axes; comparePluginUpdate decides which axis to compare against the installed record.
  const latestPinByPluginId = new Map<string, { version?: string; sha?: string }>();
  // Also collect store info of catalog entries by id, for installed plugins to join (shared by details/icon strips/management views).
  const listingByPluginId = new Map<string, PluginStoreListing>();
  const extensionSummaryByPluginId = new Map<string, PluginExtensionSummary>();
  const availablePlugins = catalogs.flatMap((catalog) =>
    catalog.entries.map((entry) => {
      const data = toAvailablePluginData(entry, catalog.summary.id, installedIds);
      latestPinByPluginId.set(data.id, {
        ...(entry.version ? { version: entry.version } : {}),
        ...(readPluginSourceIdentityPin(entry.source)
          ? { sha: readPluginSourceIdentityPin(entry.source) }
          : {}),
      });
      if (entry.listing) listingByPluginId.set(data.id, entry.listing);
      if (data.extensionSummary) extensionSummaryByPluginId.set(data.id, data.extensionSummary);
      return data;
    }),
  );
  const loadedById = new Map(outcome.plugins.map((plugin) => [plugin.id, plugin]));

  // Suppressed (uninstalled) builtin (official) plugins can be restored with one click: from OFFICIAL_PLUGIN_DEFINITIONS,
  // pick ids falling in the suppressedBuiltins set and map them into the available form for the UI "restore" entry.
  // The full Catalog/cache is still kept; restorable is only a projection of the Runtime suppression state, with store info taken directly from the definition listing seed.
  const suppressed = new Set(configResult.config.plugins.suppressedBuiltins);
  const restorableBuiltins: SparkAvailablePluginData[] = OFFICIAL_PLUGIN_DEFINITIONS.filter(
    (def) =>
      suppressed.has(`${def.name}@${SPARK_OFFICIAL_PLUGIN_MARKETPLACE}`) &&
      // The restore entry of computer-use needs the internal feature on (same criterion as restoreBuiltinPluginCore).
      (def.name !== "computer-use" || isSparkCuaInternalFeatureEnabled(options.env ?? process.env)),
  ).map((def) => {
    const listing = def.listing
      ? parseEntryStoreListing({ name: def.name, ...def.listing })
      : undefined;
    return {
      id: `${def.name}@${SPARK_OFFICIAL_PLUGIN_MARKETPLACE}`,
      name: def.name,
      marketplace: SPARK_OFFICIAL_PLUGIN_MARKETPLACE,
      version: def.version,
      installed: false,
      // Bugfix: a restorable entry carrying only listing lost "ui", dropping an uninstalled document plugin from "UI plugins" into category grouping.
      ...(def.componentTypes ? { componentTypes: [...def.componentTypes] } : {}),
      ...(listing ? { listing } : {}),
    };
  });

  return {
    marketplaces: catalogs.map((catalog) => catalog.summary),
    availablePlugins,
    installedPlugins: installed.map((record) => {
      const enabled = configResult.config.plugins.enabledPlugins[record.id] ?? false;
      const data = toInstalledPluginData(record, enabled, loadedById.get(record.id));
      const pin = latestPinByPluginId.get(record.id);
      const installedSha = readPluginSourceIdentityPin(record.source);
      const updateStatus = comparePluginUpdate({
        installedVersion: data.version,
        installedSha,
        latestVersion: pin?.version,
        latestSha: pin?.sha,
      });
      // latestVersion display: prefer the manifest version; otherwise use the latest sha (short 7 chars) so the UI has a readable hint.
      const latestLabel = pin?.version ?? (pin?.sha ? pin.sha.slice(0, 7) : undefined);
      const listing = listingByPluginId.get(record.id);
      const extensionSummary = extensionSummaryByPluginId.get(record.id);
      return {
        ...data,
        updateStatus,
        ...(latestLabel ? { latestVersion: latestLabel } : {}),
        ...(listing ? { listing } : {}),
        ...(extensionSummary ? { extensionSummary } : {}),
      };
    }),
    restorableBuiltins,
    diagnostics: [
      ...outcome.diagnostics,
      ...marketplaceDeclarationDiagnostics,
      ...known.flatMap((record): PluginLoadOutcome["diagnostics"] =>
        record.lastRefreshFailure
          ? [
              {
                code: record.lastRefreshFailure.code,
                message: record.lastRefreshFailure.message,
                pluginId: record.id,
                severity: "error",
              },
            ]
          : [],
      ),
    ],
  };
}

export function enrichCachedClaudeMarketplaceIconsForOverview(
  options: ResolveSparkPluginsOptions = {},
): void {
  const configResult = options.configResult ?? createConfig(options);
  const pluginStorageRoot =
    options.pluginStorageRoot ??
    getPluginStorageRoot(getCliStorageRoot(resolvePath(configResult.config.storage.dir)));
  // The icon is an optional display enhancement: the overview does not wait for the network; only the write-back phase enters the storage lock.
  void enrichCachedClaudeMarketplaceIcons(pluginStorageRoot, (write) =>
    withPluginStorageLock(pluginStorageRoot, write),
  );
}

export async function listSparkPlugins(
  options: ListSparkPluginsOptions = {},
): Promise<PluginLoadOutcome> {
  const outcome = await resolveSparkPlugins(options);
  const { pluginStorageRoot } = await resolvePluginContext(options);
  return {
    ...outcome,
    // The user-visible name must be resolved from the marketplace listing; it is passed to the CLI by full id here,
    // without mixing display metadata into the adapter runtime PluginMetadata, and without guessing by bare name.
    pluginListingsById: loadPluginListingsById(pluginStorageRoot),
  };
}

function loadPluginListingsById(storageRoot: string): Record<string, PluginStoreListing> {
  const listings = new Map<string, PluginStoreListing>();

  // Without a marketplace snapshot, the bundled official definition is still the safe fallback for builtin plugin listing.
  for (const definition of OFFICIAL_PLUGIN_DEFINITIONS) {
    if (!definition.listing) continue;
    const listing = parseEntryStoreListing({ name: definition.name, ...definition.listing });
    if (listing) {
      listings.set(`${definition.name}@${SPARK_OFFICIAL_PLUGIN_MARKETPLACE}`, listing);
    }
  }

  // Catalog entries are associated by full `${name}@${marketplace}`; same-named plugins do not overwrite each other.
  for (const marketplace of loadKnownMarketplacesSync(storageRoot)) {
    const manifest = loadMarketplaceManifestSync(storageRoot, marketplace.id);
    for (const entry of manifest?.plugins ?? []) {
      if (entry.listing) listings.set(`${entry.name}@${marketplace.id}`, entry.listing);
    }
  }

  return Object.fromEntries(listings);
}

export const setSparkPluginEnabled = pluginMutation(setSparkPluginEnabledLocked);
async function setSparkPluginEnabledLocked(
  options: SetSparkPluginEnabledOptions,
): Promise<SetSparkPluginEnabledResult> {
  const workingDirectory = resolve(options.workingDirectory ?? process.cwd());
  const configResult =
    options.configResult ??
    (await createConfigWithPluginMigrations({
      env: options.env,
      projectConfigPath: options.projectConfigPath,
      workingDirectory,
      skipUserConfig: options.skipUserConfig,
      userConfigPath: options.userConfigPath,
    }));
  const outcome = await resolveSparkPlugins({
    ...options,
    configResult,
    workingDirectory,
  });
  const plugin = resolvePluginSelector(options.plugin, outcome.plugins);
  const patch = await updatePluginEnabledInFileConfig(
    resolvePluginConfigPath(options, configResult, workingDirectory),
    plugin.id,
    options.enabled,
  );
  if (options.scope === "workspace") {
    // #41d (R635): when the user toggles a plugin switch for this workspace on the settings page, write/revoke the user-domain consent record in sync;
    // without this record, enablement appearing only in the project file does not take effect (as with a cloned repo).
    await setWorkspacePluginEnableConsent({
      workingDirectory,
      workspaceIdentity: options.workspaceIdentity,
      env: options.env,
      pluginId: plugin.id,
      consented: options.enabled,
      userConfigPath: configResult.sources.user.path,
    });
  }

  return {
    enabled: patch.enabled,
    path: patch.path,
    plugin: {
      ...plugin,
      enabled: patch.enabled,
    },
  };
}

export const addSparkPluginMarketplace = pluginMutation(addSparkPluginMarketplaceLocked);
async function addSparkPluginMarketplaceLocked(
  options: AddSparkMarketplaceOptions,
): Promise<SparkMarketplaceSummaryData> {
  const { pluginStorageRoot } = await resolvePluginContext(options);
  const source = applySparsePaths(
    await parseMarketplaceSourceInput(options.source),
    options.sparsePaths,
  );
  if (options.dryRun === true) {
    return {
      id: "dry-run",
      name: "dry-run",
      source: source as unknown as Record<string, unknown>,
      pluginCount: 0,
      isOfficial: false,
    };
  }
  const record = await addMarketplace({
    signal: options.abortSignal,
    source,
    storageRoot: pluginStorageRoot,
  });
  return toMarketplaceSummaryData(record);
}

export const removeSparkPluginMarketplace = pluginMutation(removeSparkPluginMarketplaceLocked);
async function removeSparkPluginMarketplaceLocked(
  options: RemoveSparkMarketplaceOptions,
): Promise<void> {
  const { pluginStorageRoot } = await resolvePluginContext(options);
  await removeMarketplace({
    marketplace: options.marketplace,
    storageRoot: pluginStorageRoot,
  });
}

const updateMarketplaceWithLock = pluginMutation(updateSparkPluginMarketplaceLocked);
export async function updateSparkPluginMarketplace(
  options: UpdateSparkMarketplaceOptions,
): Promise<SparkMarketplaceUpdateData> {
  try {
    return await updateMarketplaceWithLock(options);
  } catch (error) {
    // The refresh interface returns cancellation via diagnostics; the lock admission check may run before marketplace init, and must not be changed to throwing or writing the default directory for that.
    if (!options.abortSignal?.aborted || options.abortSignal.reason !== error) throw error;
    return {
      marketplaces: [],
      diagnostics: [toMarketplaceRefreshDiagnostic(error, options.marketplace)],
    };
  }
}
async function updateSparkPluginMarketplaceLocked(
  options: UpdateSparkMarketplaceOptions,
): Promise<SparkMarketplaceUpdateData> {
  const { configResult, pluginStorageRoot, workingDirectory } = await resolvePluginContext(options);
  await ensureDefaultPluginMarketplaces(pluginStorageRoot);
  const declared = resolveDeclaredMarketplaceSources({
    configResult,
  });
  const known = loadKnownMarketplacesSync(pluginStorageRoot);
  const knownById = new Map(known.map((record) => [record.id, record]));
  const targetIds = resolveMarketplaceRefreshTargetIds({
    declaredIds: declared.keys(),
    knownIds: knownById.keys(),
    marketplace: options.marketplace,
  });
  if (
    options.marketplace &&
    !knownById.has(options.marketplace) &&
    !declared.has(options.marketplace)
  ) {
    throw new Error(`Marketplace not found: ${options.marketplace}`);
  }

  const updated: KnownMarketplaceRecord[] = [];
  const declarationDiagnostics: PluginLoadOutcome["diagnostics"] = [];
  for (const marketplaceId of targetIds) {
    const declarationSource = declared.get(marketplaceId);
    const knownRecord = knownById.get(marketplaceId);
    if (
      options.marketplace &&
      declarationSource &&
      knownRecord &&
      !isDeepStrictEqual(knownRecord.source, declarationSource)
    ) {
      declarationDiagnostics.push(createMarketplaceSourceRepointDiagnostic(marketplaceId));
      continue;
    }
    if (declarationSource && !knownRecord) {
      try {
        updated.push(
          await addMarketplace({
            expectedId: marketplaceId,
            signal: options.abortSignal,
            source: declarationSource,
            storageRoot: pluginStorageRoot,
          }),
        );
      } catch (error) {
        declarationDiagnostics.push(toMarketplaceRefreshDiagnostic(error, marketplaceId));
      }
      continue;
    }
    updated.push(
      ...(await updateMarketplace({
        marketplace: marketplaceId,
        signal: options.abortSignal,
        storageRoot: pluginStorageRoot,
      })),
    );
  }

  // The map callback only takes the first argument: the second parameter of toMarketplaceSummaryData is featured, which must not receive the map index.
  const records = loadKnownMarketplacesSync(pluginStorageRoot);
  const selectedFailures = records.flatMap((record): PluginLoadOutcome["diagnostics"] => {
    if (options.marketplace && record.id !== options.marketplace) return [];
    if (!record.lastRefreshFailure) return [];
    return [
      {
        code: record.lastRefreshFailure.code,
        message: record.lastRefreshFailure.message,
        pluginId: record.id,
        severity: "error",
      },
    ];
  });
  return {
    marketplaces: updated.map((record) => toMarketplaceSummaryData(record)),
    diagnostics: [...declarationDiagnostics, ...selectedFailures],
  };
}

export const installSparkMarketplacePlugin = pluginMutation(installSparkMarketplacePluginLocked);
async function installSparkMarketplacePluginLocked(
  options: InstallSparkMarketplacePluginOptions,
): Promise<SparkPluginInstallData> {
  const { configResult, pluginStorageRoot, workingDirectory } = await resolvePluginContext(options);
  await ensureDefaultPluginMarketplaces(pluginStorageRoot);
  if (options.dryRun === true) {
    const declarationSource = resolveDeclaredMarketplaceSources({
      configResult,
    }).get(options.marketplace);
    const known = loadKnownMarketplacesSync(pluginStorageRoot).find(
      (record) => record.id === options.marketplace,
    );
    if (declarationSource && known && !isDeepStrictEqual(known.source, declarationSource)) {
      return {
        dependencyClosure: [],
        installedPlugins: [],
        diagnostics: [createMarketplaceSourceRepointDiagnostic(options.marketplace)],
      };
    }
    if (
      declarationSource &&
      (!known || !loadMarketplaceManifestSync(pluginStorageRoot, options.marketplace))
    ) {
      return {
        dependencyClosure: [],
        installedPlugins: [],
        diagnostics: (
          await validateMarketplaceSource({
            expectedId: options.marketplace,
            pluginName: options.pluginName,
            signal: options.abortSignal,
            source: declarationSource,
            storageRoot: pluginStorageRoot,
          })
        ).map(toPluginDiagnostic),
      };
    }
    return {
      dependencyClosure: [],
      installedPlugins: [],
      diagnostics: (
        await validateMarketplacePlugin({
          marketplace: options.marketplace,
          name: options.pluginName,
          storageRoot: pluginStorageRoot,
        })
      ).map(toPluginDiagnostic),
    };
  }
  const pluginId = `${options.pluginName}@${options.marketplace}`;
  const bundledEntry = loadMarketplaceManifestSync(
    pluginStorageRoot,
    options.marketplace,
  )?.plugins.find((entry) => entry.name === options.pluginName);
  const isSuppressedBundledOfficial =
    isSparkOfficialMarketplaceId(options.marketplace) &&
    configResult.config.plugins.suppressedBuiltins.includes(pluginId) &&
    (bundledEntry?.source === "filesystem" || bundledEntry?.source === "sea");
  if (isSuppressedBundledOfficial) {
    // The filesystem/SEA entry of a builtin plugin is only a Catalog pointer, not an ordinary Marketplace source.
    // Direct install must reuse restore, avoiding writing the same official cache into installed_plugins.json,
    // otherwise uninstall/update would misjudge builtin assets as a user install and break restore semantics.
    // Install and restore belong to the same lock-holding operation; reuse the core without re-acquiring the file lock.
    await restoreBuiltinPluginCore({ ...options, configResult, pluginId });
    const fresh = await resolvePluginContext({ ...options, configResult: undefined });
    const outcome = await resolveSparkPlugins({
      ...options,
      configResult: fresh.configResult,
      pluginStorageRoot: fresh.pluginStorageRoot,
    });
    const restored = outcome.plugins.find((plugin) => plugin.id === pluginId);
    if (!restored) {
      return {
        dependencyClosure: [],
        installedPlugins: [],
        diagnostics: [
          toPluginDiagnostic({
            code: "plugin_not_found",
            message: `Bundled plugin could not be restored: ${pluginId}`,
            pluginId,
            severity: "error",
          }),
        ],
      };
    }
    const now = new Date().toISOString();
    return {
      dependencyClosure: [pluginId],
      installedPlugins: [
        toInstalledPluginData(
          {
            id: restored.id,
            name: restored.name,
            marketplace: restored.marketplace,
            version: restored.version ?? "",
            installPath: restored.rootPath,
            installedAt: now,
            updatedAt: now,
            scope: "user",
          },
          restored.enabled,
          restored,
        ),
      ],
      diagnostics: [],
    };
  }
  let installed: Awaited<ReturnType<typeof installMarketplacePlugin>>;
  try {
    await materializeDeclaredMarketplaceForExplicitAction({
      configResult,
      marketplaceId: options.marketplace,
      pluginStorageRoot,
      abortSignal: options.abortSignal,
      workingDirectory,
    });
    installed = await installMarketplacePlugin({
      signal: options.abortSignal,
      marketplace: options.marketplace,
      name: options.pluginName,
      // package/cache/installed record is the User inventory of the target Host;
      // the Workspace scope of the old protocol is kept only for compatibility and must not change the semantics of Marketplace default-enable writing User config.
      // An installed record has no workspace identity and must not participate in Workspace config ownership.
      scope: "user",
      storageRoot: pluginStorageRoot,
    });
  } catch (error) {
    return {
      dependencyClosure: [],
      installedPlugins: [],
      diagnostics: [
        toMarketplaceInstallDiagnostic(error, `${options.pluginName}@${options.marketplace}`),
      ],
    };
  }
  if (isSparkOfficialMarketplaceId(options.marketplace)) {
    // The official marketplace reuses the id space of builtin plugins. If a same-named CDN plugin gets reinstalled,
    // clear the historical builtin suppression, otherwise the Runtime still misjudges the owned install as suppressed.
    for (const record of installed.installed) {
      await removeSuppressedBuiltinInFileConfig(configResult.sources.user.path, record.id);
    }
  }
  // Marketplace only manages the Host User inventory; even when an old-protocol caller passes workspace scope,
  // install-means-default-enable must write User config, never turning a Marketplace action into a Workspace override.
  // Only applies to ids not yet explicitly declared in user config (explicit choices like reinstall-after-disable are not overridden).
  const { enabledIds } = await enablePluginsByDefaultInFileConfig(
    configResult.sources.user.path,
    installed.installed.map((record) => record.id),
  );
  const enabledIdSet = new Set(enabledIds);
  // Ids with existing explicit config keep their current enabled state; ids newly default-enabled this time are marked true.
  const enabledById = (id: string): boolean =>
    enabledIdSet.has(id) || (configResult.config.plugins.enabledPlugins[id] ?? false);
  return {
    dependencyClosure: installed.closure,
    installedPlugins: installed.installed.map((record) =>
      toInstalledPluginData(record, enabledById(record.id)),
    ),
    diagnostics: [],
  };
}

export const uninstallSparkMarketplacePlugin = pluginMutation(
  async (
    options: UninstallSparkMarketplacePluginOptions,
  ): Promise<SparkInstalledPluginData | null> => {
    const { configResult, pluginSecretsPath, pluginStorageRoot, workingDirectory } =
      await resolvePluginContext(options);
    const pluginId = resolvePluginIdForMutation(options);

    // The official CDN marketplace shares the official-marketplace id space with builtin plugins, and its cache
    // also lives under the official cache. Looking at runtime source="official" first would misjudge a CDN plugin already
    // recorded in installed_plugins.json as builtin, writing only suppression without deleting the install record,
    // leaving the UI forever installed and uninstallable. The persisted install record is the authoritative evidence of marketplace ownership
    // and must take precedence over runtime source classification; also clear any leftover wrong suppression so the state self-heals.
    const installedRecord = listInstalledPluginRecords(pluginStorageRoot).find(
      (record) => record.id === pluginId,
    );
    if (installedRecord) {
      const removed = await uninstallMarketplacePlugin({
        pluginId,
        // Uninstall semantics is thorough removal: unless the caller explicitly passes removeCache=false, the cache and data directories go too.
        removeCache: options.removeCache ?? true,
        keepData: options.keepData,
        storageRoot: pluginStorageRoot,
      });
      if (!removed) return null;
      await removePluginFromFileConfig(configResult.sources.user.path, removed.id);
      await removeSuppressedBuiltinInFileConfig(configResult.sources.user.path, removed.id);
      // Uninstall is thorough cleanup: entries of user and all workspaces in the private file are deleted together.
      await removeStoredPluginSecrets(pluginSecretsPath, removed.id, "all");
      return toInstalledPluginData(removed, false);
    }

    // Builtin (official) plugins are not in installed_plugins.json, so they cannot take the marketplace uninstall path.
    // Uninstall only changes the Runtime suppression state and cleans user data/config; the Catalog and the immutable cache must stay,
    // so the details page can still read components offline, and restore does not depend on re-downloading or reconstructing the directory.
    const outcome = await resolveSparkPlugins({
      ...options,
      configResult,
      pluginStorageRoot,
      workingDirectory,
    });
    const builtin = outcome.plugins.find(
      (plugin) => plugin.id === pluginId && plugin.source === "official",
    );
    if (builtin) {
      await addSuppressedBuiltinInFileConfig(configResult.sources.user.path, pluginId);
      // First clear enabledPlugins[id] and options[id] in user config, then delete the directory: the suppression marker is already
      // the single source of truth (written via atomic temp+rename); even if the later deletion throws, the next resolve skips it and backfills the cache
      // deletion; putting config cleanup before deletion guarantees restore-starts-from-a-clean-state even when deletion fails midway.
      await removePluginFromFileConfig(configResult.sources.user.path, pluginId);
      await removeStoredPluginSecrets(pluginSecretsPath, pluginId, "all");
      // The official cache is not deleted: it is, like the Marketplace Catalog, a read-only asset needed for details/restore.
      if (options.keepData !== true) {
        await rm(getPluginDataDir(pluginStorageRoot, pluginId), { force: true, recursive: true });
      }
      const now = new Date().toISOString();
      return toInstalledPluginData(
        {
          id: builtin.id,
          name: builtin.name,
          marketplace: builtin.marketplace,
          version: builtin.version ?? "",
          installPath: builtin.rootPath,
          installedAt: now,
          updatedAt: now,
          scope: "user",
        },
        false,
      );
    }

    return null;
  },
);

/**
 * `spark plugins update <plugin>`: first refresh the owning marketplace catalog, then reinstall by the same entry.
 * cacheMarketplacePlugin overwrites an existing install record in place and keeps installedAt; enabled state only fills
 * defaults for ids not yet explicitly declared in user config, so an update does not change the switches the user has already chosen.
 */
export const updateSparkMarketplacePlugin = pluginMutation(updateSparkMarketplacePluginLocked);
async function updateSparkMarketplacePluginLocked(
  options: UpdateSparkMarketplacePluginOptions,
): Promise<SparkPluginUpdateData> {
  const { pluginStorageRoot } = await resolvePluginContext(options);
  const record = listInstalledPluginRecords(pluginStorageRoot).find(
    (installed) => installed.id === options.pluginId,
  );
  if (!record) throw new Error(`Plugin not installed: ${options.pluginId}`);
  const refreshed = await updateSparkPluginMarketplace({
    ...options,
    marketplace: record.marketplace,
  });
  const refreshErrors = refreshed.diagnostics.filter((item) => item.severity === "error");
  if (refreshErrors.length > 0) {
    return {
      dependencyClosure: [],
      installedPlugins: [],
      diagnostics: refreshErrors,
      previousVersion: record.version,
    };
  }
  const installed = await installSparkMarketplacePlugin({
    ...options,
    marketplace: record.marketplace,
    pluginName: record.name,
    scope: record.scope,
  });
  return { ...installed, previousVersion: record.version };
}

/** `spark plugins validate <path>`: read-only validation of a local plugin directory or a marketplace directory. */
export async function validateSparkPluginPath(
  options: ValidateSparkPluginPathOptions,
): Promise<PluginLoadOutcome["diagnostics"]> {
  const { pluginStorageRoot } = await resolvePluginContext(options);
  return (
    await validateLocalPluginPath({
      path: options.path,
      signal: options.abortSignal,
      storageRoot: pluginStorageRoot,
    })
  ).map(toPluginDiagnostic);
}

function applySparsePaths(
  source: MarketplaceSource,
  sparsePaths: string[] | undefined,
): MarketplaceSource {
  const paths = (sparsePaths ?? []).map((item) => item.trim()).filter((item) => item.length > 0);
  if (paths.length === 0) return source;
  if (source.source !== "git" && source.source !== "github") {
    throw new Error("--sparse only applies to git or GitHub marketplace sources");
  }
  return { ...source, sparsePaths: paths };
}

/**
 * The lock-free core of restoring a suppressed (uninstalled) builtin (official) plugin.
 *
 * The caller may already hold the storage lock of the same storageRoot (like the protocol install handler),
 * so the core must not acquire the promise-chain lock again; the public entry provides the lock protection.
 */
async function restoreBuiltinPluginCore(options: RestoreBuiltinPluginOptions): Promise<void> {
  const zcodeCuaPluginId = SPARK_CUA_OFFICIAL_PLUGIN_ID;
  if (
    options.pluginId === zcodeCuaPluginId &&
    !isSparkCuaInternalFeatureEnabled(options.env ?? process.env)
  ) {
    // Although the overview hides the restore entry, protocol calls can still bypass the UI and write user config.
    // With the feature switch off, fail before writing to disk, ensuring both user config and the plugin cache stay zero-trace.
    throw new Error("computer-use built-in plugin requires SPARK_CUA_PRODUCT_HELPER to be enabled");
  }
  const { configResult, pluginStorageRoot } = await resolvePluginContext(options);
  // Config must not change before preparation cancels or fails; seed does not filter by suppression state; commit the restore after success.
  options.pluginPreparation?.signal.throwIfAborted();
  options.pluginPreparation?.invalidate();
  await resolveOfficialPluginRoots({
    preparation: options.pluginPreparation,
    storageRoot: pluginStorageRoot,
  });
  options.pluginPreparation?.signal.throwIfAborted();
  await removeSuppressedBuiltinInFileConfig(configResult.sources.user.path, options.pluginId);
}

export const restoreBuiltinPlugin = pluginMutation(restoreBuiltinPluginCore);

export const configureSparkPlugin = pluginMutation(configureSparkPluginLocked);
async function configureSparkPluginLocked(options: ConfigureSparkPluginOptions): Promise<void> {
  const normalizedOptions = normalizePluginOptions(options.options);
  const clearOptionKeys = normalizePluginOptionKeys(options.clearOptionKeys);
  const { configResult, pluginSecretsPath, pluginStorageRoot, workingDirectory } =
    await resolvePluginContext(options);
  const outcome = await resolveSparkPlugins({
    ...options,
    configResult,
    pluginStorageRoot,
    workingDirectory,
  });
  const plugin = resolvePluginSelector(options.pluginId, outcome.plugins);
  if (options.dryRun === true) return;
  await savePluginOptions({
    clearOptionKeys,
    configPath: resolvePluginConfigPath(options, configResult, workingDirectory),
    options: normalizedOptions,
    plugin,
    // Workspace config is fixed at <workingDirectory>/.spark/config.json, whose baseDir is the workingDirectory.
    scope:
      options.scope === "workspace"
        ? { kind: "workspace", root: workingDirectory }
        : { kind: "user" },
    secretsPath: pluginSecretsPath,
  });
}

/** Deletes the Plugin config keys of the given scope, making Workspace scope fall back to User. */
export const resetSparkPluginConfig = pluginMutation(resetSparkPluginConfigLocked);
async function resetSparkPluginConfigLocked(
  options: ResetSparkPluginConfigOptions,
): Promise<{ path: string; pluginId: string }> {
  const { configResult, pluginSecretsPath, workingDirectory } = await resolvePluginContext(options);
  const path = resolvePluginConfigPath(options, configResult, workingDirectory);
  if (options.scope === "workspace") {
    // "Restore inheritance" only deletes the Workspace enable override. options is an independent config dimension,
    // Workspace options/secret must not be wiped just because the user restored switch inheritance (the private file, same semantics, is kept).
    await removePluginEnabledFromFileConfig(path, options.pluginId);
  } else {
    await removePluginFromFileConfig(path, options.pluginId);
    await removeStoredPluginSecrets(pluginSecretsPath, options.pluginId, { kind: "user" });
  }
  return { path, pluginId: options.pluginId };
}

export const validateSparkPlugin = pluginMutation(validateSparkPluginLocked);
async function validateSparkPluginLocked(
  options: ValidateSparkPluginOptions,
): Promise<PluginLoadOutcome["diagnostics"]> {
  const { pluginStorageRoot } = await resolvePluginContext(options);
  await ensureDefaultPluginMarketplaces(pluginStorageRoot);
  if (options.source) {
    try {
      const source = await parseMarketplaceSourceInput(options.source);
      return (
        await validateMarketplaceSource({
          source,
          storageRoot: pluginStorageRoot,
        })
      ).map(toPluginDiagnostic);
    } catch (error) {
      return [
        {
          code: "plugin_marketplace_invalid",
          message: error instanceof Error ? error.message : String(error),
          severity: "error",
        },
      ];
    }
  }
  if (options.marketplace && options.pluginName) {
    try {
      await ensureMarketplaceManifestAvailable({
        marketplace: options.marketplace,
        storageRoot: pluginStorageRoot,
      });
    } catch (error) {
      return [
        {
          code: "plugin_marketplace_invalid",
          message: error instanceof Error ? error.message : String(error),
          pluginId: `${options.pluginName}@${options.marketplace}`,
          severity: "error",
        },
      ];
    }
    return (
      await validateMarketplacePlugin({
        marketplace: options.marketplace,
        name: options.pluginName,
        storageRoot: pluginStorageRoot,
      })
    ).map(toPluginDiagnostic);
  }
  return [];
}

export async function describeSparkPlugin(
  options: DescribeSparkPluginOptions,
): Promise<DescribeMarketplacePluginResult> {
  const { pluginStorageRoot } = await resolvePluginContext(options);
  // Default marketplace registration is done by ensureMarketplaceManifestAvailable inside the write lock; the known list is no longer written lock-free here.
  return await describeMarketplacePlugin({
    marketplace: options.marketplace,
    name: options.pluginName,
    storageRoot: pluginStorageRoot,
    withWriteLock: (write) =>
      withPluginStorageLock(
        pluginStorageRoot,
        write,
        options.pluginStorageLock,
        options.abortSignal,
      ),
  });
}

async function resolvePluginContext(options: ResolveSparkPluginsOptions): Promise<{
  configResult: ConfigResult;
  pluginSecretsPath: string;
  pluginStorageRoot: string;
  workingDirectory: string;
}> {
  const workingDirectory = resolve(options.workingDirectory ?? process.cwd());
  const configResult =
    options.configResult ??
    (await createConfigWithPluginMigrations({
      env: options.env,
      projectConfigPath: options.projectConfigPath,
      workingDirectory,
      skipUserConfig: options.skipUserConfig,
      userConfigPath: options.userConfigPath,
    }));
  const storageRoot = resolvePath(configResult.config.storage.dir);
  const pluginStorageRoot =
    options.pluginStorageRoot ?? getPluginStorageRoot(getCliStorageRoot(storageRoot));
  return {
    configResult,
    pluginSecretsPath: resolvePluginSecretsPath(pluginStorageRoot),
    pluginStorageRoot,
    workingDirectory,
  };
}

function resolveDeclaredMarketplaceSources(input: {
  configResult: ConfigResult;
}): Map<string, MarketplaceSource> {
  return new Map(
    Object.entries(input.configResult.config.plugins.extraKnownMarketplaces ?? {}).map(
      ([marketplaceId, declaration]) => {
        const baseDirectory = dirname(input.configResult.sources.plugins.paths.user);
        return [marketplaceId, resolveDeclaredMarketplaceSource(declaration.source, baseDirectory)];
      },
    ),
  );
}

function resolveDeclaredMarketplaceSource(
  source: ConfigResult["config"]["plugins"]["extraKnownMarketplaces"][string]["source"],
  baseDirectory: string,
): MarketplaceSource {
  // The relative path of a User Marketplace resolves against the directory of the User config; config reading does not touch the source,
  // only explicit refresh/install truly reads, copies or goes online.
  if (source.source === "file" || source.source === "directory") {
    return {
      ...source,
      path: isAbsolute(source.path) ? resolve(source.path) : resolve(baseDirectory, source.path),
    };
  }
  return source;
}

function resolveEffectiveMarketplaceRecords(input: {
  configResult: ConfigResult;
  known: KnownMarketplaceRecord[];
  workingDirectory: string;
}): Array<{ record: KnownMarketplaceRecord; useCachedManifest: boolean }> {
  const declared = resolveDeclaredMarketplaceSources(input);
  const knownIds = new Set(input.known.map((record) => record.id));
  const records = input.known.map((record) => {
    const declarationSource = declared.get(record.id);
    if (!declarationSource) return { record, useCachedManifest: true };
    if (isDeepStrictEqual(record.source, declarationSource)) {
      return { record, useCachedManifest: true };
    }
    // The official marketplace id is a Host-reserved identity. A Workspace declaring the same id with a different source
    // can only produce a diagnostic; it must not replace the official cache projection with an empty pluginCount=0 directory.
    if (isOfficialMarketplaceId(record.id)) {
      return { record, useCachedManifest: true };
    }
    return {
      record: createDeclaredMarketplaceRecord(record.id, declarationSource),
      useCachedManifest: false,
    };
  });
  for (const [marketplaceId, source] of declared) {
    if (knownIds.has(marketplaceId)) continue;
    if (isOfficialMarketplaceId(marketplaceId)) continue;
    records.push({
      record: createDeclaredMarketplaceRecord(marketplaceId, source),
      useCachedManifest: false,
    });
  }
  return records;
}

function resolveMarketplaceDeclarationDiagnostics(input: {
  configResult: ConfigResult;
  known: KnownMarketplaceRecord[];
  workingDirectory: string;
}): PluginLoadOutcome["diagnostics"] {
  const declared = resolveDeclaredMarketplaceSources(input);
  const knownById = new Map(input.known.map((record) => [record.id, record]));
  return [...declared.entries()].flatMap(([marketplaceId, source]) => {
    if (!isOfficialMarketplaceId(marketplaceId)) return [];
    const known = knownById.get(marketplaceId);
    if (known && isDeepStrictEqual(known.source, source)) return [];
    return [createReservedMarketplaceDeclarationDiagnostic(marketplaceId)];
  });
}

function createDeclaredMarketplaceRecord(
  marketplaceId: string,
  source: MarketplaceSource,
): KnownMarketplaceRecord {
  return {
    id: marketplaceId,
    source,
    name: marketplaceId,
    addedAt: "",
    pluginCount: 0,
  };
}

async function materializeDeclaredMarketplaceForExplicitAction(input: {
  abortSignal?: AbortSignal;
  configResult: ConfigResult;
  marketplaceId: string;
  pluginStorageRoot: string;
  workingDirectory: string;
}): Promise<void> {
  const source = resolveDeclaredMarketplaceSources(input).get(input.marketplaceId);
  if (!source) return;
  const known = loadKnownMarketplacesSync(input.pluginStorageRoot).find(
    (record) => record.id === input.marketplaceId,
  );
  if (known && !isDeepStrictEqual(known.source, source)) {
    throw new MarketplaceSourceRepointError(
      createMarketplaceSourceRepointDiagnostic(input.marketplaceId).message,
    );
  }
  if (known && loadMarketplaceManifestSync(input.pluginStorageRoot, input.marketplaceId)) {
    return;
  }
  await addMarketplace({
    expectedId: input.marketplaceId,
    signal: input.abortSignal,
    source,
    storageRoot: input.pluginStorageRoot,
  });
}

function resolvePluginSelector(selector: string, plugins: PluginMetadata[]): PluginMetadata {
  const normalized = selector.trim();
  const exact = plugins.find((plugin) => plugin.id === normalized);
  if (exact) return exact;

  const nameMatches = plugins.filter((plugin) => plugin.name === normalized);
  if (nameMatches.length === 1 && nameMatches[0]) return nameMatches[0];
  if (nameMatches.length > 1) {
    throw new Error(`Plugin name is ambiguous, use full plugin id: ${normalized}`);
  }
  throw new Error(`Plugin not found: ${normalized}`);
}

function toMarketplaceSummaryData(
  record: KnownMarketplaceRecord,
  featured?: string[],
  pluginCount?: number,
): SparkMarketplaceSummaryData {
  return {
    id: record.id,
    name: record.name,
    source: record.source as unknown as Record<string, unknown>,
    ...(record.description ? { description: record.description } : {}),
    ...(record.lastUpdated ? { lastUpdated: record.lastUpdated } : {}),
    pluginCount: pluginCount ?? record.pluginCount,
    isOfficial: isOfficialMarketplaceId(record.id),
    ...(record.lastRefreshFailure
      ? {
          refreshFailure: {
            code: record.lastRefreshFailure.code,
            failedAt: record.lastRefreshFailure.failedAt,
            message: record.lastRefreshFailure.message,
          },
        }
      : {}),
    ...(featured && featured.length > 0 ? { featured } : {}),
  };
}

function toAvailablePluginData(
  entry: PluginMarketplaceEntry,
  marketplace: string,
  installedIds: ReadonlySet<string>,
): SparkAvailablePluginData {
  const id = `${entry.name}@${marketplace}`;
  // Read from the original entry: directories cached by old versions need no migration; the next overview reads them.
  const extensionSummary = parseEntryExtensionSummary(entry.raw);
  return {
    id,
    name: entry.name,
    marketplace,
    ...(entry.description ? { description: entry.description } : {}),
    ...(entry.version ? { version: entry.version } : {}),
    installed: installedIds.has(id),
    componentTypes: inferComponentTypes(entry.raw),
    ...(entry.listing ? { listing: entry.listing } : {}),
    ...(extensionSummary ? { extensionSummary } : {}),
  };
}

function toInstalledPluginData(
  record: InstalledPluginRecord,
  enabled: boolean,
  loaded?: PluginMetadata,
): SparkInstalledPluginData {
  return {
    id: record.id,
    name: record.name,
    marketplace: record.marketplace,
    ...((loaded?.description ?? undefined) ? { description: loaded?.description } : {}),
    version: loaded?.version ?? record.version,
    enabled,
    scope: record.scope,
    installPath: record.installPath,
    installedAt: record.installedAt,
    componentTypes: loaded ? inferComponentTypesFromMetadata(loaded) : undefined,
    ...(loaded ? { hookDetails: loaded.hookDetails } : {}),
  };
}

/** Component types self-reported only by catalog entries (docs/plugins/plugin-publishing.md section 4.2). */
const CATALOG_CLAIMED_COMPONENT_TYPES = ["ui", "extension"] as const;

function inferComponentTypes(raw: Record<string, unknown>): string[] {
  const types: string[] = [];
  if ("agents" in raw) types.push("agent");
  if ("commands" in raw) types.push("command");
  if ("skills" in raw) types.push("skill");
  if ("hooks" in raw) types.push("hook");
  if ("mcpServers" in raw) types.push("mcp");
  if ("lspServers" in raw) types.push("lsp");
  // The ui / extension self-reported by the catalog is pre-install advertising; once installed, the actual manifest governs; the CLI only passes through, judging no compatibility.
  for (const claimed of CATALOG_CLAIMED_COMPONENT_TYPES) {
    if (Array.isArray(raw.componentTypes) && raw.componentTypes.includes(claimed)) {
      types.push(claimed);
    }
  }
  return types;
}

function inferComponentTypesFromMetadata(plugin: PluginMetadata): string[] {
  const types: string[] = [];
  // agent is enumerated by conventional directories and may not appear in the manifest; looking only at the manifest would under-report subagent capability in the installed list.
  if (plugin.components.some((group) => group.kind === "agent" && group.items.length > 0)) {
    types.push("agent");
  }
  if (plugin.commandRootCount > 0) types.push("command");
  if (plugin.skillRootCount > 0 || plugin.skillCount > 0) types.push("skill");
  if (plugin.declaredMcpServerNames.length > 0 || plugin.mcpServerNames.length > 0) {
    types.push("mcp");
  }
  if (plugin.hookDetails.length > 0) types.push("hook");
  if (plugin.uiSurfaces?.length) types.push("ui");
  return types;
}

function resolvePluginIdForMutation(options: UninstallSparkMarketplacePluginOptions): string {
  if (options.pluginId) return options.pluginId;
  if (options.pluginName && options.marketplace) {
    return `${options.pluginName}@${options.marketplace}`;
  }
  throw new Error("pluginId or pluginName + marketplace is required");
}

function normalizePluginOptions(
  options: Record<string, unknown>,
): Record<string, string | number | boolean> {
  const result: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(options)) {
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      result[key] = value;
    }
  }
  return result;
}

function normalizePluginOptionKeys(keys: string[] | undefined): string[] {
  return [...new Set((keys ?? []).map((key) => key.trim()).filter((key) => key.length > 0))];
}

function resolvePluginConfigPath(
  options: ResolveSparkPluginsOptions & { scope?: "user" | "workspace" },
  configResult: ConfigResult,
  workingDirectory: string,
): string {
  if (options.scope !== "workspace") {
    return configResult.sources.user.path;
  }

  // Workspace Plugin config always lands at `<workspace>/.spark/config.json`. A nested workspace
  // may discover both the repo-root and its own config; the read side prefers innermost; the write side must also lock the current
  // workspace, not the first outermost file from project discovery.
  const workspaceConfigPath = join(workingDirectory, ".spark", "config.json");
  const projectConfigPaths = [
    ...(options.projectConfigPath ? [options.projectConfigPath] : []),
    ...configResult.sources.project.paths,
  ];
  const existingWorkspaceConfig = projectConfigPaths.find(
    (path) =>
      normalizePluginConfigPathForComparison(path) ===
      normalizePluginConfigPathForComparison(workspaceConfigPath),
  );
  if (existingWorkspaceConfig) return existingWorkspaceConfig;
  return workspaceConfigPath;
}

export function isWorkspacePluginConfigPath(
  path: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform === "win32") {
    return (
      win32.basename(path).toLowerCase() === "config.json" &&
      win32.basename(win32.dirname(path)).toLowerCase() === ".spark"
    );
  }
  return basename(path) === "config.json" && basename(dirname(path)) === ".spark";
}

export function resolveMarketplaceRefreshTargetIds(input: {
  declaredIds: Iterable<string>;
  knownIds: Iterable<string>;
  marketplace?: string;
}): string[] {
  if (input.marketplace) return [input.marketplace];
  // refresh-all only refreshes already-materialized Host known records; project declarations must be materialized one by one explicitly,
  // avoiding one full refresh writing arbitrary Workspace declarations into global marketplace state.
  return [...new Set(input.knownIds)];
}

function createMarketplaceSourceRepointDiagnostic(
  marketplaceId: string,
): PluginLoadOutcome["diagnostics"][number] {
  return {
    code: "plugin_marketplace_invalid",
    message:
      `Workspace marketplace declaration "${marketplaceId}" conflicts with an existing Host source. ` +
      "Remove the existing marketplace or use a different marketplace id before materializing it.",
    pluginId: marketplaceId,
    severity: "error",
  };
}

function createReservedMarketplaceDeclarationDiagnostic(
  marketplaceId: string,
): PluginLoadOutcome["diagnostics"][number] {
  return {
    code: "plugin_marketplace_declaration_reserved",
    message:
      `Workspace marketplace declaration "${marketplaceId}" uses a reserved official id and was ignored. ` +
      "Use a different marketplace id for project declarations.",
    pluginId: marketplaceId,
    severity: "warning",
  };
}

class MarketplaceSourceRepointError extends Error {}

function toPluginDiagnostic(diagnostic: {
  code: string;
  message: string;
  pluginId?: string;
  severity: "warning" | "error";
}): PluginLoadOutcome["diagnostics"][number] {
  return {
    code: diagnostic.code as PluginLoadOutcome["diagnostics"][number]["code"],
    message: diagnostic.message,
    ...(diagnostic.pluginId ? { pluginId: diagnostic.pluginId } : {}),
    severity: diagnostic.severity,
  };
}

function toMarketplaceInstallDiagnostic(
  error: unknown,
  pluginId: string,
): PluginLoadOutcome["diagnostics"][number] {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof MarketplaceSourceRepointError) {
    return toPluginDiagnostic({
      code: "plugin_marketplace_invalid",
      message,
      pluginId,
      severity: "error",
    });
  }
  const sourceCode = getPluginSourceDiagnosticCode(error);
  if (sourceCode) {
    return toPluginDiagnostic({
      code: sourceCode,
      message,
      pluginId,
      severity: "error",
    });
  }
  if (message.startsWith("Plugin not found:")) {
    return toPluginDiagnostic({
      code: "plugin_not_found",
      message,
      pluginId,
      severity: "error",
    });
  }
  if (message.includes("Cross-marketplace dependency")) {
    return toPluginDiagnostic({
      code: "plugin_dependency_cross_marketplace",
      message,
      pluginId,
      severity: "error",
    });
  }
  if (message.includes("dependency cycle")) {
    return toPluginDiagnostic({
      code: "plugin_dependency_cycle",
      message,
      pluginId,
      severity: "error",
    });
  }
  if (
    message.includes("Dependency not found") ||
    message.includes("Marketplace not found for dependency")
  ) {
    return toPluginDiagnostic({
      code: "plugin_dependency_missing",
      message,
      pluginId,
      severity: "error",
    });
  }
  if (message.includes("source is recognized but not supported")) {
    return toPluginDiagnostic({
      code: "plugin_marketplace_source_unsupported",
      message,
      pluginId,
      severity: "error",
    });
  }
  return toPluginDiagnostic({
    code: "plugin_marketplace_invalid",
    message,
    pluginId,
    severity: "error",
  });
}

function toMarketplaceRefreshDiagnostic(
  error: unknown,
  marketplaceId?: string,
): PluginLoadOutcome["diagnostics"][number] {
  const message = error instanceof Error ? error.message : String(error);
  return toPluginDiagnostic({
    code: getPluginSourceDiagnosticCode(error) ?? "plugin_marketplace_invalid",
    message,
    pluginId: marketplaceId,
    severity: "error",
  });
}
