import {
  buildRemoteWorkspaceIdentity,
  buildServerRemoteWorkspaceIdentity,
  remoteHostIdFromWorkspaceIdentity,
  type ConnectionProfile,
  type RemoteTarget,
  stripRemoteTargetSecrets,
} from "@spark/shared";
import type { IRemoteProjectService } from "#src/remote-projects/contract.js";

function hostIdForTarget(target: RemoteTarget, sourceServerId?: string): string | null {
  return remoteHostIdFromWorkspaceIdentity(
    sourceServerId
      ? buildServerRemoteWorkspaceIdentity({ serverId: sourceServerId, workspacePath: "/" })
      : buildRemoteWorkspaceIdentity("/", target),
  );
}

export function remoteProjectHostIdForTarget(
  target: RemoteTarget,
  sourceServerId?: string,
): string {
  const hostId = hostIdForTarget(target, sourceServerId);
  if (!hostId) throw new Error("remote-project.invalid-host-identity");
  return hostId;
}

export function remoteProjectHostIdForProfile(profile: ConnectionProfile): string {
  return remoteProjectHostIdForTarget(profile.target, profile.sourceServerId);
}

/**
 * Used when enumerating lines to find member rows. Returns null when the address cannot form a member identity (for example an IPv6 host contains `:`):
 * admission has already rejected such lines before writing, and they own no member row.
 */
export function findRemoteProjectHostIdForProfile(profile: ConnectionProfile): string | null {
  return hostIdForTarget(profile.target, profile.sourceServerId);
}

/** URL transport continues to use CredentialService; the member service receives only a connection snapshot without secrets. */
export async function prepareRemoteServerConnection(input: {
  service: IRemoteProjectService;
  credentials: {
    load(key: string): Promise<string | null>;
    save(key: string, value: string): Promise<void>;
  };
  target: Extract<RemoteTarget, { kind: "server" }>;
  intent: "add" | "retain";
}) {
  const directory = await input.service.readDirectory();
  const requestedId = remoteProjectHostIdForTarget(input.target);
  const existing =
    directory.hosts.find((host) => host.id === requestedId) ??
    (!input.target.serverId
      ? directory.hosts.find(
          (host) => host.target?.kind === "server" && host.target.url === input.target.url,
        )
      : undefined);
  if (input.intent === "retain" && !existing) throw new Error("remote-project.host-removed");
  const saved = existing?.target?.kind === "server" ? existing.target : undefined;
  const id = existing?.id ?? requestedId;
  const tokenCredentialKey =
    saved?.tokenCredentialKey ?? (input.target.token ? `remote-server:${id}:token` : undefined);
  if (input.intent === "add" && input.target.token && tokenCredentialKey)
    await input.credentials.save(tokenCredentialKey, input.target.token);
  const target =
    input.intent === "retain" && saved
      ? saved
      : {
          ...stripRemoteTargetSecrets(input.target),
          ...(saved?.serverId ? { serverId: saved.serverId } : {}),
          ...(tokenCredentialKey ? { tokenCredentialKey } : {}),
        };
  const host = input.intent === "add" ? await input.service.saveHost({ id, target }) : existing!;
  if (host.target?.kind !== "server") throw new Error("remote-project.invalid-server");
  const { tokenCredentialKey: key, ...connectionTarget } = host.target;
  const token = key ? await input.credentials.load(key) : undefined;
  if (key && !token) throw new Error("remote-project.credential-unavailable");
  return {
    target: { ...connectionTarget, ...(token ? { token } : {}) },
    async commit(sourceServerId: string) {
      const bound = await input.service.bindHost({
        id: host.id,
        membershipId: host.membershipId,
        resolvedId: remoteProjectHostIdForTarget(connectionTarget, sourceServerId),
      });
      if (!bound) throw new Error("remote-project.host-removed");
    },
  };
}

/** The symmetric release of admission: when an unrecognized line is deleted or its address changed, return the local member row it reserved by address. */
export async function releaseRemoteProjectProfileHost(
  service: IRemoteProjectService,
  profile: ConnectionProfile,
  profiles: readonly ConnectionProfile[],
): Promise<void> {
  // A recognized line belongs to a device row and can be removed only through removeSourceServer.
  if (profile.sourceServerId) return;
  // Cause of the bug: an address such as IPv6 cannot form a member identity, and here the ID was once computed line by line and threw, so as long as one such line was in the list,
  // deleting or changing the address of any unfinished line failed. It was never written as a reservation, so it needs no release and takes no part in comparison.
  const id = findRemoteProjectHostIdForProfile(profile);
  if (!id) return;
  if (
    profiles.some(
      (item) => item.lifecycleState !== "retired" && findRemoteProjectHostIdForProfile(item) === id,
    )
  )
    return;
  // Address rows migrated from old versions may carry project entries visible in the sidebar; they are removed only when the user explicitly removes the connection.
  if ((await service.readDirectory()).entries.some((entry) => entry.hostId === id)) return;
  await service.removeHost(id);
}

/** Inject the existing connection manager; membership does not take on network state, retries or credential resolution. */
export function createRemoteProjectConnectionAdmission(service: IRemoteProjectService) {
  return async (input: {
    profile: ConnectionProfile;
    intent: "add" | "retain";
    confirmIdentityChange: boolean;
  }): Promise<(sourceServerId: string) => Promise<void>> => {
    const id = remoteProjectHostIdForProfile(input.profile);
    const host =
      input.intent === "add"
        ? await service.saveHost({ id, target: input.profile.target })
        : (await service.readDirectory()).hosts.find((item) => item.id === id);
    if (!host) throw new Error("remote-project.host-removed");
    return async (sourceServerId) => {
      const resolvedId = remoteProjectHostIdForProfile({ ...input.profile, sourceServerId });
      const bound = await service.bindHost({
        id: host.id,
        membershipId: host.membershipId,
        resolvedId,
        createDistinctHost: input.confirmIdentityChange,
      });
      if (!bound) throw new Error("remote-project.host-removed");
    };
  };
}
