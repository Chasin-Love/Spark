/**
 * Public contract of the storage module: the service interface and type re-exports used by the explorer's "Storage" tab.
 * Import only from here; implementation details (Worker, fs, catalog rules) are all inside the module.
 */
import type { Event } from "@spark/rpc";
import type { StorageManagementApi, StorageUsageSnapshot } from "@spark/shared";

// The single source of truth for data types is in @spark/shared (shared by the renderer bridge and main); re-exported here for convenient reference inside services.
export type {
  StorageCategoryId,
  StorageCategoryUsage,
  StorageCleanRequest,
  StorageCleanResult,
  StorageCleanability,
  StorageEntryUsage,
  StorageManagementApi,
  StoragePathError,
  StorageRootId,
  StorageRootSpec,
  StorageRootUsage,
  StorageScanStatus,
  StorageUsageSnapshot,
  StorageVolume,
  StorageVolumeGroup,
} from "@spark/shared";

/**
 * Storage service instance interface. Currently one instance is held by desktop main (dedicated to the explorer window),
 * and it is no longer registered as a host RPC service; so there is no ServiceDescriptor / channel.
 */
export interface IStorageService extends StorageManagementApi {
  onScanProgress: Event<StorageUsageSnapshot>;
  /** Cancels an in-progress scan and releases the event source. */
  dispose(): void;
}
