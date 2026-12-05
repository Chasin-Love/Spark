import type { RemoteConnectionOpenPreference } from "@/app-shell/types.js";
import type { RemoteConnectionPresentation } from "@/lib/remoteConnectionPresentation.js";
import { resolveRemoteConnectionPresentation } from "@/lib/remoteConnectionPresentation.js";
import type { ReconnectRemoteWorkspaceOptions } from "@/root/reconnectRemoteWorkspaceHistoryEntry.js";
import { getErrorMessage } from "@/lib/errorMessage.js";
import {
  getSourceServerUpdateTarget,
  hostRemoteWorkspaceConnectFailedResponseSchema,
} from "@spark/shared";

/** Dispatches only the user intent; connection state, failures and logs still belong to Root/Host, and the wizard takes over only flows that need interaction. */
export async function requestRemoteProjectConnection({
  preference,
  presentation,
  failure,
  reconnect,
  openWizard,
  isCurrent = () => true,
}: {
  preference: RemoteConnectionOpenPreference;
  presentation: RemoteConnectionPresentation;
  failure?: RemoteConnectionOpenPreference["initialFailure"];
  reconnect: (options: ReconnectRemoteWorkspaceOptions) => Promise<void>;
  openWizard: (preference: RemoteConnectionOpenPreference) => void;
  isCurrent?: () => boolean;
}) {
  if (!isCurrent()) return;
  const target = preference.preferredTarget;
  // The Profile can be edited while the original project waits for reconnect; the handoff must carry the target from before the wait, and must not re-select the address.
  const failedTarget =
    target &&
    target.kind !== "server" &&
    (target.kind !== "wsl" || (target.distro?.trim() && target.user?.trim()))
      ? getSourceServerUpdateTarget(target)
      : undefined;
  if (presentation.status === "failed" || presentation.status === "pending") {
    const waitingCode: Partial<Record<RemoteConnectionPresentation["primaryAction"], string>> = {
      install: "source-server-install-required",
      "update-server": "source-server-upgrade-required",
      "update-desktop": "source-server-upgrade-required",
      "confirm-identity": "source-server-identity-change-pending",
      credentials: "credentials-required",
    };
    const code = failure?.code ?? waitingCode[presentation.primaryAction];
    openWizard({
      ...preference,
      initialFailure: {
        message: failure?.message ?? "",
        ...(code === "source-server-upgrade-required" && failedTarget ? { failedTarget } : {}),
        ...failure,
        code,
      },
    });
    return;
  }
  try {
    await reconnect({
      activateWorkspaceAfterReconnect: false,
      showErrorToast: false,
      throwOnFailure: true,
      requireStoredCredentials: true,
    });
  } catch (error) {
    if (!isCurrent()) return;
    const code =
      error && typeof error === "object" && "code" in error ? String(error.code) : undefined;
    if (
      resolveRemoteConnectionPresentation({ errorCode: code, error: getErrorMessage(error) })
        .status === "pending"
    ) {
      const profileId =
        error &&
        typeof error === "object" &&
        "profileId" in error &&
        typeof error.profileId === "string"
          ? error.profileId
          : undefined;
      const resolvedWslTarget =
        hostRemoteWorkspaceConnectFailedResponseSchema.shape.resolvedWslTarget.safeParse(
          (code === "source-server-install-required" ||
            code === "source-server-upgrade-required") &&
            error &&
            typeof error === "object" &&
            "resolvedWslTarget" in error
            ? error.resolvedWslTarget
            : undefined,
        );
      openWizard({
        ...preference,
        // Bug cause (defect A, ZCT-2113085028132474880): when a migrated SSH Profile has no sourceServerId yet,
        // the entry cannot find the route and hands over only a target with no credentials; after the wizard confirms the install it dials with empty auth and reports "SSH authentication failed".
        // The profileId of the Host wait point is the actual operating route, so hand over the exact Profile per the spec, and the wizard will first load its credentials.
        // WSL/Docker targets carry no credentials and keep the original target handoff.
        ...(profileId && target?.kind === "ssh" ? { preferredProfileId: profileId } : {}),
        initialFailure: {
          code,
          message: getErrorMessage(error),
          ...(profileId ? { profileId } : {}),
          ...(code === "source-server-upgrade-required" && failedTarget ? { failedTarget } : {}),
          ...(resolvedWslTarget.success && resolvedWslTarget.data
            ? {
                resolvedWslTarget: resolvedWslTarget.data,
                ...(code === "source-server-upgrade-required"
                  ? { failedTarget: getSourceServerUpdateTarget(resolvedWslTarget.data) }
                  : {}),
              }
            : {}),
        },
      });
    }
    // An ordinary failure has already been written back to the project row by the reconnect owner; no popup before the user looks, and no more requests are made.
  }
}
