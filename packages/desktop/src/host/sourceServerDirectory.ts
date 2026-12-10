/* eslint-disable max-lines -- the Source/Profile/Workspace three-entity migration and credential redirection must keep one transactional orchestration. */
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { Emitter, type Event } from "@spark/rpc";
import {
  buildServerRemoteWorkspaceIdentity,
  isCredentialDecryptError,
  isValidWslUser,
  parseRemoteWorkspaceIdentity,
  type AppSettings,
  type ConnectionProfile,
  type DockerProfileTarget,
  type SourceServerRecord,
  type SourceServerWorkspaceHistoryEntry,
  type SSHProfileTarget,
  type WSLProfileTarget,
  type RemoteWorkspaceSessionEntry,
  type RemoteTarget,
  type SourceServerDeclaredWorkspaceWire,
} from "@spark/shared";
import type {
  ICredentialService,
  ISettingService,
  UpdateConnectionProfileInput,
} from "@spark/services";
import {
  getDataBaseDir,
  migrateControllerRemoteWorkspaceIdentity,
  type ControllerRemoteIdentityMigrationReport,
} from "@spark/services/node";

export interface SourceServerDirectoryOptions {
  settingService: ISettingService;
  credentialService: ICredentialService;
  createProfileId?: () => string;
  now?: () => number;
  migrateControllerIdentity?: (input: {
    oldWorkspaceKey: string;
    newWorkspaceKey: string;
  }) => Promise<ControllerRemoteIdentityMigrationReport>;
  /** Non-error diagnostics such as a remote identity being overridden by canonical; production should inject a no-op. */
  logDebug?: (message: string) => void;
  /** Recoverable degradation (e.g. skipped credentials that cannot be decrypted); kept in production. */
  logWarn?: (message: string) => void;
}

export interface SourceServerHandshakeRecord {
  sourceServerId: string;
  osUser?: string;
  hostname?: string;
  version: string;
  connectedAt?: number;
  workspaces?: readonly SourceServerDeclaredWorkspaceWire[];
}

export interface SourceServerHandshakeResult {
  identityChanged: boolean;
  migrationFailures: string[];
  effectiveProfileId: string;
  effectiveProfile: ConnectionProfile;
}

function isActiveProfile(profile: ConnectionProfile): boolean {
  return profile.lifecycleState !== "retired";
}

function resolveDefaultSourceDisplayName(
  profile: ConnectionProfile,
  handshake: SourceServerHandshakeRecord,
): string {
  // Why: the SSH alias is already persisted in the line Profile, but the device's first handshake generated the name only from hostname/osUser,
  // so the user's carefully maintained readable alias got overwritten by a random container hostname. The alias is only the first-display default;
  // for existing devices the caller keeps displayName first, and it plays no part in any identity computation here.
  const sshAlias =
    profile.target.kind === "ssh" ? profile.target.sshConfigAlias?.trim() : undefined;
  return (
    sshAlias ||
    [handshake.hostname, handshake.osUser]
      .filter((value): value is string => Boolean(value?.trim()))
      .join(" · ") ||
    handshake.sourceServerId
  );
}

export interface SourceServerDirectorySnapshot {
  profiles: ConnectionProfile[];
  servers: SourceServerRecord[];
  workspaceHistory: SourceServerWorkspaceHistoryEntry[];
}

export interface SourceServerReconnectCandidate {
  profile: ConnectionProfile;
  target: Exclude<RemoteTarget, { kind: "server" }>;
}

type LegacySourceWorkspaceEntry = RemoteWorkspaceSessionEntry & {
  target: Exclude<RemoteWorkspaceSessionEntry["target"], { kind: "server" }>;
};

function routeKey(
  entry: Extract<NonNullable<AppSettings["lastWorkspaceSession"]>[number], { kind: "remote" }>,
): string | null {
  const target = entry.target;
  switch (target.kind) {
    case "ssh":
      return [
        "ssh",
        target.host.trim().toLowerCase(),
        String(target.port ?? 22),
        target.username.trim(),
        target.privateKeyPath?.trim() ?? "",
      ].join("\u0000");
    case "wsl":
      return [
        "wsl",
        target.distro?.trim().toLowerCase() ?? "default",
        target.user?.trim().toLowerCase() ?? "",
      ].join("\u0000");
    case "docker":
      return ["docker", target.container.trim()].join("\u0000");
    case "server":
      return null;
  }
}

function profileTargetIdentityKey(
  target: SSHProfileTarget | WSLProfileTarget | DockerProfileTarget,
): string {
  switch (target.kind) {
    case "ssh":
      // assetInstallMode, alias, and resourcePackages only affect deployment/display, not connection identity.
      return JSON.stringify({
        kind: "ssh",
        host: target.host.trim().toLowerCase(),
        port: target.port ?? 22,
        username: target.username.trim(),
        privateKeyPath: target.privateKeyPath?.trim() ?? "",
      });
    case "wsl":
      return JSON.stringify({
        kind: "wsl",
        distro: target.distro?.trim() ?? "",
        user: target.user?.trim() ?? "",
      });
    case "docker":
      return JSON.stringify({ kind: "docker", container: target.container.trim() });
  }
}

function newCredentialKey(profileId: string, kind: "password" | "private-key-passphrase"): string {
  return `connection-profile:${profileId}:${kind}`;
}

export class SourceServerDirectory {
  private readonly createProfileId: () => string;
  private readonly now: () => number;
  private initializePromise: Promise<void> | null = null;
  private writeChain = Promise.resolve();
  private readonly changeEmitter = new Emitter<void>();
  /** Whether a successful persisted write happened within the current enqueue operation; enqueue runs serially, so the instance field has no concurrency window. */
  private didPersistInCurrentOperation = false;
  private readonly migrateControllerIdentity: NonNullable<
    SourceServerDirectoryOptions["migrateControllerIdentity"]
  >;

  public constructor(private readonly options: SourceServerDirectoryOptions) {
    this.createProfileId = options.createProfileId ?? randomUUID;
    this.now = options.now ?? Date.now;
    this.migrateControllerIdentity =
      options.migrateControllerIdentity ??
      (async (input) =>
        await migrateControllerRemoteWorkspaceIdentity({
          dbPath: join(getDataBaseDir(), ".spark", "v2", "tasks-index.sqlite"),
          ...input,
        }));
  }

  /** The unified change notification after the directory persists successfully; the management service maps it to a generation. */
  public readonly onDidChange: Event<void> = this.changeEmitter.event;

  public async initialize(): Promise<void> {
    if (!this.initializePromise) {
      const flight = this.enqueue(async () => {
        let settings = await this.options.settingService.get();
        if (settings.sourceServerDirectoryMigrationVersion !== 1) {
          await this.migrateLegacyRemoteEntries(settings);
          settings = await this.options.settingService.get();
        }
        await this.repairDanglingProfileCredentials(settings);
      });
      this.initializePromise = flight;
    }
    const flight = this.initializePromise;
    try {
      await flight;
    } catch (error) {
      // Why: if a failed flight were cached forever, a transient settings/credential IO failure would make every Source Server operation
      // for this Host's lifetime keep reusing the same rejected promise.
      if (this.initializePromise === flight) this.initializePromise = null;
      throw error;
    }
  }

  public async snapshot(): Promise<SourceServerDirectorySnapshot> {
    await this.initialize();
    const settings = await this.options.settingService.get();
    return {
      profiles: [...(settings.connectionProfiles ?? [])],
      servers: [...(settings.sourceServers ?? [])],
      workspaceHistory: [...(settings.sourceServerWorkspaceHistory ?? [])],
    };
  }

  public async resolveLegacyWorkspaceIdentity(input: {
    profileId: string;
    workspacePath: string;
    fallback: string;
  }): Promise<string> {
    await this.initialize();
    const settings = await this.options.settingService.get();
    const historical = (settings.sourceServerWorkspaceHistory ?? []).find(
      (entry) => entry.profileId === input.profileId && entry.workspacePath === input.workspacePath,
    )?.legacyWorkspaceIdentity;
    // Why: the Renderer stable identity used to override the current route hint, so when the old alias row was lost, the
    // more precise historical key could not be hit. The legacy hint's priority belongs to the Host Directory authority; the UI is not allowed to decide it.
    return historical?.trim() || input.fallback;
  }

  public async ensureProfile(
    target: Exclude<RemoteTarget, { kind: "server" }>,
    options: { deferCredentials?: boolean } = {},
  ): Promise<ConnectionProfile> {
    await this.initialize();
    return await this.enqueue(async () => {
      const settings = await this.options.settingService.get();
      const normalizedTarget = this.profileTargetFromRemote(target);
      const targetKey = profileTargetIdentityKey(normalizedTarget);
      const existing = (settings.connectionProfiles ?? []).find(
        (profile) =>
          isActiveProfile(profile) &&
          profile.transport === target.kind &&
          profileTargetIdentityKey(profile.target) === targetKey,
      );
      // Credentials must not be overwritten while the connection result is undecided; an online Source may skip this authentication entirely.
      if (existing && options.deferCredentials) return existing;
      if (existing) {
        const credentialMutation = await this.persistProfileCredentials(
          existing.profileId,
          target,
          existing.target,
        );
        const nextTarget =
          normalizedTarget.kind === "ssh" && credentialMutation.target.kind === "ssh"
            ? {
                ...normalizedTarget,
                ...(credentialMutation.target.passwordCredentialKey
                  ? {
                      passwordCredentialKey: credentialMutation.target.passwordCredentialKey,
                    }
                  : {}),
                ...(normalizedTarget.privateKeyPath &&
                credentialMutation.target.privateKeyPassphraseCredentialKey
                  ? {
                      privateKeyPassphraseCredentialKey:
                        credentialMutation.target.privateKeyPassphraseCredentialKey,
                    }
                  : {}),
              }
            : credentialMutation.target;
        if (JSON.stringify(nextTarget) === JSON.stringify(existing.target)) {
          return existing;
        }
        const updated = {
          ...existing,
          target: nextTarget,
        } as ConnectionProfile;
        try {
          await this.persistSettings({
            connectionProfiles: (settings.connectionProfiles ?? []).map((profile) =>
              profile.profileId === existing.profileId ? updated : profile,
            ),
          });
          return updated;
        } catch (error) {
          await credentialMutation.rollback();
          throw error;
        }
      }
      const profileId = this.createProfileId();
      const credentialMutation = options.deferCredentials
        ? { target: normalizedTarget, rollback: async () => undefined }
        : await this.persistProfileCredentials(profileId, target, normalizedTarget);
      const profile = {
        profileId,
        transport: target.kind,
        target: credentialMutation.target,
        displayName:
          normalizedTarget.kind === "ssh"
            ? (normalizedTarget.sshConfigAlias ?? normalizedTarget.host)
            : normalizedTarget.kind === "wsl"
              ? (normalizedTarget.distro ?? "WSL")
              : normalizedTarget.container,
        createdAt: this.now(),
      } as ConnectionProfile;
      try {
        await this.persistSettings({
          connectionProfiles: [...(settings.connectionProfiles ?? []), profile],
        });
        return profile;
      } catch (error) {
        await credentialMutation.rollback();
        throw error;
      }
    });
  }

  public async listStartupReconnectCandidates(): Promise<SourceServerReconnectCandidate[]> {
    const snapshot = await this.snapshot();
    const candidates: SourceServerReconnectCandidate[] = [];
    // Why: the Directory array is persisted in first-discovery order of Sources. When the cold-start worker has a concurrency cap,
    // old Sources would fill the slots first, and the Source of the most recently active workspace could end up queued behind and time out.
    // The candidate queue is sorted by most-recent-online facts; within a single Source the preferred Profile still decides the connection route.
    // A saved connection does not lose startup-reconnect eligibility after seven days unused; credentials and the global off switch stay guarded by their original entries.
    const serversByRecentActivity = [...snapshot.servers].sort(
      (left, right) => (right.lastOnlineAt ?? 0) - (left.lastOnlineAt ?? 0),
    );
    for (const server of serversByRecentActivity) {
      const candidate = await this.resolveSilentSourceRoute(snapshot, server);
      if (candidate) candidates.push(candidate);
    }
    // A saved Profile whose first handshake failed is still a valid connection; whether it is kept is filtered by the Host's SQLite membership table.
    for (const profile of snapshot.profiles) {
      if (!isActiveProfile(profile) || profile.sourceServerId) continue;
      const target = await this.resolveSilentTarget(profile);
      if (target) candidates.push({ profile, target });
    }
    return candidates;
  }

  /**
   * Routing of device-level lifecycle operations (stopping the remote service, etc.) when the device is offline: same ordering as startup silent-reconnect candidates,
   * default connection first, then by most recent connection time, taking the first connection whose credentials are silently obtainable; when none works, return
   * `credentials-required`. Online connections are preferred by the connection manager and do not go through here.
   */
  public async resolveSourceLifecycleRoute(
    sourceServerId: string,
  ): Promise<SourceServerReconnectCandidate> {
    const snapshot = await this.snapshot();
    const server = snapshot.servers.find((entry) => entry.sourceServerId === sourceServerId);
    if (!server) throw new Error(`Unknown Source Server: ${sourceServerId}`);
    const route = await this.resolveSilentSourceRoute(snapshot, server);
    if (route) return route;
    throw Object.assign(
      new Error(`Source Server requires interactive credentials: ${sourceServerId}`),
      { code: "credentials-required" },
    );
  }

  private async resolveSilentSourceRoute(
    snapshot: SourceServerDirectorySnapshot,
    server: SourceServerRecord,
  ): Promise<SourceServerReconnectCandidate | undefined> {
    const profiles = snapshot.profiles
      .filter(
        (profile) => isActiveProfile(profile) && profile.sourceServerId === server.sourceServerId,
      )
      .sort((left, right) => {
        if (left.profileId === server.preferredProfileId) return -1;
        if (right.profileId === server.preferredProfileId) return 1;
        return (right.lastConnectedAt ?? 0) - (left.lastConnectedAt ?? 0);
      });
    for (const profile of profiles) {
      const target = await this.resolveSilentTarget(profile);
      if (target) return { profile, target };
    }
    return undefined;
  }

  public async recordLastOnline(sourceServerId: string, timestamp: number): Promise<void> {
    await this.initialize();
    await this.enqueue(async () => {
      const settings = await this.options.settingService.get();
      const server = settings.sourceServers?.find(
        (entry) => entry.sourceServerId === sourceServerId,
      );
      // A disconnect event may arrive later than the reconnect handshake or the deletion; only advance times of existing devices, never rewind or resurrect records.
      if (!server || timestamp <= (server.lastOnlineAt ?? 0)) return;
      await this.persistSettings({
        sourceServers: settings.sourceServers!.map((entry) =>
          entry === server ? { ...entry, lastOnlineAt: timestamp } : entry,
        ),
      });
    });
  }

  public async recordHandshake(
    profileId: string,
    handshake: SourceServerHandshakeRecord,
    options: { confirmIdentityChange?: boolean } = {},
  ): Promise<SourceServerHandshakeResult> {
    await this.initialize();
    return await this.enqueue(async () => {
      const settings = await this.options.settingService.get();
      const profiles = [...(settings.connectionProfiles ?? [])];
      const profileIndex = profiles.findIndex((profile) => profile.profileId === profileId);
      if (profileIndex < 0) throw new Error(`Unknown Connection Profile: ${profileId}`);
      const connectedAt = handshake.connectedAt ?? this.now();
      const currentProfile = profiles[profileIndex]!;
      if (!isActiveProfile(currentProfile)) {
        throw new Error(`Connection Profile is retired: ${profileId}`);
      }
      const previousSourceServerId = currentProfile.sourceServerId;
      const identityChanged =
        Boolean(previousSourceServerId) && previousSourceServerId !== handshake.sourceServerId;
      if (identityChanged && options.confirmIdentityChange !== true) {
        // Root cause: the old implementation rebound Profile/history first and then returned identityChanged upward; by the time the user confirmed,
        // it was already too late. The pending stage must be strictly zero-write.
        return {
          identityChanged: true,
          migrationFailures: [],
          effectiveProfileId: profileId,
          effectiveProfile: currentProfile,
        };
      }
      if (identityChanged) {
        return await this.commitIdentityReplacement({
          settings,
          currentProfile,
          handshake,
          connectedAt,
        });
      }
      profiles[profileIndex] = {
        ...currentProfile,
        sourceServerId: handshake.sourceServerId,
        lastConnectedAt: connectedAt,
        lastConnectError: undefined,
        lifecycleState: "active",
      } as ConnectionProfile;

      const servers = [...(settings.sourceServers ?? [])];
      const serverIndex = servers.findIndex(
        (server) => server.sourceServerId === handshake.sourceServerId,
      );
      const defaultDisplayName = resolveDefaultSourceDisplayName(currentProfile, handshake);
      const previousServer = serverIndex >= 0 ? servers[serverIndex] : undefined;
      const nextServer: SourceServerRecord = {
        sourceServerId: handshake.sourceServerId,
        displayName: previousServer?.displayName ?? defaultDisplayName,
        ...(handshake.osUser ? { osUser: handshake.osUser } : {}),
        ...(handshake.hostname ? { hostname: handshake.hostname } : {}),
        lastSeenVersion: handshake.version,
        lastOnlineAt: connectedAt,
        preferredProfileId: previousServer?.preferredProfileId ?? profileId,
        installState: "installed",
        declaredWorkspaces: projectDeclaredWorkspaces(
          handshake.sourceServerId,
          handshake.workspaces ?? [],
          this.options.logDebug,
        ),
      };
      if (serverIndex >= 0) servers[serverIndex] = nextServer;
      else servers.push(nextServer);

      const workspaceHistory = (settings.sourceServerWorkspaceHistory ?? []).map((entry) =>
        entry.profileId === profileId
          ? {
              ...entry,
              sourceServerId: handshake.sourceServerId,
              workspaceIdentity: buildServerRemoteWorkspaceIdentity({
                serverId: handshake.sourceServerId,
                workspacePath: entry.workspacePath,
              }),
            }
          : entry,
      );
      const migrationFailures: string[] = [];
      for (const entry of workspaceHistory) {
        if (
          entry.profileId !== profileId ||
          !entry.legacyWorkspaceIdentity ||
          !entry.workspaceIdentity ||
          entry.legacyWorkspaceIdentity === entry.workspaceIdentity
        ) {
          continue;
        }
        const report = await this.migrateControllerIdentity({
          oldWorkspaceKey: entry.legacyWorkspaceIdentity,
          newWorkspaceKey: entry.workspaceIdentity,
        });
        if (report.status === "failed") {
          migrationFailures.push(report.error ?? entry.workspacePath);
        }
      }
      await this.persistSettings({
        connectionProfiles: profiles,
        sourceServers: servers,
        sourceServerWorkspaceHistory: workspaceHistory,
      });
      return {
        identityChanged: false,
        migrationFailures,
        effectiveProfileId: profileId,
        effectiveProfile: profiles[profileIndex]!,
      };
    });
  }

  public async recordWorkspaceOpen(input: {
    profileId: string;
    sourceServerId: string;
    workspacePath: string;
    workspaceIdentity: string;
    workspacePurpose?: "project" | "conversation";
    legacyWorkspaceIdentity?: string;
    openedAt?: number;
    signal?: AbortSignal;
  }): Promise<void> {
    input.signal?.throwIfAborted();
    if (input.workspacePurpose === "conversation") {
      // A conversation backing workspace belongs only to the device-level canonical path and must not pollute strict project history.
      return;
    }
    await this.initialize();
    input.signal?.throwIfAborted();
    await this.enqueue(async () => {
      input.signal?.throwIfAborted();
      const settings = await this.options.settingService.get();
      input.signal?.throwIfAborted();
      const history = [...(settings.sourceServerWorkspaceHistory ?? [])];
      const index = history.findIndex(
        (entry) =>
          entry.sourceServerId === input.sourceServerId &&
          entry.workspacePath === input.workspacePath,
      );
      const existing = index >= 0 ? history[index] : undefined;
      const legacyWorkspaceIdentity =
        input.legacyWorkspaceIdentity?.trim() || existing?.legacyWorkspaceIdentity?.trim();
      const next: SourceServerWorkspaceHistoryEntry = {
        workspacePath: input.workspacePath,
        workspaceIdentity: input.workspaceIdentity,
        // Why: a stable-identity reconnect does not carry the route hint again; overwriting the whole row would erase the frozen
        // legacy identity, so the next startup could not project the stable key nor read the Profile password.
        ...(legacyWorkspaceIdentity ? { legacyWorkspaceIdentity } : {}),
        profileId: input.profileId,
        sourceServerId: input.sourceServerId,
        lastOpenedAt: input.openedAt ?? this.now(),
      };
      if (index >= 0) history[index] = next;
      else history.push(next);
      // Persist directly from the last abort check within the same JS turn, introducing no await window; a cancellation
      // that happened during the previous async read is stopped here before any workspace history write.
      input.signal?.throwIfAborted();
      await this.persistSettings({
        sourceServerWorkspaceHistory: history,
      });
    });
  }

  public async recordConversationWorkspace(
    sourceServerId: string,
    workspacePath: string,
  ): Promise<void> {
    const normalizedPath = workspacePath.trim();
    if (!sourceServerId.trim() || !normalizedPath) {
      throw new Error("Source conversation workspace requires sourceServerId and workspacePath");
    }
    await this.initialize();
    await this.enqueue(async () => {
      const settings = await this.options.settingService.get();
      const current = settings.remoteConversationWorkspaceBySourceServerId ?? {};
      // Why: the old flow could first write the backing path into strict history as an ordinary project.
      // Once the canonical conversation is confirmed, the polluting entries of the same Source/path must be cleaned in the same Directory write transaction;
      // same-path entries on other devices and real projects on this device are all kept.
      const projectHistory = (settings.sourceServerWorkspaceHistory ?? []).filter(
        (entry) =>
          entry.sourceServerId !== sourceServerId || entry.workspacePath !== normalizedPath,
      );
      await this.persistSettings({
        remoteConversationWorkspaceBySourceServerId: {
          ...current,
          [sourceServerId]: {
            workspacePath: normalizedPath,
            lastResolvedAt: this.now(),
          },
        },
        sourceServerWorkspaceHistory: projectHistory,
      });
    });
  }

  public async renameSource(sourceServerId: string, displayName: string): Promise<void> {
    await this.initialize();
    const normalized = displayName.trim();
    if (!normalized) throw new Error("Source Server display name is required");
    await this.enqueue(async () => {
      const settings = await this.options.settingService.get();
      const servers = [...(settings.sourceServers ?? [])];
      const index = servers.findIndex((server) => server.sourceServerId === sourceServerId);
      if (index < 0) throw new Error(`Unknown Source Server: ${sourceServerId}`);
      servers[index] = { ...servers[index]!, displayName: normalized };
      await this.persistSettings({ sourceServers: servers });
    });
  }

  public async renameProfile(profileId: string, displayName: string): Promise<void> {
    await this.initialize();
    const normalized = displayName.trim();
    if (!normalized) throw new Error("Connection Profile display name is required");
    await this.enqueue(async () => {
      const settings = await this.options.settingService.get();
      const profiles = [...(settings.connectionProfiles ?? [])];
      const index = profiles.findIndex((profile) => profile.profileId === profileId);
      if (index < 0) throw new Error(`Unknown Connection Profile: ${profileId}`);
      profiles[index] = {
        ...profiles[index]!,
        displayName: normalized,
      } as ConnectionProfile;
      await this.persistSettings({
        connectionProfiles: profiles,
      });
    });
  }

  public async updateProfile(input: UpdateConnectionProfileInput): Promise<void> {
    await this.initialize();
    const profileDisplayName = input.profileDisplayName.trim();
    const sourceDisplayName = input.sourceDisplayName?.trim();
    if (!profileDisplayName) {
      throw new Error("Connection Profile display name is required");
    }
    if (input.sourceDisplayName !== undefined && !sourceDisplayName) {
      throw new Error("Source Server display name is required");
    }

    await this.enqueue(async () => {
      const settings = await this.options.settingService.get();
      const profiles = [...(settings.connectionProfiles ?? [])];
      const profileIndex = profiles.findIndex((profile) => profile.profileId === input.profileId);
      if (profileIndex < 0) {
        throw new Error(`Unknown Connection Profile: ${input.profileId}`);
      }
      const currentProfile = profiles[profileIndex]!;
      if (!isActiveProfile(currentProfile)) {
        throw new Error(`Connection Profile is retired: ${input.profileId}`);
      }
      if (currentProfile.transport !== input.target.kind) {
        throw new Error("Connection Profile transport cannot be changed");
      }

      const normalizedTarget = this.profileTargetFromRemote(input.target);
      if (
        normalizedTarget.kind === "ssh" &&
        (!normalizedTarget.host ||
          !normalizedTarget.username ||
          normalizedTarget.port === undefined ||
          !Number.isInteger(normalizedTarget.port) ||
          normalizedTarget.port <= 0 ||
          normalizedTarget.port > 65_535)
      ) {
        throw new Error("SSH connection details are invalid");
      }
      if (
        normalizedTarget.kind === "wsl" &&
        normalizedTarget.user &&
        !isValidWslUser(normalizedTarget.user)
      ) {
        throw new Error("WSL user is invalid");
      }
      if (normalizedTarget.kind === "docker" && !normalizedTarget.container) {
        throw new Error("Docker container is required");
      }
      const previousCredentials = new Map<string, string | null>();
      const rememberCredential = async (key: string) => {
        if (previousCredentials.has(key)) return;
        previousCredentials.set(key, await this.loadUsableCredential(key));
      };
      const saveCredential = async (key: string, value: string) => {
        await rememberCredential(key);
        await this.options.credentialService.save(key, value);
      };
      const deleteCredential = async (key?: string) => {
        if (!key) return;
        await rememberCredential(key);
        await this.options.credentialService.delete(key);
      };

      let nextTarget = normalizedTarget;
      try {
        if (
          currentProfile.target.kind === "ssh" &&
          normalizedTarget.kind === "ssh" &&
          input.target.kind === "ssh"
        ) {
          if (!input.sshAuthMethod) {
            throw new Error("SSH authentication method is required");
          }
          if (input.sshAuthMethod === "password") {
            const { privateKeyPath: _privateKeyPath, ...passwordTarget } = normalizedTarget;
            const passwordCredentialKey =
              currentProfile.target.passwordCredentialKey ??
              newCredentialKey(input.profileId, "password");
            const password = input.target.password?.trim();
            const savedPassword = currentProfile.target.passwordCredentialKey
              ? await this.loadUsableCredential(currentProfile.target.passwordCredentialKey)
              : null;
            if (!password && !savedPassword) {
              throw new Error("SSH password is required");
            }
            if (password) {
              await saveCredential(passwordCredentialKey, password);
            }
            await deleteCredential(currentProfile.target.privateKeyPassphraseCredentialKey);
            nextTarget = {
              ...passwordTarget,
              passwordCredentialKey,
            } as SSHProfileTarget;
          } else {
            if (!normalizedTarget.privateKeyPath?.trim()) {
              throw new Error("SSH private key path is required");
            }
            await deleteCredential(currentProfile.target.passwordCredentialKey);
            let privateKeyPassphraseCredentialKey: string | undefined;
            const privateKeyPassphrase = input.target.privateKeyPassphrase?.trim();
            if (privateKeyPassphrase) {
              privateKeyPassphraseCredentialKey =
                currentProfile.target.privateKeyPassphraseCredentialKey ??
                newCredentialKey(input.profileId, "private-key-passphrase");
              await saveCredential(privateKeyPassphraseCredentialKey, privateKeyPassphrase);
            } else if (
              currentProfile.target.privateKeyPath === normalizedTarget.privateKeyPath &&
              currentProfile.target.privateKeyPassphraseCredentialKey
            ) {
              privateKeyPassphraseCredentialKey =
                currentProfile.target.privateKeyPassphraseCredentialKey;
            } else {
              await deleteCredential(currentProfile.target.privateKeyPassphraseCredentialKey);
            }
            nextTarget = {
              ...normalizedTarget,
              ...(privateKeyPassphraseCredentialKey ? { privateKeyPassphraseCredentialKey } : {}),
            } as SSHProfileTarget;
          }
        }

        profiles[profileIndex] = {
          ...currentProfile,
          displayName: profileDisplayName,
          target: nextTarget,
          lastConnectError: undefined,
        } as ConnectionProfile;

        let servers = settings.sourceServers;
        if (sourceDisplayName !== undefined) {
          if (!currentProfile.sourceServerId) {
            throw new Error("Unidentified Connection Profile cannot rename a Source Server");
          }
          servers = [...(settings.sourceServers ?? [])];
          const serverIndex = servers.findIndex(
            (server) => server.sourceServerId === currentProfile.sourceServerId,
          );
          if (serverIndex < 0) {
            throw new Error(`Unknown Source Server: ${currentProfile.sourceServerId}`);
          }
          servers[serverIndex] = {
            ...servers[serverIndex]!,
            displayName: sourceDisplayName,
          };
        }

        // Root cause: the old management surface could only change the line alias, so changing an address meant creating a new Profile and splitting the same
        // Source's workspace/task history. Here the Profile is updated in place, with credentials and settings
        // inside the same rollback boundary, keeping profileId/sourceServerId/history all stable.
        await this.persistSettings({
          connectionProfiles: profiles,
          ...(servers ? { sourceServers: servers } : {}),
        });
      } catch (error) {
        await this.restoreCredentials(previousCredentials);
        throw error;
      }
    });
  }

  public async setPreferredProfile(sourceServerId: string, profileId: string): Promise<void> {
    await this.initialize();
    await this.enqueue(async () => {
      const settings = await this.options.settingService.get();
      const profile = (settings.connectionProfiles ?? []).find(
        (candidate) => candidate.profileId === profileId && isActiveProfile(candidate),
      );
      if (!profile || profile.sourceServerId !== sourceServerId) {
        throw new Error(`Connection Profile ${profileId} does not belong to ${sourceServerId}`);
      }
      const servers = [...(settings.sourceServers ?? [])];
      const index = servers.findIndex((server) => server.sourceServerId === sourceServerId);
      if (index < 0) throw new Error(`Unknown Source Server: ${sourceServerId}`);
      servers[index] = { ...servers[index]!, preferredProfileId: profileId };
      await this.persistSettings({ sourceServers: servers });
    });
  }

  public async resolveProfileTarget(
    profileOrId: string | ConnectionProfile,
  ): Promise<Exclude<RemoteTarget, { kind: "server" }>> {
    // The update entry passes in the already-verified same Profile, avoiding re-selecting the execution target by ID before the async credential read.
    const profile =
      typeof profileOrId === "string"
        ? (await this.snapshot()).profiles.find((candidate) => candidate.profileId === profileOrId)
        : profileOrId;
    if (!profile) throw new Error(`Unknown Connection Profile: ${profileOrId}`);
    const profileId = profile.profileId;
    if (!isActiveProfile(profile)) throw new Error(`Connection Profile is retired: ${profileId}`);
    const target = await this.resolveSilentTarget(profile);
    if (!target)
      // A plain Error loses the "human credentials needed" semantics, and the project entry cannot hand off to the wizard; the public auth code is reused.
      throw Object.assign(
        new Error(`Connection Profile requires interactive credentials: ${profileId}`),
        { code: "credentials-required" },
      );
    return target;
  }

  public async removeProfile(profileId: string): Promise<void> {
    await this.initialize();
    await this.enqueue(async () => {
      const settings = await this.options.settingService.get();
      const profiles = [...(settings.connectionProfiles ?? [])];
      const profile = profiles.find((candidate) => candidate.profileId === profileId);
      if (!profile) return;
      const credentialKeys =
        profile.target.kind === "ssh"
          ? [
              profile.target.passwordCredentialKey,
              profile.target.privateKeyPassphraseCredentialKey,
            ].filter((key): key is string => Boolean(key))
          : [];
      const previousCredentials = new Map<string, string | null>();
      try {
        for (const key of credentialKeys) {
          previousCredentials.set(key, await this.loadUsableCredential(key));
          await this.options.credentialService.delete(key);
        }
        const remainingProfiles = profiles.filter((candidate) => candidate.profileId !== profileId);
        await this.persistSettings({
          connectionProfiles: remainingProfiles,
          sourceServerWorkspaceHistory: (settings.sourceServerWorkspaceHistory ?? []).filter(
            (entry) => entry.profileId !== profileId,
          ),
          sourceServers: (settings.sourceServers ?? []).map((server) =>
            server.preferredProfileId === profileId
              ? {
                  ...server,
                  preferredProfileId: remainingProfiles.find(
                    (candidate) =>
                      isActiveProfile(candidate) &&
                      candidate.sourceServerId === server.sourceServerId,
                  )?.profileId,
                }
              : server,
          ),
        });
      } catch (error) {
        await this.restoreCredentials(previousCredentials);
        throw error;
      }
    });
  }

  public async removeSourceServer(sourceServerId: string): Promise<void> {
    await this.initialize();
    await this.enqueue(async () => {
      const settings = await this.options.settingService.get();
      const profiles = [...(settings.connectionProfiles ?? [])];
      const removedProfiles = profiles.filter(
        (profile) => profile.sourceServerId === sourceServerId,
      );
      // Idempotent no-op: when the device has no local records, return success directly with no write and no change event.
      const hasAnyRecord =
        removedProfiles.length > 0 ||
        (settings.sourceServers ?? []).some((server) => server.sourceServerId === sourceServerId) ||
        (settings.sourceServerWorkspaceHistory ?? []).some(
          (entry) => entry.sourceServerId === sourceServerId,
        ) ||
        Boolean(settings.remoteConversationWorkspaceBySourceServerId?.[sourceServerId]);
      if (!hasAnyRecord) return;
      // Why: workspace history written before identification has no sourceServerId backfilled yet, so filtering by device id alone
      // would leave orphan entries pointing at the deleted Profile; the delete surface must also cover entries of all Profiles of the deleted device.
      const removedProfileIds = new Set(removedProfiles.map((profile) => profile.profileId));
      const credentialKeys = removedProfiles.flatMap((profile) =>
        profile.target.kind === "ssh"
          ? [
              profile.target.passwordCredentialKey,
              profile.target.privateKeyPassphraseCredentialKey,
            ].filter((key): key is string => Boolean(key))
          : [],
      );
      const previousCredentials = new Map<string, string | null>();
      try {
        for (const key of credentialKeys) {
          previousCredentials.set(key, await this.loadUsableCredential(key));
          await this.options.credentialService.delete(key);
        }
        await this.persistSettings({
          connectionProfiles: profiles.filter(
            (profile) => profile.sourceServerId !== sourceServerId,
          ),
          sourceServers: (settings.sourceServers ?? []).filter(
            (server) => server.sourceServerId !== sourceServerId,
          ),
          sourceServerWorkspaceHistory: (settings.sourceServerWorkspaceHistory ?? []).filter(
            (entry) =>
              entry.sourceServerId !== sourceServerId && !removedProfileIds.has(entry.profileId),
          ),
          remoteConversationWorkspaceBySourceServerId: Object.fromEntries(
            Object.entries(settings.remoteConversationWorkspaceBySourceServerId ?? {}).filter(
              ([key]) => key !== sourceServerId,
            ),
          ),
        });
      } catch (error) {
        await this.restoreCredentials(previousCredentials);
        throw error;
      }
    });
  }

  public async markSourceUninstalled(profileId: string): Promise<void> {
    await this.initialize();
    await this.enqueue(async () => {
      const settings = await this.options.settingService.get();
      const profile = (settings.connectionProfiles ?? []).find(
        (candidate) => candidate.profileId === profileId && isActiveProfile(candidate),
      );
      if (!profile?.sourceServerId) return;
      await this.persistSettings({
        sourceServers: (settings.sourceServers ?? []).map((server) =>
          server.sourceServerId === profile.sourceServerId
            ? { ...server, installState: "uninstalled" as const }
            : server,
        ),
      });
    });
  }

  private async commitIdentityReplacement(input: {
    settings: AppSettings;
    currentProfile: ConnectionProfile;
    handshake: SourceServerHandshakeRecord;
    connectedAt: number;
  }): Promise<SourceServerHandshakeResult> {
    const previousSourceServerId = input.currentProfile.sourceServerId!;
    const newProfileId = this.createProfileId();
    if (newProfileId === input.currentProfile.profileId) {
      throw new Error("Identity replacement requires a new Connection Profile id");
    }
    const createdCredentialKeys: string[] = [];
    let target = input.currentProfile.target;
    try {
      if (input.currentProfile.target.kind === "ssh") {
        const password = input.currentProfile.target.passwordCredentialKey
          ? await this.loadUsableCredential(input.currentProfile.target.passwordCredentialKey)
          : null;
        const passphrase = input.currentProfile.target.privateKeyPassphraseCredentialKey
          ? await this.loadUsableCredential(
              input.currentProfile.target.privateKeyPassphraseCredentialKey,
            )
          : null;
        const passwordCredentialKey =
          password === null ? undefined : newCredentialKey(newProfileId, "password");
        const privateKeyPassphraseCredentialKey =
          passphrase === null
            ? undefined
            : newCredentialKey(newProfileId, "private-key-passphrase");
        if (passwordCredentialKey) {
          createdCredentialKeys.push(passwordCredentialKey);
          await this.options.credentialService.save(passwordCredentialKey, password!);
        }
        if (privateKeyPassphraseCredentialKey) {
          createdCredentialKeys.push(privateKeyPassphraseCredentialKey);
          await this.options.credentialService.save(privateKeyPassphraseCredentialKey, passphrase!);
        }
        target = {
          ...input.currentProfile.target,
          passwordCredentialKey,
          privateKeyPassphraseCredentialKey,
        };
      }

      const retiredProfile: ConnectionProfile = {
        ...input.currentProfile,
        lifecycleState: "retired",
        retiredReason: "source-reinstalled",
        retiredAt: input.connectedAt,
      };
      const newProfile: ConnectionProfile = {
        ...input.currentProfile,
        profileId: newProfileId,
        sourceServerId: input.handshake.sourceServerId,
        target,
        lifecycleState: "active",
        retiredReason: undefined,
        retiredAt: undefined,
        lastConnectedAt: input.connectedAt,
        lastConnectError: undefined,
        createdAt: input.connectedAt,
      } as ConnectionProfile;
      const profiles = (input.settings.connectionProfiles ?? []).map((profile) =>
        profile.profileId === input.currentProfile.profileId ? retiredProfile : profile,
      );
      profiles.push(newProfile);
      const defaultDisplayName = resolveDefaultSourceDisplayName(newProfile, input.handshake);
      const servers = [...(input.settings.sourceServers ?? [])];
      const oldServerIndex = servers.findIndex(
        (server) => server.sourceServerId === previousSourceServerId,
      );
      if (oldServerIndex >= 0) {
        const oldServer = servers[oldServerIndex]!;
        servers[oldServerIndex] = {
          ...oldServer,
          installState: "uninstalled",
          preferredProfileId: profiles.find(
            (profile) =>
              isActiveProfile(profile) && profile.sourceServerId === previousSourceServerId,
          )?.profileId,
        };
      }
      const newServerIndex = servers.findIndex(
        (server) => server.sourceServerId === input.handshake.sourceServerId,
      );
      const existingNewServer = newServerIndex >= 0 ? servers[newServerIndex] : undefined;
      const newServer: SourceServerRecord = {
        sourceServerId: input.handshake.sourceServerId,
        displayName: existingNewServer?.displayName ?? defaultDisplayName,
        ...(input.handshake.osUser ? { osUser: input.handshake.osUser } : {}),
        ...(input.handshake.hostname ? { hostname: input.handshake.hostname } : {}),
        lastSeenVersion: input.handshake.version,
        lastOnlineAt: input.connectedAt,
        preferredProfileId: newProfileId,
        installState: "installed",
        declaredWorkspaces: projectDeclaredWorkspaces(
          input.handshake.sourceServerId,
          input.handshake.workspaces ?? [],
          this.options.logDebug,
        ),
      };
      if (newServerIndex >= 0) servers[newServerIndex] = newServer;
      else servers.push(newServer);
      await this.persistSettings({
        connectionProfiles: profiles,
        sourceServers: servers,
        // Old history keeps the old Source/Profile identity and must not be silently rewritten with the new installation.
        sourceServerWorkspaceHistory: input.settings.sourceServerWorkspaceHistory ?? [],
      });
      return {
        identityChanged: true,
        migrationFailures: [],
        effectiveProfileId: newProfileId,
        effectiveProfile: newProfile,
      };
    } catch (error) {
      await Promise.all(
        createdCredentialKeys.map(
          async (key) => await this.options.credentialService.delete(key).catch(() => undefined),
        ),
      );
      throw error;
    }
  }

  private async migrateLegacyRemoteEntries(settings: AppSettings): Promise<void> {
    const previousCredentials = new Map<string, string | null>();
    try {
      await this.persistLegacyRemoteEntries(settings, previousCredentials);
    } catch (error) {
      // Why: the legacy migration wrote the new Profile credentials first and committed the Directory settings last; if the settings
      // write failed, a retry would generate a new profileId, leaving the old key permanently unreferenced. A failed migration must
      // restore all of this round's credential writes before returning, keeping the legacy key for the next initialization to re-migrate.
      await this.restoreCredentials(previousCredentials);
      throw error;
    }
  }

  private async persistLegacyRemoteEntries(
    settings: AppSettings,
    previousCredentials: Map<string, string | null>,
  ): Promise<void> {
    const remoteEntries = (settings.lastWorkspaceSession ?? [])
      .filter((entry) => entry.kind === "remote" && entry.target.kind !== "server")
      .map((entry) => entry as LegacySourceWorkspaceEntry);
    const groups = new Map<string, typeof remoteEntries>();
    for (const entry of remoteEntries) {
      const key = routeKey(entry);
      if (!key) continue;
      const values = groups.get(key) ?? [];
      values.push(entry);
      groups.set(key, values);
    }

    const profiles: ConnectionProfile[] = [];
    const workspaceHistory: SourceServerWorkspaceHistoryEntry[] = [];
    const shouldMigrateProfiles = !settings.connectionProfiles?.length;
    for (const entries of groups.values()) {
      const ordered = [...entries].sort((left, right) => right.lastOpenedAt - left.lastOpenedAt);
      const latest = ordered[0]!;
      const profileId = this.createProfileId();
      // An existing Profile is kept as the authoritative value of this settings patch; copying credentials for a temporary Profile
      // that is then discarded would create orphan keys even on a successful migration, so only Profiles truly entering the commit set get secrets written.
      const target = shouldMigrateProfiles
        ? await this.migrateProfileTarget(
            profileId,
            latest.target,
            previousCredentials,
            ordered.map((entry) => entry.target),
          )
        : this.profileTargetFromRemote(latest.target);
      const transport = target.kind;
      profiles.push({
        profileId,
        transport,
        target,
        displayName:
          target.kind === "ssh"
            ? (target.sshConfigAlias ?? target.host)
            : target.kind === "wsl"
              ? (target.distro ?? "WSL")
              : target.container,
        createdAt: Math.min(...entries.map((entry) => entry.lastOpenedAt)),
        lastConnectedAt:
          latest.lastConnectionStatus === "connected" ? latest.lastOpenedAt : undefined,
        lastConnectError: latest.lastConnectionError,
      } as ConnectionProfile);
      for (const entry of entries) {
        workspaceHistory.push({
          workspacePath: entry.workspacePath,
          ...(entry.workspaceIdentity ? { legacyWorkspaceIdentity: entry.workspaceIdentity } : {}),
          profileId,
          lastOpenedAt: entry.lastOpenedAt,
        });
      }
    }

    await this.persistSettings({
      sourceServers: settings.sourceServers ?? [],
      connectionProfiles: settings.connectionProfiles?.length
        ? settings.connectionProfiles
        : profiles,
      sourceServerWorkspaceHistory: settings.sourceServerWorkspaceHistory?.length
        ? settings.sourceServerWorkspaceHistory
        : workspaceHistory.sort((left, right) => left.lastOpenedAt - right.lastOpenedAt),
      sourceServerDirectoryMigrationVersion: 1,
    });
  }

  private async repairDanglingProfileCredentials(settings: AppSettings): Promise<void> {
    // Why: an old Desktop writing back settings would strip the Source Directory, and by the time the new version migrates again, the
    // empty legacy key may already have become a canonical Profile ref. Even with migrationVersion=1, audit idempotently by exact route
    // and restore the real value; never guess other connections' secrets from alias/hostname.
    const legacyEntriesByRoute = new Map<string, LegacySourceWorkspaceEntry[]>();
    for (const entry of settings.lastWorkspaceSession ?? []) {
      if (entry.kind !== "remote" || entry.target.kind === "server") continue;
      const key = routeKey(entry);
      if (!key) continue;
      const entries = legacyEntriesByRoute.get(key) ?? [];
      entries.push(entry as LegacySourceWorkspaceEntry);
      legacyEntriesByRoute.set(key, entries);
    }
    for (const entries of legacyEntriesByRoute.values()) {
      entries.sort((left, right) => right.lastOpenedAt - left.lastOpenedAt);
    }

    for (const profile of settings.connectionProfiles ?? []) {
      if (!isActiveProfile(profile) || profile.target.kind !== "ssh") continue;
      const entries = legacyEntriesByRoute.get(
        [
          "ssh",
          profile.target.host.trim().toLowerCase(),
          String(profile.target.port ?? 22),
          profile.target.username.trim(),
          profile.target.privateKeyPath?.trim() ?? "",
        ].join("\u0000"),
      );
      if (!entries?.length) continue;

      const passwordCredentialKey = profile.target.passwordCredentialKey;
      if (
        passwordCredentialKey &&
        (await this.loadUsableCredential(passwordCredentialKey)) === null
      ) {
        await this.copyFirstAvailableCredential(
          entries.flatMap((entry) =>
            entry.target.kind === "ssh" && entry.target.passwordCredentialKey
              ? [entry.target.passwordCredentialKey]
              : [],
          ),
          passwordCredentialKey,
        );
      }

      const privateKeyPassphraseCredentialKey =
        profile.target.privateKeyPath && profile.target.privateKeyPassphraseCredentialKey;
      if (
        privateKeyPassphraseCredentialKey &&
        (await this.loadUsableCredential(privateKeyPassphraseCredentialKey)) === null
      ) {
        await this.copyFirstAvailableCredential(
          entries.flatMap((entry) =>
            entry.target.kind === "ssh" &&
            entry.target.privateKeyPath &&
            entry.target.privateKeyPassphraseCredentialKey
              ? [entry.target.privateKeyPassphraseCredentialKey]
              : [],
          ),
          privateKeyPassphraseCredentialKey,
        );
      }
    }
  }

  private async migrateProfileTarget(
    profileId: string,
    target: LegacySourceWorkspaceEntry["target"],
    previousCredentials: Map<string, string | null>,
    credentialSources: readonly LegacySourceWorkspaceEntry["target"][] = [target],
  ): Promise<SSHProfileTarget | WSLProfileTarget | DockerProfileTarget> {
    if (target.kind === "ssh") {
      const nextPasswordCredentialKey = newCredentialKey(profileId, "password");
      const nextPrivateKeyPassphraseCredentialKey = newCredentialKey(
        profileId,
        "private-key-passphrase",
      );
      const passwordCopied = await this.copyFirstAvailableCredential(
        credentialSources.flatMap((candidate) =>
          candidate.kind === "ssh" && candidate.passwordCredentialKey
            ? [candidate.passwordCredentialKey]
            : [],
        ),
        nextPasswordCredentialKey,
        previousCredentials,
      );
      // The two credential kinds must be awaited in sequence: when the parallel Promise rejects early, the other's late save could land
      // past the migration rollback, recreating an unreferenced key.
      const privateKeyPassphraseCopied = target.privateKeyPath
        ? await this.copyFirstAvailableCredential(
            credentialSources.flatMap((candidate) =>
              candidate.kind === "ssh" &&
              candidate.privateKeyPath &&
              candidate.privateKeyPassphraseCredentialKey
                ? [candidate.privateKeyPassphraseCredentialKey]
                : [],
            ),
            nextPrivateKeyPassphraseCredentialKey,
            previousCredentials,
          )
        : false;
      // Why: an old snapshot could still carry the private-key passphrase ref during password authentication.
      // The passphrase belongs to the current auth method only when privateKeyPath exists; otherwise it would block the full password for no reason after migration.
      // A ref for actual private-key auth is still kept: if its value is missing, it must keep triggering interactive credentials, never silently degrade.
      return {
        kind: "ssh",
        host: target.host.trim().toLowerCase(),
        port: target.port ?? 22,
        username: target.username.trim(),
        ...(target.sshConfigAlias ? { sshConfigAlias: target.sshConfigAlias } : {}),
        ...(target.privateKeyPath ? { privateKeyPath: target.privateKeyPath } : {}),
        ...(target.assetInstallMode ? { assetInstallMode: target.assetInstallMode } : {}),
        ...(passwordCopied ? { passwordCredentialKey: nextPasswordCredentialKey } : {}),
        ...(privateKeyPassphraseCopied
          ? {
              privateKeyPassphraseCredentialKey: nextPrivateKeyPassphraseCredentialKey,
            }
          : {}),
      };
    }
    if (target.kind === "wsl") {
      return {
        kind: "wsl",
        ...(target.distro ? { distro: target.distro.trim() } : {}),
        ...(target.user ? { user: target.user.trim() } : {}),
      };
    }
    return { kind: "docker", container: target.container.trim() };
  }

  private profileTargetFromRemote(
    target: Exclude<RemoteTarget, { kind: "server" }>,
  ): SSHProfileTarget | WSLProfileTarget | DockerProfileTarget {
    if (target.kind === "ssh") {
      return {
        kind: "ssh",
        host: target.host.trim().toLowerCase(),
        port: target.port ?? 22,
        username: target.username.trim(),
        ...(target.sshConfigAlias ? { sshConfigAlias: target.sshConfigAlias } : {}),
        ...(target.privateKeyPath ? { privateKeyPath: target.privateKeyPath } : {}),
        ...(target.assetInstallMode ? { assetInstallMode: target.assetInstallMode } : {}),
      };
    }
    if (target.kind === "wsl") {
      return {
        kind: "wsl",
        ...(target.distro ? { distro: target.distro.trim() } : {}),
        ...(target.user ? { user: target.user.trim() } : {}),
      };
    }
    return { kind: "docker", container: target.container.trim() };
  }

  /** The only entry for all credential reads in the Directory: records this machine cannot decrypt are treated as "no usable value". */
  private async loadUsableCredential(key: string): Promise<string | null> {
    try {
      return await this.options.credentialService.load(key);
    } catch (error) {
      // Why: the 3.15 credentials file may hold old remote passwords this machine's key cannot decrypt. Decryption errors here used to be
      // thrown all the way up, rolling back the legacy migration without persisting the version number, so every startup failed again, the Source Directory was wholly unavailable,
      // and the sidebar was empty along with local projects. Undecryptable means the same as missing for a connection: both need interactive credentials.
      // So only that source is skipped and the original record is not deleted; other errors like file corruption or IO still fail and roll back the migration.
      // Why: after ~/.spark moves to a new machine/user, existing Profiles' passwords also cannot be decrypted; connect, startup reconnect,
      // credential top-up, edit, and delete used to read directly and throw, so one bad Profile stuck the whole batch of startup reconnects and the user could not
      // self-repair. So these reads also go through here: connect gets credentials-required; the rollback snapshot records no value,
      // and rollback deletes ciphertext this machine cannot decrypt instead of restoring it.
      if (!isCredentialDecryptError(error)) throw error;
      this.options.logWarn?.(
        "Source Directory skipped an undecryptable credential; treating it as unavailable",
      );
      return null;
    }
  }

  private async copyFirstAvailableCredential(
    sourceKeys: readonly string[],
    destinationKey: string,
    previousCredentials?: Map<string, string | null>,
  ): Promise<boolean> {
    for (const sourceKey of sourceKeys) {
      const value = await this.loadUsableCredential(sourceKey);
      if (value === null) continue;
      // Why: the old migration only looked at the newest workspace's key and still generated a new Profile ref when the source value was empty.
      // For the same route, find the first real value in lastOpenedAt order, and only a successful copy lets the caller write the reference.
      if (previousCredentials && !previousCredentials.has(destinationKey)) {
        previousCredentials.set(destinationKey, await this.loadUsableCredential(destinationKey));
      }
      await this.options.credentialService.save(destinationKey, value);
      return true;
    }
    return false;
  }

  private async persistProfileCredentials(
    profileId: string,
    target: Exclude<RemoteTarget, { kind: "server" }>,
    profileTarget: SSHProfileTarget | WSLProfileTarget | DockerProfileTarget,
  ): Promise<{
    target: SSHProfileTarget | WSLProfileTarget | DockerProfileTarget;
    rollback: () => Promise<void>;
  }> {
    if (target.kind !== "ssh" || profileTarget.kind !== "ssh") {
      return { target: profileTarget, rollback: async () => undefined };
    }
    const passwordCredentialKey = target.password?.length
      ? (profileTarget.passwordCredentialKey ?? newCredentialKey(profileId, "password"))
      : profileTarget.passwordCredentialKey;
    const privateKeyPassphraseCredentialKey = target.privateKeyPassphrase?.length
      ? (profileTarget.privateKeyPassphraseCredentialKey ??
        newCredentialKey(profileId, "private-key-passphrase"))
      : profileTarget.privateKeyPassphraseCredentialKey;
    const writes = [
      ...(target.password?.length && passwordCredentialKey
        ? [{ key: passwordCredentialKey, value: target.password }]
        : []),
      ...(target.privateKeyPassphrase?.length && privateKeyPassphraseCredentialKey
        ? [
            {
              key: privateKeyPassphraseCredentialKey,
              value: target.privateKeyPassphrase,
            },
          ]
        : []),
    ];
    const previous = new Map<string, string | null>();
    try {
      for (const write of writes) {
        previous.set(write.key, await this.loadUsableCredential(write.key));
        await this.options.credentialService.save(write.key, write.value);
      }
    } catch (error) {
      await this.restoreCredentials(previous);
      throw error;
    }
    const nextTarget: SSHProfileTarget = {
      ...profileTarget,
      ...(passwordCredentialKey ? { passwordCredentialKey } : {}),
      ...(privateKeyPassphraseCredentialKey ? { privateKeyPassphraseCredentialKey } : {}),
    };
    const changed =
      nextTarget.passwordCredentialKey !== profileTarget.passwordCredentialKey ||
      nextTarget.privateKeyPassphraseCredentialKey !==
        profileTarget.privateKeyPassphraseCredentialKey;
    return {
      target: changed ? nextTarget : profileTarget,
      rollback: async () => await this.restoreCredentials(previous),
    };
  }

  private async restoreCredentials(previous: ReadonlyMap<string, string | null>): Promise<void> {
    await Promise.all(
      [...previous].map(async ([key, value]) => {
        if (value === null) await this.options.credentialService.delete(key);
        else await this.options.credentialService.save(key, value);
      }),
    );
  }

  private async resolveSilentTarget(
    profile: ConnectionProfile,
  ): Promise<Exclude<RemoteTarget, { kind: "server" }> | null> {
    if (profile.target.kind === "wsl" || profile.target.kind === "docker") {
      return profile.target;
    }
    const password = profile.target.passwordCredentialKey
      ? await this.loadUsableCredential(profile.target.passwordCredentialKey)
      : null;
    const privateKeyPassphrase =
      profile.target.privateKeyPath && profile.target.privateKeyPassphraseCredentialKey
        ? await this.loadUsableCredential(profile.target.privateKeyPassphraseCredentialKey)
        : null;
    // Why: legacy workspace migration could leave a private-key passphrase reference without a privateKeyPath.
    // The old logic required every reference to have a value, misjudging even a complete password auth as needing interactive credentials.
    // SSH password and private key are alternatives; a silent connection is fine as long as one auth chain is complete.
    const hasPasswordAuth = Boolean(password);
    const hasPrivateKeyAuth = Boolean(
      profile.target.privateKeyPath &&
      (!profile.target.privateKeyPassphraseCredentialKey || privateKeyPassphrase),
    );
    if (!hasPasswordAuth && !hasPrivateKeyAuth) return null;
    return {
      kind: "ssh",
      host: profile.target.host,
      port: profile.target.port,
      username: profile.target.username,
      ...(profile.target.sshConfigAlias ? { sshConfigAlias: profile.target.sshConfigAlias } : {}),
      ...(hasPrivateKeyAuth && profile.target.privateKeyPath
        ? { privateKeyPath: profile.target.privateKeyPath }
        : {}),
      ...(profile.target.assetInstallMode
        ? { assetInstallMode: profile.target.assetInstallMode }
        : {}),
      ...(password ? { password } : {}),
      ...(hasPrivateKeyAuth && privateKeyPassphrase ? { privateKeyPassphrase } : {}),
    };
  }

  private async enqueue<T>(operation: () => Promise<T>): Promise<T> {
    // Why: enqueue used to fire onDidChange unconditionally after finishing, so operations with no write (already-migrated short-circuit,
    // the identity-pending zero-write branch, no-op when the target does not exist) also drove every consumer to authoritatively re-read the snapshot.
    // The event semantics are narrowed to "notify only when a persisted write truly succeeded"; writes are uniformly tagged via persistSettings.
    const run = async (): Promise<{ value: T; didPersist: boolean }> => {
      this.didPersistInCurrentOperation = false;
      const value = await operation();
      return { value, didPersist: this.didPersistInCurrentOperation };
    };
    const result = this.writeChain.then(run, run);
    this.writeChain = result.then(
      () => undefined,
      () => undefined,
    );
    const { value, didPersist } = await result;
    if (didPersist) this.changeEmitter.fire();
    return value;
  }

  /** The only entry for directory persistence writes: a successful write marks this enqueue operation as needing a change event. */
  private async persistSettings(patch: Partial<AppSettings>): Promise<void> {
    await this.options.settingService.update(patch);
    this.didPersistInCurrentOperation = true;
  }
}

function projectDeclaredWorkspaces(
  sourceServerId: string,
  workspaces: readonly SourceServerDeclaredWorkspaceWire[],
  logDebug?: (message: string) => void,
): SourceServerRecord["declaredWorkspaces"] {
  const canonicalServerIdentity = buildServerRemoteWorkspaceIdentity({
    serverId: sourceServerId,
    workspacePath: "/",
  });
  const canonicalServerId = parseRemoteWorkspaceIdentity(canonicalServerIdentity)?.sourceServerId;
  const result: NonNullable<SourceServerRecord["declaredWorkspaces"]> = [];
  const seen = new Set<string>();
  for (const workspace of workspaces) {
    const workspacePath = workspace.path.trim();
    if (!workspacePath) continue;
    const canonicalIdentity = buildServerRemoteWorkspaceIdentity({
      serverId: sourceServerId,
      workspacePath,
    });
    const parsedIdentity = workspace.workspaceIdentity
      ? parseRemoteWorkspaceIdentity(workspace.workspaceIdentity)
      : null;
    const identityIsValid =
      parsedIdentity?.kind === "server" &&
      parsedIdentity.sourceServerId === canonicalServerId &&
      parsedIdentity.workspacePath ===
        parseRemoteWorkspaceIdentity(canonicalIdentity)?.workspacePath;
    // Device records must use the device-level canonical identity; never trust line-level or cross-device identity returned by the remote.
    const workspaceIdentity =
      identityIsValid && workspace.workspaceIdentity === canonicalIdentity
        ? workspace.workspaceIdentity
        : canonicalIdentity;
    // Contract section 8.1.1: when remote identity validation fails and canonical overrides, only a debug log is recorded, no error.
    if (workspace.workspaceIdentity && workspace.workspaceIdentity !== workspaceIdentity) {
      logDebug?.(
        `Source Server declared workspace identity overridden by canonical: server=${sourceServerId} path=${workspacePath} remote=${workspace.workspaceIdentity}`,
      );
    }
    if (seen.has(workspaceIdentity)) continue;
    seen.add(workspaceIdentity);
    result.push({
      workspacePath,
      workspaceIdentity,
      ...(workspace.label ? { label: workspace.label } : {}),
    });
    if (result.length >= 20) break;
  }
  return result;
}
