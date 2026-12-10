/**
 * Shared types for storage management (the "Storage" tab of the resource manager).
 * The data is produced by the StorageService held by the main process, and sent through preload `window.resourceManager.storage` to the resource manager renderer;
 * the storage module of the services layer and the UI both reference only the types here.
 */
/** The two data roots: the .spark under the user's home directory, and the .spark under the "data storage path". */
export type StorageRootId = "home" | "dataBaseDir";

export const STORAGE_CATEGORY_IDS = [
  "sessionStore",
  "subagentTranscripts",
  "toolOutputs",
  "modelTrajectory",
  "devTraces",
  "logs",
  "backups",
  "exports",
  "runtimes",
  "preinstalledTools",
  "config",
  "other",
] as const;

export type StorageCategoryId = (typeof STORAGE_CATEGORY_IDS)[number];

/** The placeholder path of the folded item after entries exceed the limit; the UI shows it as "the other N items". */
export const STORAGE_MORE_ENTRIES_PATH = "…";

/** none: no cleanup offered; safe: clean directly; confirm: needs a second confirmation. */
export type StorageCleanability = "none" | "safe" | "confirm";

/** Scan input: the root directories resolved by RootsResolverPort. */
export interface StorageRootSpec {
  id: StorageRootId;
  path: string;
  /** Whether a custom data storage path is enabled; once enabled, v2 under the home root is treated as an old copy and filed under "Other". */
  hasCustomDataBaseDir: boolean;
}

export interface StorageVolume {
  /** The stable key of the same physical volume (stat().dev); roots with the same key merge into one disk card. */
  deviceId: string;
  /** A mount point path on mac/Linux, a drive letter root on Windows. */
  mountPoint: string;
  totalBytes: number;
  freeBytes: number;
}

export interface StorageEntryUsage {
  /** The path relative to the root directory. */
  relativePath: string;
  bytes: number;
  fileCount: number;
}

export interface StorageCategoryUsage {
  id: StorageCategoryId;
  bytes: number;
  fileCount: number;
  cleanability: StorageCleanability;
  /** Drill-down detail: aggregated to the next level below the path hit by a rule, sorted by bytes descending, with a count limit. */
  entries: StorageEntryUsage[];
}

export interface StorageRootUsage {
  id: StorageRootId;
  path: string;
  /** null when statfs fails: only usage is shown, not disk capacity. */
  volume: StorageVolume | null;
  bytes: number;
  fileCount: number;
  categories: StorageCategoryUsage[];
}

export type StorageScanStatus = "scanning" | "complete" | "cancelled" | "failed";

export interface StoragePathError {
  path: string;
  code: string;
}

export interface StorageUsageSnapshot {
  jobId: string;
  status: StorageScanStatus;
  startedAt: number;
  finishedAt?: number;
  roots: StorageRootUsage[];
  /** Local errors such as EACCES / ENOENT, which do not interrupt the scan. */
  errors: StoragePathError[];
}

export interface StorageCleanRequest {
  rootId: StorageRootId;
  categoryId: StorageCategoryId;
}

export interface StorageCleanResult {
  freedBytes: number;
  deletedCount: number;
  /** The number of files skipped by protection rules (for example today's logs, session directories within 24h). */
  skippedCount: number;
  failures: StoragePathError[];
}

/** Volume view: roots on the same physical volume are aggregated together, for the disk card. */
export interface StorageVolumeGroup {
  /** volume.deviceId; roots whose probe failed each form their own group, with the root path as the key. */
  key: string;
  volume: StorageVolume | null;
  roots: StorageRootUsage[];
  bytes: number;
}

/**
 * Group root directories by physical volume: roots with the same deviceId go into one group; roots whose probe failed each form their own group.
 * A pure function; the root order within a group matches the input, and groups are sorted by bytes descending.
 */
export function groupStorageRootsByVolume(roots: StorageRootUsage[]): StorageVolumeGroup[] {
  const groups = new Map<string, StorageVolumeGroup>();
  for (const root of roots) {
    const key = root.volume ? `dev:${root.volume.deviceId}` : `path:${root.path}`;
    const group = groups.get(key);
    if (group) {
      group.roots.push(root);
      group.bytes += root.bytes;
      continue;
    }
    groups.set(key, { key, volume: root.volume, roots: [root], bytes: root.bytes });
  }
  return [...groups.values()].sort((a, b) => b.bytes - a.bytes);
}

/** The command surface shared by the main-process storage service and the renderer bridge. */
export interface StorageManagementApi {
  /** Start a scan; if a job is in progress it is cancelled first. */
  startScan(): Promise<{ jobId: string }>;
  /** Cancel the given job; a no-op if it is not the current job. */
  cancelScan(jobId: string): Promise<void>;
  /** The latest snapshot (in progress or finished); null if never scanned. */
  getSnapshot(): Promise<StorageUsageSnapshot | null>;
  /** Clean by category; the caller is responsible for the second confirmation. Calling it during a scan cancels the current scan first. */
  clean(request: StorageCleanRequest): Promise<StorageCleanResult>;
}

/** The bridge preload exposes to the resource manager renderer: `window.resourceManager.storage`. */
export interface StorageManagementBridge extends StorageManagementApi {
  /** Progress event: throttled to once per ≥300ms, with the full snapshot as payload; the terminal state is also emitted through it. Returns an unsubscribe function. */
  subscribeScanProgress(listener: (snapshot: StorageUsageSnapshot) => void): () => void;
  /** Locate a path in the system file manager (it must lie inside some data root, validated on the main side). */
  revealPath(absolutePath: string): Promise<void>;
}
