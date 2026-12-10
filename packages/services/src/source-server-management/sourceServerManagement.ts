import type { Event } from "@spark/rpc";
import type {
  RemoteTarget,
  SourceServerUpdateRequest,
  SourceServerMigrationReport,
  SourceServerManagementSnapshot,
  SourceServerManagementSnapshotRequest,
  SourceServerManagementDirectoryDelta,
  SourceServerManagementStateDelta,
  SourceServerOperationLog,
  SourceServerRunningTasksResult,
} from "@spark/shared";
import { ServiceChannels } from "@spark/shared";
import { createServiceDescriptor } from "../descriptors.js";

export interface UpdateConnectionProfileInput {
  profileId: string;
  profileDisplayName: string;
  sourceDisplayName?: string;
  target: Exclude<RemoteTarget, { kind: "server" }>;
  sshAuthMethod?: "password" | "privateKey";
}

export interface ISourceServerManagementService {
  readonly onDidChangeState: Event<SourceServerManagementStateDelta>;
  readonly onDidChangeDirectory: Event<SourceServerManagementDirectoryDelta>;
  /** Connection/update log change notifications of the Desktop Host; history is kept by the Host's in-memory owner. */
  readonly onDidAppendOperationLog?: Event<SourceServerOperationLog>;
  /** Request update statistics when explicitly entering/refreshing the page; event refresh reads only the existing projection, avoiding feedback polling. */
  getSnapshot(
    options?: SourceServerManagementSnapshotRequest,
  ): Promise<SourceServerManagementSnapshot>;
  getRecentOperationLogs(profileId: string): Promise<SourceServerOperationLog[]>;
  connectProfile(
    profileId: string,
    options?: { retainedOnly?: boolean },
  ): Promise<SourceServerManagementSnapshot>;
  confirmIdentityChange(profileId: string): Promise<SourceServerManagementSnapshot>;
  disconnectSource(sourceServerId: string): Promise<SourceServerManagementSnapshot>;
  ensureConversationWorkspace(sourceServerId: string): Promise<{
    path: string;
    created: boolean;
    workspacePurpose: "conversation";
  }>;
  updateSource(input: SourceServerUpdateRequest): Promise<SourceServerManagementSnapshot>;
  /**
   * Cancel an update of that line that is in the local stage (the snapshot carries `updateCancelable`); `canceled` indicates whether the Host canceled the update;
   * when it has entered the remote stage or there is no update it is a no-op and returns false (R3 section 6.3). The canceled `updateSource` is rejected with
   * `remote-connection-canceled`. Open only to the desktop Renderer.
   */
  cancelSourceUpdate(profileId: string): Promise<{ canceled: boolean }>;
  /**
   * Stop the remote service on a device (RDLC-01): the Host first disconnects and deletes the recovery intent, then runs `stop --wait` remotely.
   * After success and failure alike the device stays disconnected; a failure throws an error with a code. Open only to the desktop Renderer.
   */
  stopSource(sourceServerId: string): Promise<SourceServerManagementSnapshot>;
  /**
   * Restart the remote service on a device (RDLC-01): the Host registers a lifecycle operation flight (showing connecting meanwhile) and runs remotely
   * `restart`, and after success goes through the existing connection flow and emits a reconnect. A failure throws an error with a code. Open only to the desktop Renderer.
   */
  restartSource(sourceServerId: string): Promise<SourceServerManagementSnapshot>;
  /**
   * Read the running tasks on the device before a stop / restart confirmation (RDLC-01), with routing and credential rules the same as the two above. When the device provides no trusted list
   * return `{ available: false }`, and do not treat it as having no tasks; when credentials cannot be obtained silently throw `credentials-required`.
   * Open only to the desktop Renderer.
   */
  getSourceRunningTasks(sourceServerId: string): Promise<SourceServerRunningTasksResult>;
  renameSource(
    sourceServerId: string,
    displayName: string,
  ): Promise<SourceServerManagementSnapshot>;
  renameProfile(profileId: string, displayName: string): Promise<SourceServerManagementSnapshot>;
  updateProfile(input: UpdateConnectionProfileInput): Promise<SourceServerManagementSnapshot>;
  setPreferredProfile(
    sourceServerId: string,
    profileId: string,
  ): Promise<SourceServerManagementSnapshot>;
  removeProfile(profileId: string): Promise<SourceServerManagementSnapshot>;
  removeSourceServer(sourceServerId: string): Promise<SourceServerManagementSnapshot>;
  getMigrationReport(sourceServerId: string): Promise<SourceServerMigrationReport>;
  exportMigrationReport(sourceServerId: string): Promise<string>;
  abandonWorkspaceMigration(
    sourceServerId: string,
    workspacePath: string,
    migrationId: string,
  ): Promise<SourceServerMigrationReport>;
  retryWorkspaceMigration(
    sourceServerId: string,
    workspacePath: string,
    migrationId: string,
  ): Promise<SourceServerMigrationReport>;
}

export const ISourceServerManagementService =
  createServiceDescriptor<ISourceServerManagementService>(ServiceChannels.SourceServerManagement);
