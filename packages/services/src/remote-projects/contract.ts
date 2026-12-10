import type { RemoteTargetSnapshot, RemoteWorkspaceSessionEntry } from "@spark/shared";
import type { ProjectRoot } from "#src/project-storage/contract.js";
import { ServiceChannels } from "@spark/shared";
import { createServiceDescriptor } from "#src/descriptors.js";

export interface RemoteProjectHost {
  id: string;
  membershipId: string;
  kind: RemoteTargetSnapshot["kind"];
  target: RemoteTargetSnapshot | null;
  position: number;
  /** The current read-only projection of the connection manager, not persisted to SQLite. */
  connectionStatus?: "online" | "connecting" | "offline";
  lastConnectionStatus?: string;
  /** The end that needs updating on `needs-upgrade`; the detail entry and the settings page device card share it to decide the action name. */
  upgradeTarget?: "controller" | "server";
  lastConnectionError?: string;
  lastOpenedAt?: number;
}
export interface RemoteProjectCache {
  projectId: string;
  name: string;
  roots: ProjectRoot[];
  /** The remote project has been soft-deleted; defaults to not deleted. An explicit add is always treated as not deleted. */
  deleted?: boolean;
}
export interface RemoteProjectEntry {
  id: string;
  hostId: string;
  projectId: string | null;
  name: string;
  roots: ProjectRoot[];
  legacyWorkspace: RemoteWorkspaceSessionEntry | null;
  lastSyncedAt: number | null;
  /** The mixed-order position from the first upgrade from 3.15; used only as the initial value of controller sorting. */
  initialPosition?: number;
  /** The remote deleted-state cache, present only when true; offline fallback hides by it, without changing entry ownership. */
  deleted?: true;
}
export interface RemoteProjectDirectory {
  hosts: RemoteProjectHost[];
  entries: RemoteProjectEntry[];
}
/** An entry held by this machine, which takes on no writes of remote projects or tasks. Completion of the call means it has been committed and subscribers notified. */
export interface IRemoteProjectService {
  readDirectory(): Promise<RemoteProjectDirectory>;
  /** Reconnect only the members still kept, reusing the existing connector; project entries are not restored. */
  connectHost(id: string): Promise<RemoteProjectHost>;
  /** Explicitly save a connection entry; written in a single transaction, with no cap on the number saved; accepts no secret. */
  saveHost(input: { id: string; target: RemoteTargetSnapshot }): Promise<RemoteProjectHost>;
  /** The handshake merges only into the same member instance that still exists; a late arrival, or a re-add after removal, returns null. */
  bindHost(input: {
    id: string;
    membershipId: string;
    resolvedId: string;
    createDistinctHost?: boolean;
  }): Promise<RemoteProjectHost | null>;
  /** Idempotently remove the local host and its entries, without calling a remote delete. */
  removeHost(id: string): Promise<void>;
  /** Used only for explicit adds; an existing entry keeps its ID, and a re-add after removal creates a new ID. */
  addEntry(input: {
    hostId: string;
    expectedMembershipId?: string;
    project: RemoteProjectCache;
  }): Promise<RemoteProjectEntry>;
  /** The request carries the pre-read version; a late arrival/already deleted returns false, and never INSERTs. */
  refreshEntry(input: {
    entryId: string;
    expectedLastSyncedAt: number | null;
    project: RemoteProjectCache;
  }): Promise<boolean>;
  /** Idempotently delete the entry and its cache; does not delete the host and writes no pending sync operation. */
  removeEntry(id: string): Promise<void>;
}
export const IRemoteProjectService = createServiceDescriptor<IRemoteProjectService>(
  ServiceChannels.RemoteProjects,
);
