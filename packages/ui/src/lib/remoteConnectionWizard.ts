import type {
  ConnectionProfile,
  RemoteAssetInstallMode,
  RemoteTarget,
  SourceServerManagementSnapshot,
} from "@spark/shared";
import { isValidWslUser, normalizeRemoteResourcePackageSelection } from "@spark/shared";
import type { SSHAuthMethod } from "@/hooks/useRemoteConnectionForm.js";
import type { RemoteWizardStep } from "@/RemoteConnectionWizardChrome.js";

type WizardIntlLike = {
  formatMessage: (descriptor: { id: string }, values?: Record<string, string>) => string;
};

export interface RemoteConnectionFormSnapshot {
  kind: RemoteTarget["kind"];
  host: string;
  port: string;
  username: string;
  sshAuthMethod: SSHAuthMethod;
  assetInstallMode?: RemoteAssetInstallMode;
  selectedSshConfigAlias?: string | null;
  password: string;
  privateKeyPath: string;
  privateKeyPassphrase: string;
  wslDistro: string;
  wslUser?: string;
  dockerContainer: string;
  manualDockerContainer?: string;
  serverUrl?: string;
  serverName?: string;
  serverToken?: string;
  serverWorkspacePath?: string;
}

export function getRemoteWizardStepCopy(
  intl: WizardIntlLike,
  step: RemoteWizardStep,
  kind: RemoteTarget["kind"],
  context?: {
    /** The line name (SSH alias / the line's displayName); the default fallback user@host:port is assembled by the caller and passed in. */
    lineName?: string;
    /** The recognized device name, used in step 4's success subtitle and step 5's "pick a directory on {device}". */
    deviceName?: string;
    connectionReady?: boolean;
    hasError?: boolean;
    updating?: boolean;
    cancelled?: boolean;
  },
) {
  switch (step) {
    case "device":
      return {
        title: intl.formatMessage({ id: "remote.deviceStepTitle" }),
        description: intl.formatMessage({ id: "remote.deviceStepDescription" }),
      };
    case "settings":
      // The form screen no longer shows the explanation sentence; the header became a live target preview (RDUX-27).
      return {
        title: intl.formatMessage({ id: "remote.settingsStepTitle" }),
        description: "",
      };
    case "connecting": {
      // A needs-upgrade error is kept for restoring after a cancel; during the update, the current operation is shown first, so no stale failure subtitle is carried along.
      const description = context?.cancelled
        ? intl.formatMessage({ id: "remote.connectionCancelled" })
        : context?.updating
          ? intl.formatMessage({ id: "remote.connectingSubtitleUpdating" })
          : context?.hasError
            ? intl.formatMessage({ id: "remote.connectingSubtitleFailed" })
            : context?.connectionReady
              ? intl.formatMessage(
                  { id: "remote.connectingSubtitleConnected" },
                  {
                    device:
                      context.deviceName ??
                      context.lineName ??
                      intl.formatMessage({ id: `remote.kind.${kind}` }),
                  },
                )
              : intl.formatMessage(
                  { id: "remote.connectingStepDescription" },
                  {
                    method: context?.lineName ?? intl.formatMessage({ id: `remote.kind.${kind}` }),
                  },
                );
      return {
        title: intl.formatMessage({ id: "remote.connectingStepTitle" }),
        description,
      };
    }
    case "directory":
      return {
        title: intl.formatMessage({ id: "remote.selectDirectoryTitle" }),
        description: intl.formatMessage(
          { id: "remote.selectDirectoryDescription" },
          {
            // The prototype subtitle is "pick a directory on dev as the workspace": pass the device name, not the connection-method name.
            method:
              context?.deviceName ??
              context?.lineName ??
              intl.formatMessage({ id: `remote.kind.${kind}` }),
          },
        ),
      };
  }
}

export function findPreferredSourceConnectionProfile(
  snapshot: Pick<SourceServerManagementSnapshot, "servers" | "profiles">,
  sourceServerId: string,
): ConnectionProfile | undefined {
  const server = snapshot.servers.find((candidate) => candidate.sourceServerId === sourceServerId);
  if (!server) return undefined;

  const activeProfiles = snapshot.profiles.filter(
    (profile) => profile.sourceServerId === sourceServerId && profile.lifecycleState !== "retired",
  );
  return (
    activeProfiles.find((profile) => profile.profileId === server.preferredProfileId) ??
    activeProfiles[0]
  );
}

/** The fields that can show an inline error in the form; the order is the page's top-to-bottom order. */
export type RemoteFormField =
  | "host"
  | "port"
  | "username"
  | "password"
  | "privateKey"
  | "docker"
  | "wslUser"
  | "serverUrl";

export interface RemoteFormFieldError {
  field: RemoteFormField;
  message: string;
}

function isInvalidPort(port: string): boolean {
  return Boolean(port) && (!/^\d+$/u.test(port) || Number(port) < 1 || Number(port) > 65535);
}

/**
 * The single rule source of form validation: returns all field errors in page order.
 * Both the new-connection wizard and the edit-connection dialog render inline errors from it, and buildRemoteTarget takes only the first one to block a submit.
 */
export function collectRemoteFormFieldErrors(
  intl: WizardIntlLike,
  snapshot: RemoteConnectionFormSnapshot,
  options: {
    /** When editing a connection with a saved password, an empty password means keep the saved credential. */
    passwordOptional?: boolean;
  } = {},
): RemoteFormFieldError[] {
  const errors: RemoteFormFieldError[] = [];
  const add = (field: RemoteFormField, id: string) =>
    errors.push({ field, message: intl.formatMessage({ id }) });
  switch (snapshot.kind) {
    case "ssh":
      if (!snapshot.host.trim()) add("host", "ssh.validation.hostRequired");
      if (isInvalidPort(snapshot.port.trim())) add("port", "ssh.validation.port");
      if (!snapshot.username.trim()) add("username", "ssh.validation.usernameRequired");
      if (
        snapshot.sshAuthMethod === "password" &&
        !snapshot.password &&
        !options.passwordOptional
      ) {
        add("password", "ssh.validation.passwordRequired");
      }
      if (snapshot.sshAuthMethod === "privateKey" && !snapshot.privateKeyPath.trim()) {
        add("privateKey", "ssh.validation.privateKeyRequired");
      }
      break;
    case "docker":
      if (!(snapshot.manualDockerContainer?.trim() || snapshot.dockerContainer.trim())) {
        add("docker", "docker.validation.required");
      }
      break;
    case "wsl": {
      const wslUser = snapshot.wslUser?.trim();
      if (wslUser && !isValidWslUser(wslUser)) add("wslUser", "wsl.validation.invalidUser");
      break;
    }
    case "server": {
      const url = snapshot.serverUrl?.trim() ?? "";
      if (!url) {
        add("serverUrl", "server.validation.urlRequired");
      } else {
        try {
          new URL(url);
        } catch {
          add("serverUrl", "server.validation.invalidUrl");
        }
      }
      break;
    }
  }
  return errors;
}

/** The form header's live target preview, isomorphic with the connect page header's monospaced target; returns null while key fields are missing. */
export function formatRemoteDraftPreview(snapshot: RemoteConnectionFormSnapshot): string | null {
  switch (snapshot.kind) {
    case "ssh": {
      const host = snapshot.host.trim();
      if (!host) return null;
      return `${snapshot.username.trim() || "user"}@${host}:${snapshot.port.trim() || 22}`;
    }
    case "docker":
      return snapshot.manualDockerContainer?.trim() || snapshot.dockerContainer.trim() || null;
    case "wsl":
      return snapshot.wslDistro.trim() || null;
    case "server":
      return snapshot.serverUrl?.trim() || null;
  }
}

export function buildRemoteTarget(
  intl: WizardIntlLike,
  snapshot: RemoteConnectionFormSnapshot,
): { target?: RemoteTarget; errorMessage?: string } {
  const [firstError] = collectRemoteFormFieldErrors(intl, snapshot);
  if (firstError) return { errorMessage: firstError.message };
  switch (snapshot.kind) {
    case "ssh": {
      const sshConfigAlias = snapshot.selectedSshConfigAlias?.trim();
      // Bugfix: validation reads the trimmed port; this once read the raw value, so entering only spaces passed validation while Number("   ") gave 0,
      // and the request was rejected by the main process's schema. Construction and validation read the same trimmed value, and blank counts as unfilled (default 22).
      const port = snapshot.port.trim();

      return {
        target: {
          kind: "ssh",
          host: snapshot.host.trim(),
          port: port ? Number(port) : undefined,
          username: snapshot.username.trim(),
          ...(sshConfigAlias ? { sshConfigAlias } : {}),
          assetInstallMode: snapshot.assetInstallMode,
          ...(snapshot.sshAuthMethod === "password" && snapshot.password
            ? { password: snapshot.password }
            : {}),
          ...(snapshot.sshAuthMethod === "privateKey" && snapshot.privateKeyPath
            ? { privateKeyPath: snapshot.privateKeyPath }
            : {}),
          ...(snapshot.sshAuthMethod === "privateKey" && snapshot.privateKeyPassphrase
            ? { privateKeyPassphrase: snapshot.privateKeyPassphrase }
            : {}),
        },
      };
    }
    case "docker": {
      // The running Docker list may be incomplete because a probe failed or a refresh lagged.
      // Manual input must stay independent of the dropdown selection; on submit the manual input wins, and an empty value falls back to the dropdown selection.
      const dockerContainer =
        snapshot.manualDockerContainer?.trim() || snapshot.dockerContainer.trim();

      return {
        target: {
          kind: "docker",
          container: dockerContainer,
        },
      };
    }
    case "wsl": {
      const wslUser = snapshot.wslUser?.trim();
      return {
        target: {
          kind: "wsl",
          distro: snapshot.wslDistro || undefined,
          ...(wslUser ? { user: wslUser } : {}),
        },
      };
    }
    case "server": {
      const url = snapshot.serverUrl?.trim() ?? "";
      const name = snapshot.serverName?.trim();
      const token = snapshot.serverToken?.trim();
      const workspacePath = snapshot.serverWorkspacePath?.trim();

      return {
        target: {
          kind: "server",
          url,
          ...(name ? { name } : {}),
          ...(token ? { token } : {}),
          ...(workspacePath ? { workspacePath } : {}),
        },
      };
    }
  }
}

export function withDefaultRemoteResourcePackages(target: RemoteTarget): RemoteTarget {
  if (target.kind !== "ssh") {
    return target;
  }

  return {
    ...target,
    resourcePackages: {
      // The current branch keeps only one Spark Agent, and letting the SSH wizard have the user pick a resource bundle by hand would produce a meaningless fork.
      // Here it uniformly goes with the default active resource set, and an old selection passed in by a historical reconnect no longer affects the deploy scope.
      selectedPackageIds: normalizeRemoteResourcePackageSelection(),
    },
  };
}

/** Converts a saved line into a credential-free connection target; the credential is still authoritatively resolved by the Host Directory. */
export function buildRemoteTargetFromProfile(
  profile: ConnectionProfile,
): Exclude<RemoteTarget, { kind: "server" }> {
  switch (profile.target.kind) {
    case "ssh":
      return {
        kind: "ssh",
        host: profile.target.host,
        ...(profile.target.port ? { port: profile.target.port } : {}),
        username: profile.target.username,
        ...(profile.target.sshConfigAlias ? { sshConfigAlias: profile.target.sshConfigAlias } : {}),
        ...(profile.target.privateKeyPath ? { privateKeyPath: profile.target.privateKeyPath } : {}),
        ...(profile.target.assetInstallMode
          ? { assetInstallMode: profile.target.assetInstallMode }
          : {}),
      };
    case "wsl":
      return {
        kind: "wsl",
        ...(profile.target.distro ? { distro: profile.target.distro } : {}),
        ...(profile.target.user ? { user: profile.target.user } : {}),
      };
    case "docker":
      return { kind: "docker", container: profile.target.container };
  }
}

export function profileMatchesRemoteTarget(
  profile: ConnectionProfile,
  target: Exclude<RemoteTarget, { kind: "server" }>,
): boolean {
  if (profile.target.kind !== target.kind) return false;
  switch (target.kind) {
    case "ssh":
      return (
        profile.target.kind === "ssh" &&
        profile.target.host === target.host &&
        (profile.target.port ?? 22) === (target.port ?? 22) &&
        profile.target.username === target.username &&
        (profile.target.sshConfigAlias?.trim() ?? "") === (target.sshConfigAlias?.trim() ?? "")
      );
    case "wsl":
      return (
        profile.target.kind === "wsl" &&
        (profile.target.distro?.trim() ?? "") === (target.distro?.trim() ?? "") &&
        (profile.target.user?.trim() ?? "") === (target.user?.trim() ?? "")
      );
    case "docker":
      return profile.target.kind === "docker" && profile.target.container === target.container;
  }
}

export function findSourceServerUpgradeProfileId(
  snapshot: SourceServerManagementSnapshot,
  target: Exclude<RemoteTarget, { kind: "server" }>,
  failedProfileId?: string,
  upgradeTarget: "controller" | "server" = "server",
): string | null {
  const requiredByProfileId = new Map(
    snapshot.states
      .filter(
        (state) =>
          state.state === "needs-upgrade" &&
          state.upgradeTarget === upgradeTarget &&
          state.updateAvailability === "required",
      )
      .map((state) => [state.profileId, state.updatedAt]),
  );
  return (
    snapshot.profiles
      .filter(
        (profile) =>
          (!failedProfileId || profile.profileId === failedProfileId) &&
          profile.lifecycleState !== "retired" &&
          requiredByProfileId.has(profile.profileId) &&
          profileMatchesRemoteTarget(profile, target),
      )
      .toSorted(
        (left, right) =>
          (requiredByProfileId.get(right.profileId) ?? 0) -
          (requiredByProfileId.get(left.profileId) ?? 0),
      )[0]?.profileId ?? null
  );
}

/** The SSH target split out of text pasted into the host box; the missing fields are left for the user to keep filling. */
export interface SshPasteTarget {
  host: string;
  username?: string;
  port?: string;
}

function parsePort(value: string | undefined): string | undefined | null {
  if (value == null) return undefined;
  if (!/^\d+$/u.test(value)) return null;
  const port = Number(value);
  return port >= 1 && port <= 65535 ? String(port) : null;
}

function parseUserHostPort(value: string): SshPasteTarget | null {
  // Bugfix: the username once allowed ":" and "/", so `ssh://user@host` split out the username `ssh://user`,
  // and `user:password@host` filled the password into the username. These two kinds are out of recognition scope; with the two characters excluded from the username, paste as is.
  const match = /^(?:([^@\s:/]+)@)?(\[[^\]\s]+\]|[^:@\s[\]/]+)(?::([^:\s]+))?$/u.exec(value);
  if (!match) return null;
  const [, username, rawHost = "", rawPort] = match;
  const port = parsePort(rawPort);
  if (port === null) return null;
  const host = rawHost.startsWith("[") ? rawHost.slice(1, -1) : rawHost;
  return {
    host,
    ...(username ? { username } : {}),
    ...(port ? { port } : {}),
  };
}

/**
 * Recognizes only `user@host`, `user@host:port`, `ssh [-p N] user@host [-p N]` (including `[IPv6]:port`).
 * Anything else returns null and the caller lets the browser paste it as is; a bare hostname has nothing to split and likewise returns null.
 */
export function parseSshPasteTarget(text: string): SshPasteTarget | null {
  const trimmed = text.trim();
  const sshMatch = /^ssh\s+(.+)$/u.exec(trimmed);
  if (sshMatch) {
    const tokens = sshMatch[1]!.split(/\s+/u);
    let target: string | undefined;
    let portToken: string | undefined;
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index]!;
      if (token === "-p") {
        portToken = tokens[index + 1];
        if (portToken == null) return null;
        index += 1;
      } else if (token.startsWith("-") || target) {
        // Other ssh options may change the target's semantics (-i, -J, for example); do not guess, paste as is.
        return null;
      } else {
        target = token;
      }
    }
    if (!target) return null;
    const parsed = parseUserHostPort(target);
    const port = parsePort(portToken);
    if (!parsed || port === null) return null;
    return port ? { ...parsed, port } : parsed;
  }
  const parsed = parseUserHostPort(trimmed);
  if (!parsed || (!parsed.username && !parsed.port)) return null;
  return parsed;
}
