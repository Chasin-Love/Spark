import {
  pickPortablePluginOptions,
  type DataSyncImportItem,
  type DataSyncImportResult,
  type DataSyncImportResultItem,
  type DataSyncListResult,
  type PluginDataSyncPayload,
  type PluginOptionSyncValue,
  type IPlatformService,
  type RemoteTarget,
  type SparkPluginsInstallResult,
} from "@spark/shared";
import {
  withPluginTelemetry,
  type IDataSyncCategoryService,
  type IPluginManagementService,
  type IServiceAccessor,
} from "@spark/services";
import { reportAppTelemetryEvent } from "@/lib/appTelemetry.js";
import { logger } from "@/logger.js";
import {
  buildMarketplacePluginSyncItems,
  groupMirrorMarketplacePlugins,
  marketplacePluginKey,
  resolveMarketplaceSourcePlan,
  selectUserMarketplacePlugins,
  type UserMarketplacePlugin,
} from "@/data-sync/domain/marketplacePlugins.js";

/**
 * The marketplace plugin category (docs/remote/data-sync.md "Plugins · marketplace plugins").
 *
 * Plugin install depends on the Agent's add / install RPC, and is not put into the file-based service; here they are orchestrated into the shape of
 * IDataSyncCategoryService: export runs on the source side (read overview, export the mirror),
 * import runs on the target side (prepare source → install → enabled state / options). Both sides are built by their own services,
 * and direction depends only on which side the caller treats as source and which as target.
 */

/** The terminal state of a plugin after its import on the target side ends, used for per-plugin sync telemetry. */
export interface PluginSyncOutcome {
  pluginId: string;
  marketplace: string;
  result: DataSyncImportResultItem;
  durationMs: number;
}

/** Injected by the dialog during a push: an item entering / leaving the "stoppable" phase (remote add / install), and per-plugin result reporting. */
export interface DataSyncPushControl {
  setStoppable(key: string, stop: (() => void) | null): void;
  reportPluginSyncResult?(outcome: PluginSyncOutcome): void;
}

/** The error mark of an item after a per-row stop, shown by the dialog as "Stopped". */
export const DATA_SYNC_STOPPED_ERROR = "stopped";

function toPluginSyncTelemetryResult(item: DataSyncImportResultItem): string {
  if (item.status === "created" || item.status === "updated") return "success";
  if (item.status === "skipped") return "noop";
  if (item.error === DATA_SYNC_STOPPED_ERROR) return "cancelled";
  return "failure";
}

/**
 * Per-plugin sync terminal-state telemetry (docs/monitoring/plugin-lifecycle-telemetry.md).
 * Reason for the fix: when the old plugin sync dialog was deleted, the per-plugin "final sync result" report was deleted with it, with no replacement;
 * the underlying install / enable events with trigger=sync cannot express terminal states like post-install version verification or an options failure.
 * Only allowlisted fields are reported, with no raw errors or paths; a report failure does not affect the sync result.
 */
export function createPluginSyncResultReporter(
  platform: Pick<IPlatformService, "reportTelemetryEvent">,
  remoteKind: RemoteTarget["kind"] | undefined,
): (outcome: PluginSyncOutcome) => void {
  return ({ pluginId, marketplace, result, durationMs }) => {
    void reportAppTelemetryEvent(
      platform,
      {
        elementName: "plugin_lifecycle",
        eventRegion: "app",
        eventType: "result",
        eventExtraDetail: {
          schema_version: "1",
          action: "sync",
          trigger: "sync",
          scope: USER_SCOPE,
          plugin_id: pluginId,
          marketplace,
          client_kind: "desktop",
          workspace_kind: "remote",
          ...(remoteKind ? { remote_kind: remoteKind } : {}),
          result: toPluginSyncTelemetryResult(result),
          duration_ms: String(Math.max(0, Math.round(durationMs))),
        },
      },
      "DataSync",
    );
  };
}

type MarketplaceSourcePayload =
  | { kind: "official" }
  | { kind: "network"; input: string }
  | { kind: "mirror"; archive: Uint8Array }
  /** The source side cannot prepare (source type unsupported, mirror export failed); this affects only items that need the source prepared. */
  | { kind: "unavailable"; error: string };

export interface MarketplacePluginSyncPayload {
  items: Array<{
    key: string;
    pluginId: string;
    pluginName: string;
    marketplace: string;
    version?: string;
    enabled: boolean;
    /** Safe options filtered by the source side's own schema; the target side filters once more by its own schema. */
    options: Record<string, PluginOptionSyncValue>;
  }>;
  sources: Record<string, MarketplaceSourcePayload>;
}

/** The plugin category's combined payload: inline plugins go through pluginSyncService, marketplace plugins go through Agent orchestration. */
export interface PluginCategorySyncPayload {
  inline?: PluginDataSyncPayload;
  marketplace?: MarketplacePluginSyncPayload;
}

class DataSyncStoppedError extends Error {}

const USER_SCOPE = "user" as const;
let operationCounter = 0;

function createOperationId(key: string): string {
  operationCounter += 1;
  return `data-sync-plugin-${operationCounter}-${key.replace(/[^a-z0-9._-]+/giu, "-")}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatInstallError(result: SparkPluginsInstallResult, pluginId: string): string | null {
  const errors = result.diagnostics.filter((diagnostic) => diagnostic.severity !== "warning");
  if (errors.length === 0) return null;
  return errors
    .map((diagnostic) => `${diagnostic.pluginId ?? pluginId}: ${diagnostic.message}`)
    .join("; ");
}

function sameOptions(
  left: Readonly<Record<string, unknown>>,
  right: Readonly<Record<string, unknown>>,
): boolean {
  const entries = Object.entries(left);
  return (
    entries.length === Object.keys(right).length &&
    entries.every(([key, value]) => right[key] === value)
  );
}

/**
 * This side's User-scope plugin view. When data sync is opened from the settings page there is no project: both sides use that side's Host home
 * (systemService.info) as workspacePath, with no workspace identity, consistent with the settings page's remote User scope.
 */
async function readUserPlugins(services: IServiceAccessor) {
  const { homedir } = await services.systemService.info();
  const view = { workspacePath: homedir, configScope: USER_SCOPE };
  const [overview, list] = await Promise.all([
    services.pluginManagementService.getPluginsOverview(view),
    services.pluginManagementService.listPlugins(view),
  ]);
  return {
    homeDir: homedir,
    overview,
    plugins: selectUserMarketplacePlugins(overview, list.plugins),
  };
}

/** Mirror preflight for local-directory sources: plugins depending across marketplaces cannot be synced. A preflight failure does not block the list; at push time the mirror export reports it. */
async function inspectMirrorBlocked(
  services: IServiceAccessor,
  plugins: readonly UserMarketplacePlugin[],
): Promise<Set<string>> {
  const blocked = new Set<string>();
  await Promise.all(
    [...groupMirrorMarketplacePlugins(plugins)].map(async ([marketplaceId, group]) => {
      try {
        const inspection = await services.pluginSyncService.inspectMarketplaceSourceMirror({
          marketplaceId,
          pluginNames: group.plugins.map((plugin) => plugin.installed.name),
          source: group.source,
        });
        for (const name of Object.keys(inspection.blocked)) blocked.add(`${name}@${marketplaceId}`);
      } catch (error) {
        logger.warn("[DataSync] marketplace mirror pre-check failed", {
          marketplace: marketplaceId,
          error: errorMessage(error),
        });
      }
    }),
  );
  return blocked;
}

export function createMarketplacePluginDataSyncService(
  services: IServiceAccessor,
  control?: DataSyncPushControl,
): IDataSyncCategoryService<MarketplacePluginSyncPayload> {
  async function exportSources(
    selected: readonly UserMarketplacePlugin[],
    all: readonly UserMarketplacePlugin[],
    mirrorBlocked: ReadonlySet<string>,
  ): Promise<Record<string, MarketplaceSourcePayload>> {
    const sources: Record<string, MarketplaceSourcePayload> = {};
    const mirrorGroups = groupMirrorMarketplacePlugins(all);
    for (const plugin of selected) {
      const marketplace = plugin.marketplace;
      if (!marketplace || sources[marketplace.id]) continue;
      const plan = resolveMarketplaceSourcePlan(marketplace);
      if (plan.kind === "official" || plan.kind === "network") {
        sources[marketplace.id] = plan;
        continue;
      }
      if (plan.kind === "unsupported") {
        sources[marketplace.id] = { kind: "unavailable", error: "unsupported marketplace source" };
        continue;
      }
      // Mirror all mirrorable plugins of this marketplace installed on this machine: re-adding replaces the remote catalog,
      // and mirroring only the plugins selected this time would make plugins the remote mirrored earlier disappear from the catalog.
      const pluginNames = (mirrorGroups.get(marketplace.id)?.plugins ?? [])
        .filter((candidate) => !mirrorBlocked.has(candidate.installed.id))
        .map((candidate) => candidate.installed.name);
      try {
        const exported = await services.pluginSyncService.exportMarketplaceSourceArchive({
          marketplaceId: marketplace.id,
          pluginNames,
          source: plan.source,
        });
        sources[marketplace.id] = { kind: "mirror", archive: exported.archive };
      } catch (error) {
        sources[marketplace.id] = { kind: "unavailable", error: errorMessage(error) };
      }
    }
    return sources;
  }

  return {
    async listSyncItems(): Promise<DataSyncListResult> {
      const side = await readUserPlugins(services);
      const mirrorBlocked = await inspectMirrorBlocked(services, side.plugins);
      return {
        items: buildMarketplacePluginSyncItems({
          overview: side.overview,
          plugins: side.plugins,
          mirrorBlocked,
        }),
        homeDir: side.homeDir,
      };
    },

    // Compare by version only, without computing hashes.
    async getSyncContentHashes() {
      return { hashes: {} };
    },

    // The marketplace mirror is written to ~/.spark/plugins, install and config to ~/.spark/cli, the same directories as the inline plugin preflight.
    checkSyncWriteAccess: () => services.pluginSyncService.checkSyncWriteAccess(),

    async exportSyncItems({ keys }) {
      const side = await readUserPlugins(services);
      const byKey = new Map(
        side.plugins.map((plugin) => [marketplacePluginKey(plugin.installed.id), plugin]),
      );
      const selected = keys.flatMap((key) => {
        const plugin = byKey.get(key);
        return plugin ? [plugin] : [];
      });
      const mirrorBlocked = await inspectMirrorBlocked(services, side.plugins);
      return {
        items: selected.map(({ installed, info }) => ({
          key: marketplacePluginKey(installed.id),
          pluginId: installed.id,
          pluginName: installed.name,
          marketplace: installed.marketplace,
          ...(installed.version ? { version: installed.version } : {}),
          enabled: installed.enabled,
          options: pickPortablePluginOptions(info?.configuredOptions ?? {}, info?.userConfig ?? {}),
        })),
        sources: await exportSources(selected, side.plugins, mirrorBlocked),
      };
    },

    async importSyncItems({ payload, items }): Promise<DataSyncImportResult> {
      const management: IPluginManagementService = withPluginTelemetry(
        services.pluginManagementService,
        { trigger: "sync", client_kind: "desktop" },
      );
      const { homedir } = await services.systemService.info();
      const workspace = { workspacePath: homedir };
      const overview = await management.getPluginsOverview({
        ...workspace,
        configScope: USER_SCOPE,
      });
      const catalog = new Set(overview.availablePlugins.map((plugin) => plugin.id));
      const installedBefore = new Map(
        overview.installedPlugins.map((plugin) => [plugin.id, plugin]),
      );
      const payloadByKey = new Map(payload.items.map((item) => [item.key, item]));
      const preparedMarketplaces = new Set<string>();

      /** During the remote add / install this row can be "stopped": issue cancelPluginOperation, and the item ends immediately. */
      async function runStoppable<T>(key: string, run: (operationId: string) => Promise<T>) {
        const operationId = createOperationId(key);
        if (!control) return await run(operationId);
        let stop: () => void = () => undefined;
        const stopped = new Promise<never>((_, reject) => {
          stop = () => reject(new DataSyncStoppedError());
        });
        control.setStoppable(key, () => {
          logger.info("[DataSync] Stopping the marketplace plugin push", { key, operationId });
          void management.cancelPluginOperation({ operationId }).catch((error: unknown) =>
            logger.warn("[DataSync] Failed to cancel the plugin operation", {
              operationId,
              error: errorMessage(error),
            }),
          );
          stop();
        });
        try {
          return await Promise.race([run(operationId), stopped]);
        } finally {
          control.setStoppable(key, null);
        }
      }

      async function prepareSource(item: MarketplacePluginSyncPayload["items"][number]) {
        const source = payload.sources[item.marketplace];
        if (!source) throw new Error(`marketplace source is not available: ${item.marketplace}`);
        if (source.kind === "unavailable") throw new Error(source.error);
        if (source.kind === "official") return;
        let input = source.kind === "network" ? source.input : "";
        if (source.kind === "mirror") {
          input = (
            await services.pluginSyncService.importMarketplaceSourceArchive({
              archive: source.archive,
            })
          ).path;
        }
        await runStoppable(item.key, (operationId) =>
          management.addPluginMarketplace({ ...workspace, source: input, operationId }),
        );
      }

      async function syncOptions(item: MarketplacePluginSyncPayload["items"][number]) {
        if (Object.keys(item.options).length === 0) return;
        const list = await management.listPlugins({ ...workspace, configScope: USER_SCOPE });
        const plugin = list.plugins.find((candidate) => candidate.id === item.pluginId);
        if (!plugin) return;
        const portable = pickPortablePluginOptions(item.options, plugin.userConfig ?? {});
        if (Object.keys(portable).length === 0) return;
        const current = plugin.configuredOptions ?? {};
        const merged = { ...current, ...portable };
        if (sameOptions(current, merged)) return;
        await management.configurePlugin({
          ...workspace,
          pluginId: item.pluginId,
          options: merged,
          scope: USER_SCOPE,
        });
      }

      async function importItem(importItem: DataSyncImportItem): Promise<DataSyncImportResultItem> {
        const item = payloadByKey.get(importItem.key);
        if (!item)
          return { key: importItem.key, status: "failed", error: "missing export payload" };
        const update = importItem.mode === "overwrite";
        // When the target-side catalog does not have the plugin, prepare the source first (the remote has no such marketplace, or its catalog does not yet include it).
        if (!update && !catalog.has(item.pluginId) && !preparedMarketplaces.has(item.marketplace)) {
          await prepareSource(item);
          preparedMarketplaces.add(item.marketplace);
        }
        const result = await runStoppable(item.key, (operationId) =>
          management.installPlugin({
            ...workspace,
            marketplace: item.marketplace,
            pluginName: item.pluginName,
            operationId,
            scope: USER_SCOPE,
          }),
        );
        const installError = formatInstallError(result, item.pluginId);
        if (installError) throw new Error(installError);
        const installed = result.installedPlugins.find((plugin) => plugin.id === item.pluginId);
        if (!installed) throw new Error(`remote install did not return ${item.pluginId}`);
        if (update) {
          // An update keeps the remote's enabled state: a plugin with no explicit enable config is enabled by default after reinstall, and here it is changed back to the original value.
          // Reason for the fix: it used to check the version before restoring, and on a version mismatch it threw directly, so a plugin enabled by default was never changed back.
          // The reinstall has already happened, so the enabled state must be restored first whether or not the version matches.
          const before = installedBefore.get(item.pluginId);
          if (before && before.enabled !== installed.enabled) {
            await management.setPluginEnabled({
              ...workspace,
              pluginId: item.pluginId,
              enabled: before.enabled,
              scope: USER_SCOPE,
            });
          }
          // An update can only install the latest version from the remote source; after installing, verify the version, and fail if it differs from this machine.
          if (installed.version !== item.version) {
            throw new Error(
              `remote version after update is ${installed.version ?? "unknown"}, expected ${item.version ?? "unknown"}`,
            );
          }
          return { key: item.key, status: "updated" };
        }
        if (installed.enabled !== item.enabled) {
          await management.setPluginEnabled({
            ...workspace,
            pluginId: item.pluginId,
            enabled: item.enabled,
            scope: USER_SCOPE,
          });
        }
        await syncOptions(item);
        return { key: item.key, status: "created" };
      }

      const results: DataSyncImportResultItem[] = [];
      // Item by item serially, each item succeeding or failing on its own.
      for (const item of items) {
        const startedAt = Date.now();
        let result: DataSyncImportResultItem;
        try {
          result = await importItem(item);
        } catch (error) {
          result = {
            key: item.key,
            status: "failed",
            error:
              error instanceof DataSyncStoppedError ? DATA_SYNC_STOPPED_ERROR : errorMessage(error),
          };
        }
        results.push(result);
        const exported = payloadByKey.get(item.key);
        control?.reportPluginSyncResult?.({
          pluginId: exported?.pluginId ?? item.key,
          marketplace: exported?.marketplace ?? item.key.slice(item.key.lastIndexOf("@") + 1),
          result,
          durationMs: Date.now() - startedAt,
        });
      }
      return { results };
    },
  };
}

const INLINE_KEY_SUFFIX = "@inline";

function isInlineKey(key: string): boolean {
  return key.endsWith(INLINE_KEY_SUFFIX);
}

/** Plugin category = inline plugins (pluginSyncService) + marketplace plugins (Agent orchestration), dispatched by key suffix. */
export function createPluginCategoryDataSyncService(
  services: IServiceAccessor,
  control?: DataSyncPushControl,
): IDataSyncCategoryService<PluginCategorySyncPayload> {
  const inline = services.pluginSyncService;
  const marketplace = createMarketplacePluginDataSyncService(services, control);
  return {
    async listSyncItems() {
      const [inlineList, marketplaceList] = await Promise.all([
        inline.listSyncItems(),
        marketplace.listSyncItems(),
      ]);
      return {
        items: [...inlineList.items, ...marketplaceList.items],
        homeDir: inlineList.homeDir,
      };
    },
    // marketplace entries are compared by version only and are never asked for hashes.
    getSyncContentHashes: (params) => inline.getSyncContentHashes(params),
    checkSyncWriteAccess: () => inline.checkSyncWriteAccess(),
    async exportSyncItems({ keys }) {
      const inlineKeys = keys.filter(isInlineKey);
      const marketplaceKeys = keys.filter((key) => !isInlineKey(key));
      const [inlinePayload, marketplacePayload] = await Promise.all([
        inlineKeys.length > 0 ? inline.exportSyncItems({ keys: inlineKeys }) : undefined,
        marketplaceKeys.length > 0
          ? marketplace.exportSyncItems({ keys: marketplaceKeys })
          : undefined,
      ]);
      return {
        ...(inlinePayload ? { inline: inlinePayload } : {}),
        ...(marketplacePayload ? { marketplace: marketplacePayload } : {}),
      };
    },
    async importSyncItems({ payload, items }) {
      const results: DataSyncImportResultItem[] = [];
      const inlineItems = items.filter((item) => isInlineKey(item.key));
      const marketplaceItems = items.filter((item) => !isInlineKey(item.key));
      if (payload.inline && inlineItems.length > 0) {
        // Inline plugins are imported in batches, and the time is the batch's time; when a whole batch fails, failures are reported item by item before throwing as usual.
        const pluginIdByKey = new Map(
          payload.inline.items.map((item) => [item.key, item.pluginId]),
        );
        const startedAt = Date.now();
        const report = (result: DataSyncImportResultItem) =>
          control?.reportPluginSyncResult?.({
            pluginId: pluginIdByKey.get(result.key) ?? result.key,
            marketplace: "inline",
            result,
            durationMs: Date.now() - startedAt,
          });
        let inlineResults: DataSyncImportResultItem[];
        try {
          inlineResults = (
            await inline.importSyncItems({ payload: payload.inline, items: inlineItems })
          ).results;
        } catch (error) {
          for (const item of inlineItems) report({ key: item.key, status: "failed" });
          throw error;
        }
        for (const result of inlineResults) report(result);
        results.push(...inlineResults);
      }
      if (payload.marketplace && marketplaceItems.length > 0) {
        results.push(
          ...(
            await marketplace.importSyncItems({
              payload: payload.marketplace,
              items: marketplaceItems,
            })
          ).results,
        );
      }
      return { results };
    },
  };
}
