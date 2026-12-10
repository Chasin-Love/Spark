import type {
  PluginDataSyncPayload,
  PluginSyncMarketplaceMirrorInspection,
  PluginSyncMarketplaceSourceArchiveExportResult,
  PluginSyncMarketplaceSourceImportResult,
} from "@spark/shared";
import { ServiceChannels } from "@spark/shared";
import { createServiceDescriptor } from "../descriptors.js";
import type { IDataSyncCategoryService } from "../data-sync/contract.js";

/**
 * The data sync dialog uses the unified shape of IDataSyncCategoryService (inline plugins, key is `name@inline` lowercase).
 * marketplace plugins depend on Agent RPC and are orchestrated in the Renderer's data sync adapter layer; this service only provides export, import and precheck of source mirrors.
 */
export interface IPluginSyncService extends IDataSyncCategoryService<PluginDataSyncPayload> {
  exportMarketplaceSourceArchive(params: {
    marketplaceId: string;
    pluginNames: string[];
    source: Record<string, unknown>;
  }): Promise<PluginSyncMarketplaceSourceArchiveExportResult>;
  /**
   * Data sync list stage: mirror precheck of this side's Personal Source local-directory marketplaces.
   * Computes the dependency closure plugin by plugin, returning plugins that cannot be mirrored because of cross-marketplace dependencies (ticket 08).
   */
  inspectMarketplaceSourceMirror(params: {
    marketplaceId: string;
    pluginNames: string[];
    source: Record<string, unknown>;
  }): Promise<PluginSyncMarketplaceMirrorInspection>;
  importMarketplaceSourceArchive(params: {
    archive: Uint8Array;
    overwrite?: false;
  }): Promise<PluginSyncMarketplaceSourceImportResult>;
}

export const IPluginSyncService = createServiceDescriptor<IPluginSyncService>(
  ServiceChannels.PluginSync,
);
