import type { Dispatch, SetStateAction } from "react";
import type {
  AppSettings,
  BindRemoteWorkspaceSessionContextResult,
  ConnectionProfile,
  IPlatformService,
  RemoteTargetSnapshot,
  RemoteWorkspaceSessionEntry,
} from "@spark/shared";
import {
  isCredentialDecryptError,
  REMOTE_WORKSPACE_DIRECTORY_UNAVAILABLE_ERROR_CODE,
  REMOTE_WORKSPACE_DIRECTORY_UNRESPONSIVE_ERROR_CODE,
  stripRemoteTargetSecrets,
} from "@spark/shared";
import type { IServiceAccessor } from "@spark/services";
import { toast } from "@/components/ui/toast.js";
import {
  buildRemoteWorkspaceSessionMutation,
  createRemoteTargetFromSnapshot,
  resolveRemoteWorkspaceSessionIdentity,
} from "@/lib/remoteWorkspaceHistory.js";
import { logger } from "@/logger.js";
import { shouldShowStandaloneRemoteErrorToast } from "@/lib/remoteConnectionPresentation.js";
import {
  bindRemoteWorkspaceIdentity,
  bindRemoteWorkspacePath,
} from "@/store/remoteWorkspaceSessionStore.js";

type ManualReconnectRemoteWorkspaceParams = {
  sessionEntry: RemoteWorkspaceSessionEntry;
  activateTabByPath: (workspacePath: string, options?: { workspaceIdentity?: string }) => boolean;
  setReconnectingRemoteWorkspaceKeys: Dispatch<SetStateAction<string[]>>;
  loadCredential: IServiceAccessor["credentialService"]["load"];
  getSettings?: IServiceAccessor["settingService"]["get"];
  connectRemoteWorkspaceTarget: (
    target: Parameters<IPlatformService["connectRemote"]>[0],
    requestId?: string,
    context?: Parameters<IPlatformService["connectRemote"]>[2],
  ) => Promise<string>;
  bindRemoteWorkspaceScope: (
    sessionId: string,
    workspacePath: string,
    workspaceIdentity?: string,
    workspacePurpose?: "project" | "conversation",
  ) => Promise<
    Pick<BindRemoteWorkspaceSessionContextResult, "workspacePath" | "workspaceIdentity">
  >;
  disposeRemoteWorkspaceSession: (sessionId: string) => Promise<void>;
  bindRemoteWorkspacePath: typeof bindRemoteWorkspacePath;
  bindRemoteWorkspaceIdentity: typeof bindRemoteWorkspaceIdentity;
  upsertWorkspaceTab: (
    workspacePath: string,
    options?: {
      remoteSessionId?: string;
      remoteTarget?: Parameters<IPlatformService["connectRemote"]>[0];
      workspaceIdentity?: string;
      previousWorkspaceIdentity?: string;
      localWorkspacePath?: string;
      workspacePurpose?: "project" | "conversation";
    },
  ) => void;
  commitRemoteWorkspaceSessionMutation: (
    mutation: ReturnType<typeof buildRemoteWorkspaceSessionMutation>,
  ) => Promise<RemoteWorkspaceSessionEntry>;
  getRemoteSessions: () => RemoteWorkspaceSessionEntry[];
  logger: Pick<typeof logger, "warn">;
  toast: typeof toast;
  shouldKeepReconnectedWorkspace?: (
    context: Pick<RemoteWorkspaceSessionEntry, "workspacePath" | "workspaceIdentity">,
  ) => boolean;
  /** The owner session still online on the directory's current tab; returns undefined when there is none or it has become invalid. */
  readLiveWorkspaceOwner?: (
    context: Pick<RemoteWorkspaceSessionEntry, "workspacePath" | "workspaceIdentity">,
  ) => string | undefined;
  onWorkspaceActivated?: (target: {
    workspacePath: string;
    workspaceIdentity: string;
    restoreSelection?: boolean;
  }) => void;
  formatError?: (error: unknown) => string;
  options?: ReconnectRemoteWorkspaceOptions;
};

export interface SshReconnectCredentials {
  password: string | null;
  privateKeyPassphrase: string | null;
}

export interface ReconnectRemoteWorkspaceOptions {
  /** A user's in-place reconnect first checks existing credentials, and hands off to the wizard when missing; automatic recovery keeps the Host admission. */
  requireStoredCredentials?: boolean;
  activateWorkspaceAfterReconnect?: boolean;
  showErrorToast?: boolean;
  requestId?: string;
  throwOnFailure?: boolean;
  recoveryMode?: "automatic" | "manual";
  /** After the shared Host is ready, siblings reuse the initiator's credential attachment, and must not read their own history credentials again. */
  sshCredentialsOverride?: SshReconnectCredentials;
  /** The logical connect has returned, meaning the shared SSH Host is ready; workspace initialization may still continue or fail. */
  onSshHostReady?: (credentials: SshReconnectCredentials) => void;
}

/**
 * Reads the Profile secret; being undecryptable on this machine equals missing, consistent with the rule of Host `SourceServerDirectory`.
 * Bug cause: after ~/.spark moves to another machine/user, the saved password cannot be decrypted. The Renderer reads credentials directly, the decryption error propagates up,
 * and clicking a project or the settings page connection shows only a generic "Connection failed", never reaching the existing supplement-credentials branch. Other read errors propagate as usual.
 */
async function loadUsableProfileCredential(
  loadCredential: IServiceAccessor["credentialService"]["load"],
  key: string,
): Promise<string | null> {
  try {
    return await loadCredential(key);
  } catch (error) {
    if (!isCredentialDecryptError(error)) throw error;
    logger.warn("[RemoteWorkspace] The Profile credential cannot be decrypted on this machine, treating it as missing");
    return null;
  }
}

export async function loadConnectionProfileCredentials(params: {
  profile: ConnectionProfile;
  loadCredential: IServiceAccessor["credentialService"]["load"];
}): Promise<SshReconnectCredentials | null> {
  if (params.profile.target.kind !== "ssh") return null;
  const target = params.profile.target;
  if (!target.passwordCredentialKey && !target.privateKeyPassphraseCredentialKey) {
    return { password: null, privateKeyPassphrase: null };
  }
  return {
    password: target.passwordCredentialKey
      ? await loadUsableProfileCredential(params.loadCredential, target.passwordCredentialKey)
      : null,
    privateKeyPassphrase: target.privateKeyPassphraseCredentialKey
      ? await loadUsableProfileCredential(
          params.loadCredential,
          target.privateKeyPassphraseCredentialKey,
        )
      : null,
  };
}

function resolveSshReconnectSnapshot(params: {
  sessionEntry: RemoteWorkspaceSessionEntry;
  settings?: Pick<AppSettings, "connectionProfiles" | "sourceServerWorkspaceHistory">;
}): RemoteTargetSnapshot {
  const previous = params.sessionEntry.target;
  if (previous.kind !== "ssh") return previous;
  const history = params.settings?.sourceServerWorkspaceHistory?.find(
    (entry) =>
      entry.workspacePath === params.sessionEntry.workspacePath &&
      entry.workspaceIdentity === params.sessionEntry.workspaceIdentity,
  );
  if (!history) return previous;
  const profile = params.settings?.connectionProfiles?.find(
    (candidate) => candidate.profileId === history.profileId && candidate.target.kind === "ssh",
  );
  if (!profile || profile.target.kind !== "ssh") return previous;
  const target = profile.target;
  // Old history may have only a session credential reference; compatible only when the auth configuration is the same and the Profile has no new reference.
  // After changing the private key, the old password/passphrase must not be carried to the new key, and an old passphrase reference must not be misjudged as still needing credentials.
  if (
    !target.passwordCredentialKey &&
    !target.privateKeyPassphraseCredentialKey &&
    target.privateKeyPath === previous.privateKeyPath
  ) {
    return {
      ...target,
      passwordCredentialKey: previous.passwordCredentialKey,
      privateKeyPassphraseCredentialKey: previous.privateKeyPassphraseCredentialKey,
    };
  }
  return target;
}

export async function reconnectRemoteWorkspaceHistoryEntry({
  sessionEntry,
  activateTabByPath,
  setReconnectingRemoteWorkspaceKeys,
  loadCredential,
  getSettings,
  connectRemoteWorkspaceTarget,
  bindRemoteWorkspaceScope,
  disposeRemoteWorkspaceSession,
  bindRemoteWorkspacePath,
  bindRemoteWorkspaceIdentity,
  upsertWorkspaceTab,
  commitRemoteWorkspaceSessionMutation,
  getRemoteSessions,
  logger,
  toast,
  shouldKeepReconnectedWorkspace,
  readLiveWorkspaceOwner,
  onWorkspaceActivated,
  formatError,
  options,
}: ManualReconnectRemoteWorkspaceParams): Promise<void> {
  const activateWorkspaceAfterReconnect = options?.activateWorkspaceAfterReconnect ?? true;
  const showErrorToast = options?.showErrorToast ?? true;
  const fallbackWorkspaceIdentity = resolveRemoteWorkspaceSessionIdentity(sessionEntry);
  const reconnectWorkspaceKey = fallbackWorkspaceIdentity?.trim() || sessionEntry.workspacePath;

  setReconnectingRemoteWorkspaceKeys((currentKeys) =>
    currentKeys.includes(reconnectWorkspaceKey)
      ? currentKeys
      : [...currentKeys, reconnectWorkspaceKey],
  );

  let reconnectTarget = createRemoteTargetFromSnapshot(sessionEntry.target, {
    password: null,
    privateKeyPassphrase: null,
    token: null,
  });
  let resolvedWorkspacePath = sessionEntry.workspacePath;
  let resolvedWorkspaceIdentity = fallbackWorkspaceIdentity;
  try {
    const settings = getSettings ? await getSettings() : undefined;
    // Root cause: the original project reconnect took only the Profile's new credentials but kept using the session's old address,
    // so after editing the route it would connect back to the old port and be registered by the Host as a second Profile. The target and credentials must come from the same configuration.
    const targetSnapshot = resolveSshReconnectSnapshot({ sessionEntry, settings });
    const sshCredentials = options?.sshCredentialsOverride ?? {
      password:
        targetSnapshot.kind === "ssh" && targetSnapshot.passwordCredentialKey
          ? await loadUsableProfileCredential(loadCredential, targetSnapshot.passwordCredentialKey)
          : null,
      privateKeyPassphrase:
        targetSnapshot.kind === "ssh" && targetSnapshot.privateKeyPassphraseCredentialKey
          ? await loadUsableProfileCredential(
              loadCredential,
              targetSnapshot.privateKeyPassphraseCredentialKey,
            )
          : null,
    };
    const token =
      sessionEntry.target.kind === "server" && sessionEntry.target.tokenCredentialKey
        ? await loadCredential(sessionEntry.target.tokenCredentialKey)
        : null;
    reconnectTarget = createRemoteTargetFromSnapshot(targetSnapshot, {
      ...sshCredentials,
      token,
    });
    if (options?.requireStoredCredentials && reconnectTarget.kind === "ssh") {
      const expectsPassphrase =
        targetSnapshot.kind === "ssh" && targetSnapshot.privateKeyPassphraseCredentialKey;
      if (
        !sshCredentials.password &&
        (!reconnectTarget.privateKeyPath ||
          (expectsPassphrase && !sshCredentials.privateKeyPassphrase))
      ) {
        throw Object.assign(new Error("credentials-required"), { code: "credentials-required" });
      }
    }
    let sessionId: string;
    try {
      sessionId = await connectRemoteWorkspaceTarget(reconnectTarget, options?.requestId, {
        workspacePath: sessionEntry.workspacePath,
        workspaceIdentity: fallbackWorkspaceIdentity,
        connectTrigger: "reconnect",
      });
    } catch (error) {
      // These two structured errors are issued only by the Host's directory admission after the Source is already online. The initiating project being deleted
      // does not mean an SSH credential failure; first let through the siblings that reuse the same credential, then record this project's failure by its original path.
      // Bug cause: a directory read with no response for 30 seconds (unresponsive) used to not be let through, so the SSH group reconnect judged the Host
      // not ready, and not a single other project on the same device reconnected.
      if (
        reconnectTarget.kind === "ssh" &&
        error &&
        typeof error === "object" &&
        "code" in error &&
        (error.code === REMOTE_WORKSPACE_DIRECTORY_UNAVAILABLE_ERROR_CODE ||
          error.code === REMOTE_WORKSPACE_DIRECTORY_UNRESPONSIVE_ERROR_CODE)
      ) {
        options?.onSshHostReady?.(sshCredentials);
      }
      throw error;
    }
    if (reconnectTarget.kind === "ssh") {
      // Host ready and workspace initialization such as provider/task must be notified in separate stages.
      // From this moment a sibling can reuse the initiator credential to create an attachment, without waiting or reading the credential again.
      options?.onSshHostReady?.(sshCredentials);
    }
    // Bug cause (3.17.1 user feedback "device connected, session won't open"): this used to run realpath on the persisted path first.
    // When the project root is a symlink (for example /home/dev/projects/app → /data/projects/app), binding to the target path would yield
    // another identity, the retention check below would not find the corresponding tab, and would silently reclaim the just-connected session as "already removed",
    // which happens for both the automatic reattach after a device comes online and a manual reconnect. An already bound workspace takes the path of the first bind as its identity,
    // and reconnect keeps the persisted path, consistent with the project entry; an already bound path no longer gets realpath.
    // Bug cause: the Renderer used to derive identity locally from the transport target, which split from the Host-bound remote:server:*
    // authoritative identity. Here it stays consistent with the first connection: finish the Host bind first, then consume only the returned authoritative scope.
    // This bind is also the precondition for the phone remote-control bridge to pass: the bridge compares the tab's path/identity triple with the main descriptor,
    // and a missing bind, or a bind lagging behind the tab backfill, is rejected with REMOTE_WORKSPACE_IDENTITY_MISMATCH (3.12.0 could not connect to remote projects because of this).
    // bind must come before the retention check below: there must be no further await between the check and upsertWorkspaceTab, otherwise if the user removes the tab while waiting for
    // the ready ACK, a stale check result would add the workspace back.
    const boundScope = await bindRemoteWorkspaceScope(
      sessionId,
      resolvedWorkspacePath,
      undefined,
      sessionEntry.workspacePurpose ?? "project",
    );
    resolvedWorkspacePath = boundScope.workspacePath;
    resolvedWorkspaceIdentity = boundScope.workspaceIdentity;
    // Bugfix: during a manual reconnect, the user may click reconnect and then immediately remove that remote tab.
    // If one more retention check is not done here before the successful write, the workspace the user just removed would be added back.
    if (
      shouldKeepReconnectedWorkspace &&
      !shouldKeepReconnectedWorkspace({
        workspacePath: resolvedWorkspacePath,
        workspaceIdentity: resolvedWorkspaceIdentity,
      })
    ) {
      logger.warn("[Root] The remote workspace was removed during the reconnect, skipping the restore and reclaiming the session", {
        workspacePath: resolvedWorkspacePath,
      });
      await disposeRemoteWorkspaceSession(sessionId);
      return;
    }
    // Bug cause: the entry checked only before initiation whether the tab already had an owner; during the connection and Provisioning wait, sidebar navigation may have already written
    // another session for the same directory, and directly overwriting the tab here leaves the replaced session unreclaimed. Re-check by the same rule before writing:
    // when an online owner already exists, yield and reclaim this connection, consistent with the reuse rule of the project open path.
    const liveOwner = readLiveWorkspaceOwner?.({
      workspacePath: resolvedWorkspacePath,
      workspaceIdentity: resolvedWorkspaceIdentity,
    });
    if (liveOwner && liveOwner !== sessionId) {
      logger.warn("[Root] The remote workspace already has an online owner during the reconnect, yielding and reclaiming the session", {
        workspacePath: resolvedWorkspacePath,
        sessionId,
        liveOwner,
      });
      await disposeRemoteWorkspaceSession(sessionId);
      return;
    }
    bindRemoteWorkspacePath(resolvedWorkspacePath, sessionId);
    bindRemoteWorkspaceIdentity(resolvedWorkspaceIdentity, sessionId);
    upsertWorkspaceTab(resolvedWorkspacePath, {
      remoteSessionId: sessionId,
      remoteTarget: stripRemoteTargetSecrets(reconnectTarget),
      workspaceIdentity: resolvedWorkspaceIdentity,
      ...(fallbackWorkspaceIdentity !== resolvedWorkspaceIdentity
        ? { previousWorkspaceIdentity: fallbackWorkspaceIdentity }
        : {}),
      localWorkspacePath: sessionEntry.localWorkspacePath,
      workspacePurpose: sessionEntry.workspacePurpose,
    });
    if (activateWorkspaceAfterReconnect) {
      // Sidebar reconnect used to first activate a disconnected tab that has only identity and no remoteSessionId yet,
      // and the conversation provider returned null because of remote-waiting, leaving the whole right side black during the connection.
      // Services must be bound and the tab's session metadata silently backfilled first, and then the tab and draft activated in one go.
      const activated = activateTabByPath(resolvedWorkspacePath, {
        workspaceIdentity: resolvedWorkspaceIdentity,
      });
      if (activated) {
        onWorkspaceActivated?.({
          workspacePath: resolvedWorkspacePath,
          workspaceIdentity: resolvedWorkspaceIdentity,
          restoreSelection: true,
        });
      }
    }
    await commitRemoteWorkspaceSessionMutation(
      buildRemoteWorkspaceSessionMutation({
        remoteSessions: getRemoteSessions(),
        workspacePath: resolvedWorkspacePath,
        localWorkspacePath: sessionEntry.localWorkspacePath,
        workspaceIdentity: resolvedWorkspaceIdentity,
        target: reconnectTarget,
        workspacePurpose: sessionEntry.workspacePurpose,
        lastConnectionStatus: "connected",
        touchOpenedAt: true,
      }),
    );
  } catch (error) {
    const message =
      formatError?.(error) ?? (error instanceof Error ? error.message : String(error));
    logger.warn("[Root] Manual reconnect of the remote workspace failed", {
      workspacePath: resolvedWorkspacePath,
      error: message,
    });
    const reasonCode =
      error &&
      typeof error === "object" &&
      "code" in error &&
      typeof error.code === "string" &&
      error.code.trim()
        ? error.code
        : "remote-connection-unknown";
    // Bug cause: the failure record used to store only the localized copy. A wait point (such as install needed) was also written as a failure, and the original project handoff could not tell the two kinds apart,
    // so an old tab with an unrecognized route could only always reconnect, and after an ordinary failure every click silently redialed and could not open the wizard. The error code is now persisted together with the copy.
    // CR-01: a new exception may also have no valid code; write a generic failure code, to avoid it being treated again as an old record with no code and dialed repeatedly.
    await commitRemoteWorkspaceSessionMutation(
      buildRemoteWorkspaceSessionMutation({
        remoteSessions: getRemoteSessions(),
        workspacePath: resolvedWorkspacePath,
        workspaceIdentity: resolvedWorkspaceIdentity,
        target: reconnectTarget,
        lastConnectionStatus: "failed",
        lastConnectionError: message,
        lastConnectionErrorCode: reasonCode,
        touchOpenedAt: false,
      }),
    );
    // The failure fact is written back only here; the manual entry, after receiving the structured exception, decides whether to hand over to the sole wizard.
    if (showErrorToast && shouldShowStandaloneRemoteErrorToast(reasonCode)) {
      toast(message);
    }
    if (options?.throwOnFailure) {
      // The desktop reconnect button needs to swallow the exception and give feedback through toast/state persistence,
      // but phone Web remote control has RPC semantics, and the failure must be explicitly returned to the phone.
      throw error;
    }
  } finally {
    setReconnectingRemoteWorkspaceKeys((currentKeys) =>
      currentKeys.filter((key) => key !== reconnectWorkspaceKey),
    );
  }
}
