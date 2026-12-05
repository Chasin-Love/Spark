import type { OAuthCachedSessionRestoreResult, UserInfo } from "@spark/shared";
import type { AlertDialogRequest } from "@/store/alertDialogStore.js";

/** Startup expiry and runtime revocation use the same login restore entry, and neither restarts the process nor keeps the avatar display. */
export async function requestOAuthReauthentication(params: {
  setUser: (user: UserInfo | null) => void;
  requestAlert: (request: AlertDialogRequest) => Promise<boolean>;
  onReauthenticationRequired: () => void;
  copy: AlertDialogRequest;
  shouldReauthenticate?: () => Promise<boolean>;
}): Promise<void> {
  if (params.shouldReauthenticate && !(await params.shouldReauthenticate())) return;
  params.setUser(null);
  await params.requestAlert(params.copy);
  // A new login may have completed during the hint wait; consume only an old expiry event whose owner is still in the signed-out state.
  if (params.shouldReauthenticate && !(await params.shouldReauthenticate())) return;
  params.onReauthenticationRequired();
}

export async function applyCachedOAuthSessionRestoreResult(params: {
  result: OAuthCachedSessionRestoreResult;
  setUser: (user: UserInfo | null) => void;
  requestAlert: (request: AlertDialogRequest) => Promise<boolean>;
  onReauthenticationRequired: () => void;
  copy: AlertDialogRequest;
  shouldReauthenticate?: () => Promise<boolean>;
}): Promise<boolean> {
  if (params.result.status === "authenticated") {
    params.setUser(params.result.userInfo);
    return true;
  }

  if (params.result.status === "reauthentication-required") {
    // The authentication fact has already expired, and the UI login state cannot wait until the user confirms the dialog to be cleared.
    await requestOAuthReauthentication(params);
  }

  return false;
}
