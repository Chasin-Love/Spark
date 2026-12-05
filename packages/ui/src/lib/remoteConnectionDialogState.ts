import type { RemoteWizardStep } from "@/RemoteConnectionWizardChrome.js";

export interface RemoteConnectionDialogSnapshot {
  currentStep: RemoteWizardStep;
  loading: boolean;
  connectedSessionId: string | null;
}

type RemoteConnectionCompletionStatus = "success" | "error";

interface RemoteConnectionCompletionDialogState {
  open: boolean;
  step: RemoteWizardStep;
}

interface RemoteConnectionDirectoryFailureState {
  connectedSessionId: string | null;
  step: RemoteWizardStep;
}

export function isRemoteConnectionFlowActive(
  snapshot: RemoteConnectionDialogSnapshot,
): boolean {
  return snapshot.loading || Boolean(snapshot.connectedSessionId);
}

export function getRemoteConnectionCompletionDialogState(
  status: RemoteConnectionCompletionStatus,
  options?: { directToDirectory?: boolean },
): RemoteConnectionCompletionDialogState {
  return {
    // After the remote connection dialog collapsed, a finished connection updated only the internal steps without re-showing the dialog,
    // leaving the user on another page with no sight of the directory picking or the failure reason. After the connection completes, the dialog is uniformly raised to the result step.
    open: true,
    // After a successful connection, stay on the connect phase first, letting the user explicitly click "go pick a directory" to enter the next step;
    // the only exception is step 1's online-device "pick another directory" direct flow (prototype rail-foot: an existing device may go from step 1 straight to step 5),
    // which enters directory picking as soon as the link comes up, without lingering for one redundant click.
    step:
      status === "success" && options?.directToDirectory
        ? "directory"
        : "connecting",
  };
}

export function getRemoteConnectionDirectoryFailureState(params: {
  connectedSessionId: string;
  sessionStillRegistered: boolean;
}): RemoteConnectionDirectoryFailureState {
  if (params.sessionStillRegistered) {
    return {
      connectedSessionId: params.connectedSessionId,
      step: "directory",
    };
  }

  // A failed workspace initialization reclaims the unconfirmed logical session.
  // If the directory step keeps holding the old sessionId, it only ever gets empty services and shows "loading" forever.
  return {
    connectedSessionId: null,
    step: "settings",
  };
}
