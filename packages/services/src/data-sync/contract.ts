import type {
  DataSyncContentHashesResult,
  DataSyncImportItem,
  DataSyncImportResult,
  DataSyncListResult,
  DataSyncWorkspaceMapping,
  DeviceSyncResult,
  DeviceSyncState,
  RemoteSyncWriteAccessResult,
  UserConfigSyncCategory,
  UserConfigSyncPayloadMap,
} from "@spark/shared";
import { ServiceChannels } from "@spark/shared";
import { createServiceDescriptor } from "#src/descriptors.js";

/**
 * The unified shape of data-sync category services (docs/remote/data-sync.md, "The unified sync service shape").
 * Both sides register the same implementation: this machine acts as source and the remote as target; the direction is decided by the caller, and the service does not hardcode it.
 */
export interface IDataSyncCategoryService<TPayload> {
  listSyncItems(): Promise<DataSyncListResult>;
  /**
   * `targetHomeDir`: passed by the caller when computing as the source side, giving the target side's home. Categories that need path rewriting (MCP)
   * first rewrite the source config to target-side paths and then compute, so the two sides can be compared directly; other categories ignore it.
   * `workspace`: passed by entry points that carry project context; MCP does the workspace rewrite first; other categories ignore it.
   */
  getSyncContentHashes(params: {
    keys: string[];
    targetHomeDir?: string;
    workspace?: DataSyncWorkspaceMapping;
  }): Promise<DataSyncContentHashesResult>;
  checkSyncWriteAccess(): Promise<RemoteSyncWriteAccessResult>;
  /** `workspace`: same as getSyncContentHashes; MCP carries it into the payload, to be rewritten by the target side. */
  exportSyncItems(params: {
    keys: string[];
    workspace?: DataSyncWorkspaceMapping;
  }): Promise<TPayload>;
  importSyncItems(params: {
    payload: TPayload;
    items: DataSyncImportItem[];
  }): Promise<DataSyncImportResult>;
}

/**
 * User config sync channel (`user-config-sync`): subagents, commands and hooks share one channel, and the methods are
 * the same as IDataSyncCategoryService, with just one extra category parameter. Both sides register the same implementation; an unknown category errors out directly.
 */
export interface IUserConfigSyncService {
  listSyncItems(params: { category: UserConfigSyncCategory }): Promise<DataSyncListResult>;
  getSyncContentHashes(params: {
    category: UserConfigSyncCategory;
    keys: string[];
  }): Promise<DataSyncContentHashesResult>;
  checkSyncWriteAccess(params: {
    category: UserConfigSyncCategory;
  }): Promise<RemoteSyncWriteAccessResult>;
  exportSyncItems<C extends UserConfigSyncCategory>(params: {
    category: C;
    keys: string[];
  }): Promise<UserConfigSyncPayloadMap[C]>;
  importSyncItems<C extends UserConfigSyncCategory>(params: {
    category: C;
    payload: UserConfigSyncPayloadMap[C];
    items: DataSyncImportItem[];
  }): Promise<DataSyncImportResult>;
}

export const IUserConfigSyncService = createServiceDescriptor<IUserConfigSyncService>(
  ServiceChannels.UserConfigSync,
);

/** The device sync state of this machine's Host; the device list reads the last sync result only from here. */
export interface IDeviceSyncStateService {
  getDeviceSyncStates(): Promise<Record<string, DeviceSyncState>>;
  recordDeviceSyncResult(params: {
    sourceServerId: string;
    result: DeviceSyncResult;
  }): Promise<DeviceSyncState>;
}

export const IDeviceSyncStateService = createServiceDescriptor<IDeviceSyncStateService>(
  ServiceChannels.DeviceSyncState,
);
