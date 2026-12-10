// The unified parsing tool for the remote workspace identity (the Workspace Identity constraint: construction and parsing
// must reuse the unified tool, and business code is forbidden to hand-write concatenation/splitting rules).
// The construction side (the dual): buildRemoteWorkspaceIdentity in
// packages/ui/src/lib/remoteWorkspaceHistory.ts -- the format contract:
//   remote:ssh:<host>:<port>:<username>:<posixPath>
//   remote:wsl:<distro>[:<user>]:<posixPath>
//   remote:docker:<container>:<posixPath>
// the path segment is normalized by normalizeWorkspacePathForIdentity (separators -> "/", trailing slash removed,
// empty -> "/"), so it always starts with "/"; the authority segments contain no "/" (the legal character sets of host lowercase, port digits,
// docker container names / wsl distribution names contain neither ":" nor "/").
// The consumer: the workspaceId of CLI v4 createSession (in a remote pane workspaceKey =
// identity) needs to restore the real workspacePath as the session workingDirectory.
import type { RemoteTarget } from "./remoteTarget.js";

export type RemoteWorkspaceIdentityKind = "ssh" | "wsl" | "docker" | "server";

export interface ParsedRemoteWorkspaceIdentity {
  kind: RemoteWorkspaceIdentityKind;
  /** The stable Source Server id when kind=server. */
  sourceServerId?: string;
  /** The real remote path (in posix-normalized form). */
  workspacePath: string;
}

const REMOTE_IDENTITY_PREFIX = "remote:";

/** The number of required authority segments (excluding kind): ssh = host/port/username, and other remote types = a single segment. */
const AUTHORITY_SEGMENTS: Record<RemoteWorkspaceIdentityKind, number> = {
  ssh: 3,
  wsl: 1,
  docker: 1,
  server: 1,
};

function isRemoteWorkspaceIdentityKind(value: string): value is RemoteWorkspaceIdentityKind {
  return value === "ssh" || value === "wsl" || value === "docker" || value === "server";
}

function normalizeWorkspacePathForIdentity(workspacePath: string): string {
  const normalized = workspacePath.replace(/\\/g, "/").replace(/\/+/g, "/");
  const trimmed = normalized.replace(/^\/+|\/+$/g, "");
  return `/${trimmed}`;
}

function resolveServerIdentityId(target: Extract<RemoteTarget, { kind: "server" }>): string {
  const explicit = target.serverId?.trim() || target.name?.trim();
  if (explicit) {
    return explicit;
  }
  try {
    return new URL(target.url.trim()).host;
  } catch {
    return target.url.trim();
  }
}

function normalizeServerIdForIdentity(serverId: string): string {
  const normalized = serverId
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!normalized) {
    throw new Error("serverId must contain at least one identity-safe character");
  }
  return normalized;
}

export interface BuildServerRemoteWorkspaceIdentityOptions {
  serverId: string;
  workspacePath: string;
}

export function buildServerRemoteWorkspaceIdentity(
  options: BuildServerRemoteWorkspaceIdentityOptions,
): string {
  const serverId = normalizeServerIdForIdentity(options.serverId);
  const workspacePath = normalizeWorkspacePathForIdentity(options.workspacePath);
  return `${REMOTE_IDENTITY_PREFIX}server:${serverId}:${workspacePath}`;
}

/**
 * Uniformly construct the remote workspace identity. Host, Main and UI are forbidden to concatenate the authority themselves;
 * `workspacePath` enters the identity key only after being normalized here, and the actual IO still uses the caller's original path.
 */
export function buildRemoteWorkspaceIdentity(workspacePath: string, target: RemoteTarget): string {
  const normalizedPath = normalizeWorkspacePathForIdentity(workspacePath);
  switch (target.kind) {
    case "ssh":
      return `remote:ssh:${target.host.trim().toLowerCase()}:${target.port ?? 22}:${target.username.trim()}:${normalizedPath}`;
    case "wsl": {
      const distro = target.distro?.trim() || "default";
      const user = target.user?.trim();
      return user
        ? `remote:wsl:${distro}:${user}:${normalizedPath}`
        : `remote:wsl:${distro}:${normalizedPath}`;
    }
    case "docker":
      return `remote:docker:${target.container}:${normalizedPath}`;
    case "server":
      return buildServerRemoteWorkspaceIdentity({
        serverId: resolveServerIdentityId(target),
        workspacePath: normalizedPath,
      });
  }
}

/**
 * Parse a remote workspace identity; an invalid or non-remote identity returns null (the caller falls back to
 * "handle by the local workspacePath"). Only workspacePath is extracted; the authority details
 * (host/port etc.) mean nothing to the consumer (the CLI runs on the remote machine) and are not passed through.
 */
export function parseRemoteWorkspaceIdentity(
  identity: string,
): ParsedRemoteWorkspaceIdentity | null {
  if (!identity.startsWith(REMOTE_IDENTITY_PREFIX)) {
    return null;
  }
  const rest = identity.slice(REMOTE_IDENTITY_PREFIX.length);
  const kindEnd = rest.indexOf(":");
  if (kindEnd <= 0) {
    return null;
  }
  const kind = rest.slice(0, kindEnd);
  if (!isRemoteWorkspaceIdentityKind(kind)) {
    return null;
  }
  // Consume the authority segment by segment; the path segment may contain ":" (POSIX paths allow it in theory),
  // so the whole string cannot be split; advance segment by segment and take the whole remainder as the path.
  let cursor = kindEnd + 1;
  let sourceServerId: string | undefined;
  for (let i = 0; i < AUTHORITY_SEGMENTS[kind]; i++) {
    // An SSH username may contain a colon; truncating at a single colon would make connection admission and directory state reads wrongly report the identity as invalid.
    // The third segment closes at the ":/" before the absolute path, keeping the original identity string and username, and not changing credentials or stored keys.
    const separator = kind === "ssh" && i === 2 ? ":/" : ":";
    const next = rest.indexOf(separator, cursor);
    if (next <= cursor) {
      return null;
    }
    if (kind === "server" && i === 0) sourceServerId = rest.slice(cursor, next);
    cursor = next + 1;
  }
  // The WSL identity adds an optional user segment to tell the default user from an explicit user; the old parser
  // still consumed only the distro, so the user was misread as the path and the whole identity failed to parse. The remote path
  // must start with "/", so the legacy no-user format and the explicit-user format can be told apart unambiguously.
  if (kind === "wsl" && rest[cursor] !== "/") {
    const userEnd = rest.indexOf(":", cursor);
    if (userEnd <= cursor) {
      return null;
    }
    cursor = userEnd + 1;
  }
  const workspacePath = rest.slice(cursor);
  if (!workspacePath.startsWith("/")) {
    return null;
  }
  return { kind, workspacePath, ...(sourceServerId ? { sourceServerId } : {}) };
}

/**
 * The remote identity used in identity-authorized scenarios (Hook Trust): it keeps the host namespace of the caller's remote identity,
 * and the path is always the actual execution directory workspacePath. An identity without the `remote:` prefix returns null, for the caller to handle by local rules.
 *
 * Reason for the fix (CR-01): it used to fall back to the bare local path when the identity path and the execution directory disagreed, so a remote request could hit an existing local
 * authorization, and different servers could land on the same key. A remote identity must never enter the local namespace;
 * with the path now taken from the execution directory, non-canonical forms such as `..` in the identity no longer affect the result.
 * An identity with the `remote:` prefix that fails to parse is returned as is (round 3 CR-01): it likewise must not fall into the local namespace;
 * the raw string cannot equal a valid remote key or a local path and only hits its own record, consistent with the handling of non-empty identities before the fix.
 */
export function remoteWorkspaceTrustIdentity(
  identity: string,
  workspacePath: string,
): string | null {
  if (!identity.startsWith(REMOTE_IDENTITY_PREFIX)) return null;
  const hostId = remoteHostIdFromWorkspaceIdentity(identity);
  return hostId === null ? identity : buildRemoteHostWorkspaceIdentity(hostId, workspacePath);
}

/** Whether the identity is a remote workspace identity (parseable by parseRemoteWorkspaceIdentity). */
export function isRemoteWorkspaceIdentity(identity: string): boolean {
  return parseRemoteWorkspaceIdentity(identity) !== null;
}

/** The host identity of a virtual project; the path is trimmed only in the unified identity module, and the business layer must not split the authority itself. */
export function remoteHostIdFromWorkspaceIdentity(identity: string): string | null {
  const parsed = parseRemoteWorkspaceIdentity(identity);
  return parsed ? identity.slice(0, -(parsed.workspacePath.length + 1)) : null;
}

/** Build the directory identity from a registered Host identity; business modules must not concatenate or parse the authority. */
export function buildRemoteHostWorkspaceIdentity(hostId: string, workspacePath: string): string {
  const identity = `${hostId}:${normalizeWorkspacePathForIdentity(workspacePath)}`;
  if (remoteHostIdFromWorkspaceIdentity(identity) !== hostId)
    throw new Error("Invalid remote host identity");
  return identity;
}
