import { createSourceServerMigrationCounts } from "./sourceServerMigrationCounts.js";
import { Emitter, type Event } from "@spark/rpc";
import {
  sourceServerManagementSnapshotSchema,
  sourceServerLifecycleSourceIdSchema,
  sourceServerRunningTasksResultSchema,
  sourceServerUpdateCancelProfileIdSchema,
  sourceServerUpdateRequestSchema,
  isSameSourceServerUpdateTarget,
  sourceServerManagementSnapshotRequestSchema,
  type SourceServerManagementSnapshotRequest,
  sourceServerManagementDirectoryDeltaSchema,
  sourceServerManagementStateDeltaSchema,
  sourceServerOperationLogSchema,
  SOURCE_SERVER_REMOVE_CALLBACK_FAILED_ERROR_CODE,
  SOURCE_SERVER_REMOVE_CALLBACK_MISSING_ERROR_CODE,
  SOURCE_SERVER_REMOVE_PERSIST_FAILED_ERROR_CODE,
  type SourceServerConnectionStateSnapshot,
  type ConnectionProfile,
  type RemoteTarget,
  type SourceServerManagementDirectoryDelta,
  type SourceServerManagementSnapshot,
  type SourceServerManagementStateDelta,
  type SourceServerOperationLog,
  type SourceServerRunningTasksResult,
} from "@spark/shared";
import type {
  SourceServerDirectorySnapshot,
  SourceServerReconnectCandidate,
} from "./sourceServerDirectory.js";
import type {
  ManagedSourceServerConnection,
  SourceServerConnectionManagerOptions,
  ConnectSourceServerOptions,
} from "./sourceServerConnectionManager.js";
import type { ISourceServerManagementService, UpdateConnectionProfileInput } from "@spark/services";

interface SourceServerManagementDirectory {
  readonly onDidChange?: Event<void>;
  snapshot(): Promise<SourceServerDirectorySnapshot>;
  resolveProfileTarget(
    profileOrId: string | ConnectionProfile,
  ): Promise<Exclude<RemoteTarget, { kind: "server" }>>;
  resolveSourceLifecycleRoute(sourceServerId: string): Promise<SourceServerReconnectCandidate>;
  renameSource(sourceServerId: string, displayName: string): Promise<void>;
  renameProfile(profileId: string, displayName: string): Promise<void>;
  updateProfile(input: UpdateConnectionProfileInput): Promise<void>;
  setPreferredProfile(sourceServerId: string, profileId: string): Promise<void>;
  removeProfile(profileId: string): Promise<void>;
  removeSourceServer(sourceServerId: string): Promise<void>;
  recordConversationWorkspace?(sourceServerId: string, workspacePath: string): Promise<void>;
}

interface SourceServerManagementManager {
  listStates(): SourceServerConnectionStateSnapshot[];
  onDidAppendOperationLog: Event<SourceServerOperationLog>;
  getRecentOperationLogs(
    profile: Pick<ConnectionProfile, "profileId" | "sourceServerId">,
  ): SourceServerOperationLog[];
  onDidChangeState: Event<SourceServerConnectionStateSnapshot>;
  getOnlineConnection(sourceServerId: string): ManagedSourceServerConnection | undefined;
  connect(input: {
    profile: ConnectionProfile;
    target: Exclude<RemoteTarget, { kind: "server" }>;
    confirmIdentityChange?: boolean;
    membershipIntent?: "add" | "retain";
    context?: ConnectSourceServerOptions["context"];
  }): Promise<ManagedSourceServerConnection>;
  updateServer(input: {
    profile: ConnectionProfile;
    target: Exclude<RemoteTarget, { kind: "server" }>;
    force?: boolean;
    allowDowngrade?: boolean;
    resolveRelease?: SourceServerConnectionManagerOptions["resolveRelease"];
    context?: {
      onLog?: (event: { phase: string; message: string; progress?: number }) => void;
    };
  }): Promise<ManagedSourceServerConnection>;
  cancelUpdate(profileId: string): boolean;
  stopSource(input: {
    sourceServerId: string;
    resolveOfflineRoute: () => Promise<SourceServerReconnectCandidate>;
  }): Promise<void>;
  restartSource(input: {
    sourceServerId: string;
    resolveOfflineRoute: () => Promise<SourceServerReconnectCandidate>;
  }): Promise<ManagedSourceServerConnection>;
  getSourceRunningTasks(input: {
    sourceServerId: string;
    resolveOfflineRoute: () => Promise<SourceServerReconnectCandidate>;
  }): Promise<SourceServerRunningTasksResult>;
  disconnect(sourceServerId: string): void;
  removeProfile(profileId: string): void;
}

export interface SourceServerManagementService extends ISourceServerManagementService {
  dispose(): void;
}

export function createSourceServerManagementService(options: {
  directory: SourceServerManagementDirectory;
  manager: SourceServerManagementManager;
  resolveRelease?: SourceServerConnectionManagerOptions["resolveRelease"];
  onDirectorySnapshot?: (snapshot: SourceServerDirectorySnapshot) => void;
  onBeforeSourceServerRemoved?: (sourceServerId: string) => Promise<void>;
  /** Returns the local member reservation of an unidentified line; profiles is the set of lines after the operation completes. */
  releaseUnboundProfileHost?: (
    profile: ConnectionProfile,
    profiles: readonly ConnectionProfile[],
  ) => Promise<void>;
  onConnectionLog?: NonNullable<ConnectSourceServerOptions["context"]>["onLog"];
  now?: () => number;
}): SourceServerManagementService {
  let generation = 0;
  let disposed = false;
  const stateEmitter = new Emitter<SourceServerManagementStateDelta>();
  const directoryEmitter = new Emitter<SourceServerManagementDirectoryDelta>();
  const operationLogEmitter = new Emitter<SourceServerOperationLog>();
  const operationLogSubscription = options.manager.onDidAppendOperationLog?.((entry) => {
    operationLogEmitter.fire(sourceServerOperationLogSchema.parse(entry));
  });
  const migrationCounts = createSourceServerMigrationCounts({
    getOnlineConnection: (id) => options.manager.getOnlineConnection(id),
    onDidChange: publishDirectoryChange,
  });
  function publishDirectoryChange() {
    if (disposed) return;
    generation += 1;
    directoryEmitter.fire(sourceServerManagementDirectoryDeltaSchema.parse({ generation }));
  }
  const stateSubscription = options.manager.onDidChangeState((state) => {
    if (state.sourceServerId) migrationCounts.invalidate(state.sourceServerId);
    generation += 1;
    stateEmitter.fire(sourceServerManagementStateDeltaSchema.parse({ generation, state }));
  });
  const directorySubscription = options.directory.onDidChange?.(() => {
    migrationCounts.invalidate();
    publishDirectoryChange();
  });

  async function getSnapshot(
    input?: SourceServerManagementSnapshotRequest,
  ): Promise<SourceServerManagementSnapshot> {
    if (
      sourceServerManagementSnapshotRequestSchema.parse(input === undefined ? {} : input)
        .refreshMigrationCounts
    ) {
      migrationCounts.invalidate();
    }
    for (;;) {
      const startGeneration = generation;
      const directory = await options.directory.snapshot();
      options.onDirectorySnapshot?.(directory);
      const counts = migrationCounts.read(directory);
      const states = options.manager.listStates();
      const endGeneration = generation;
      if (startGeneration !== endGeneration) continue;
      return sourceServerManagementSnapshotSchema.parse({
        generation: endGeneration,
        ...directory,
        states,
        ...counts,
      });
    }
  }

  async function readProfile(profileId: string) {
    const directory = await options.directory.snapshot();
    const profile = directory.profiles.find((candidate) => candidate.profileId === profileId);
    if (!profile) throw new Error(`Unknown Connection Profile: ${profileId}`);
    return profile;
  }

  function migrationService(sourceServerId: string) {
    const connection = options.manager.getOnlineConnection(sourceServerId);
    if (!connection) throw new Error(`Source Server must be connected: ${sourceServerId}`);
    return connection.services.sourceServerWorkspaceService;
  }

  return {
    onDidChangeState: stateEmitter.event,
    onDidChangeDirectory: directoryEmitter.event,
    onDidAppendOperationLog: operationLogEmitter.event,
    getSnapshot,
    async getRecentOperationLogs(profileId) {
      const profile = await readProfile(profileId);
      return options.manager
        .getRecentOperationLogs(profile)
        .map((entry) => sourceServerOperationLogSchema.parse(entry));
    },
    async connectProfile(profileId, connectOptions) {
      const [profile, target] = await Promise.all([
        readProfile(profileId),
        options.directory.resolveProfileTarget(profileId),
      ]);
      try {
        await options.manager.connect({
          profile,
          target,
          ...(connectOptions?.retainedOnly ? { membershipIntent: "retain" as const } : {}),
          // Connecting through the management service from the project entry must also pass real transfer progress; wiring only at the workspace entry is not enough.
          ...(options.onConnectionLog ? { context: { onLog: options.onConnectionLog } } : {}),
        });
      } catch (error) {
        if (
          !(error instanceof Error) ||
          !("code" in error) ||
          error.code !== "source-server-identity-change-pending"
        ) {
          throw error;
        }
      }
      return await getSnapshot();
    },
    async confirmIdentityChange(profileId) {
      const [profile, target] = await Promise.all([
        readProfile(profileId),
        options.directory.resolveProfileTarget(profileId),
      ]);
      await options.manager.connect({
        profile,
        target,
        confirmIdentityChange: true,
        ...(options.onConnectionLog ? { context: { onLog: options.onConnectionLog } } : {}),
      });
      return await getSnapshot();
    },
    async disconnectSource(sourceServerId) {
      options.manager.disconnect(sourceServerId);
      return await getSnapshot();
    },
    async ensureConversationWorkspace(sourceServerId) {
      const connection = options.manager.getOnlineConnection(sourceServerId);
      if (!connection) {
        throw new Error(`Source Server must be connected: ${sourceServerId}`);
      }
      // The old implementation reused the default cwd, so globally created sessions shared a directory; the remote Host now allocates an independent directory uniformly.
      const projects = connection.services.projectService;
      if (!projects) throw new Error("project.service-unavailable");
      const prepared = await projects.prepareSession();
      const result = {
        path: prepared.workspacePath,
        created: true,
        workspacePurpose: "conversation" as const,
      };
      await options.directory.recordConversationWorkspace?.(sourceServerId, result.path);
      return result;
    },
    async updateSource(input) {
      const { profileId, expectedTarget, force, allowDowngrade } =
        sourceServerUpdateRequestSchema.parse(input);
      const profile = await readProfile(profileId);
      // The Profile ID supports in-place address change; verify the failed identity before reading credentials, then pin the execution target to the same Profile.
      // A force-confirmed request must also pass this boundary; the old authorization must not be reused for another device/account.
      const assertTarget = (target: Exclude<RemoteTarget, { kind: "server" }>) => {
        if (expectedTarget && !isSameSourceServerUpdateTarget(target, expectedTarget)) {
          throw Object.assign(new Error("Connection target changed; retry the connection"), {
            code: "remote-target-changed",
          });
        }
      };
      assertTarget(profile.target);
      const target = await options.directory.resolveProfileTarget(profile);
      assertTarget(target);
      await options.manager.updateServer({
        profile,
        target,
        force,
        allowDowngrade,
        resolveRelease: options.resolveRelease,
      });
      return await getSnapshot();
    },
    async cancelSourceUpdate(profileId) {
      return {
        canceled: options.manager.cancelUpdate(
          sourceServerUpdateCancelProfileIdSchema.parse(profileId),
        ),
      };
    },
    async stopSource(input) {
      const sourceServerId = sourceServerLifecycleSourceIdSchema.parse(input);
      await options.manager.stopSource({
        sourceServerId,
        resolveOfflineRoute: () => options.directory.resolveSourceLifecycleRoute(sourceServerId),
      });
      return await getSnapshot();
    },
    async restartSource(input) {
      const sourceServerId = sourceServerLifecycleSourceIdSchema.parse(input);
      await options.manager.restartSource({
        sourceServerId,
        resolveOfflineRoute: () => options.directory.resolveSourceLifecycleRoute(sourceServerId),
      });
      return await getSnapshot();
    },
    async getSourceRunningTasks(input) {
      const sourceServerId = sourceServerLifecycleSourceIdSchema.parse(input);
      return sourceServerRunningTasksResultSchema.parse(
        await options.manager.getSourceRunningTasks({
          sourceServerId,
          resolveOfflineRoute: () => options.directory.resolveSourceLifecycleRoute(sourceServerId),
        }),
      );
    },
    async renameSource(sourceServerId, displayName) {
      await options.directory.renameSource(sourceServerId, displayName);
      return await getSnapshot();
    },
    async renameProfile(profileId, displayName) {
      await options.directory.renameProfile(profileId, displayName);
      return await getSnapshot();
    },
    async updateProfile(input) {
      const previous = (await options.directory.snapshot()).profiles.find(
        (profile) => profile.profileId === input.profileId,
      );
      await options.directory.updateProfile(input);
      // Why: after an unidentified line changed address, the old address's admission reservation had nobody to release it and became an orphan row the sidebar kept failing to read.
      if (previous)
        await options.releaseUnboundProfileHost?.(
          previous,
          (await options.directory.snapshot()).profiles,
        );
      return await getSnapshot();
    },
    async setPreferredProfile(sourceServerId, profileId) {
      await options.directory.setPreferredProfile(sourceServerId, profileId);
      return await getSnapshot();
    },
    async removeProfile(profileId) {
      const { profiles } = await options.directory.snapshot();
      const removed = profiles.find((profile) => profile.profileId === profileId);
      // Why: a first connection wrote a hosts reservation row by address before probe, renamed to a device row only after a successful handshake; deleting an unfinished
      // connection only changed settings, so the reservation row became an orphan, and every sidebar refresh readTree'd it and kept reporting host-offline.
      // Release the local member first in the same order as removeSourceServer; when the settings delete fails, the line is kept and the next add connection rebuilds the reservation.
      if (removed)
        await options.releaseUnboundProfileHost?.(
          removed,
          profiles.filter((profile) => profile.profileId !== profileId),
        );
      await options.directory.removeProfile(profileId);
      options.manager.removeProfile(profileId);
      return await getSnapshot();
    },
    async removeSourceServer(sourceServerId) {
      const before = await options.directory.snapshot();
      const exists =
        before.servers.some((server) => server.sourceServerId === sourceServerId) ||
        before.profiles.some((profile) => profile.sourceServerId === sourceServerId) ||
        before.workspaceHistory.some((entry) => entry.sourceServerId === sourceServerId);
      if (!exists) return await getSnapshot();
      if (!options.onBeforeSourceServerRemoved) {
        throw new SourceServerRemovalError(
          SOURCE_SERVER_REMOVE_CALLBACK_MISSING_ERROR_CODE,
          "Source Server removal requires the Host attachment cleanup callback",
        );
      }
      // Root cause: deleting only the Directory record would leave the running connection and the Source Settings attachment behind.
      // Deletion must release the running state first, then have the Host clean the attachment, and finally commit the local persistence transaction.
      options.manager.disconnect(sourceServerId);
      try {
        await options.onBeforeSourceServerRemoved(sourceServerId);
      } catch (error) {
        throw new SourceServerRemovalError(
          SOURCE_SERVER_REMOVE_CALLBACK_FAILED_ERROR_CODE,
          error instanceof Error ? error.message : String(error),
        );
      }
      try {
        await options.directory.removeSourceServer(sourceServerId);
      } catch (error) {
        throw new SourceServerRemovalError(
          SOURCE_SERVER_REMOVE_PERSIST_FAILED_ERROR_CODE,
          error instanceof Error ? error.message : String(error),
        );
      }
      for (const profile of before.profiles) {
        if (profile.sourceServerId === sourceServerId)
          options.manager.removeProfile(profile.profileId);
      }
      return await getSnapshot();
    },
    async getMigrationReport(sourceServerId) {
      return await migrationService(sourceServerId).listMigrationReports();
    },
    async exportMigrationReport(sourceServerId) {
      return `${JSON.stringify(await migrationService(sourceServerId).listMigrationReports(), null, 2)}\n`;
    },
    async abandonWorkspaceMigration(sourceServerId, workspacePath, migrationId) {
      try {
        return await migrationService(sourceServerId).abandonFailedWorkspace({
          workspacePath,
          migrationId,
        });
      } finally {
        migrationCounts.invalidate(sourceServerId);
        publishDirectoryChange();
      }
    },
    async retryWorkspaceMigration(sourceServerId, workspacePath, migrationId) {
      try {
        return await migrationService(sourceServerId).retryWorkspaceMigration({
          workspacePath,
          migrationId,
        });
      } finally {
        migrationCounts.invalidate(sourceServerId);
        publishDirectoryChange();
      }
    },
    dispose() {
      disposed = true;
      migrationCounts.dispose();
      stateSubscription.dispose();
      directorySubscription?.dispose();
      stateEmitter.dispose();
      directoryEmitter.dispose();
      operationLogSubscription?.dispose();
      operationLogEmitter.dispose();
    },
  };
}

class SourceServerRemovalError extends Error {
  public readonly retryable = true;

  public constructor(
    public readonly code:
      | typeof SOURCE_SERVER_REMOVE_CALLBACK_MISSING_ERROR_CODE
      | typeof SOURCE_SERVER_REMOVE_CALLBACK_FAILED_ERROR_CODE
      | typeof SOURCE_SERVER_REMOVE_PERSIST_FAILED_ERROR_CODE,
    message: string,
  ) {
    super(message);
    this.name = "SourceServerRemovalError";
  }
}
