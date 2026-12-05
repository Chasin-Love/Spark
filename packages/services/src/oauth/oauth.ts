import type {
  OAuthCachedSessionRestoreResult,
  OAuthAccountAvailability,
  OAuthWebsiteSession,
  OAuthCallbackResult,
  OAuthProviderId,
  OAuthProviderMeta,
  OAuthSessionState,
  OAuthStartResponse,
  UserInfo,
} from "@spark/shared";
import { ServiceChannels } from "@spark/shared";
import type { Event } from "@spark/rpc";
import { createServiceDescriptor } from "../descriptors.js";

/**
 * OAuth authentication service
 *
 * Runs in the host process and is responsible for all the business logic of the OAuth flow:
 * provider management, state lifecycle, token exchange, credential storage.
 */
export interface IOAuthService {
  /** Published after the credential change completes, earlier than provider cleanup and the caller's UI/settings post-processing. */
  readonly onDidChangeSession: Event<OAuthSessionState>;

  /** Gets the list of available providers (returns only enabled=true) */
  getProviders(): Promise<OAuthProviderMeta[]>;

  /** Gets the current active provider */
  getActiveProvider(): Promise<OAuthProviderId | null>;

  /** Returns only the plan capability of the current principal, not exposing credentials. */
  getAccountAvailability(): Promise<OAuthAccountAvailability>;

  /** Atomically reads the handoff material of a trusted embedded web page; does not return the associated business credentials. */
  getWebsiteSession(): Promise<OAuthWebsiteSession | null>;

  /** Safely supplements the association of the current principal; a failure does not clear the existing login. */
  refreshAccountProfile(
    expected?: Pick<OAuthAccountAvailability, "loginProvider" | "userId" | "sessionRevision">,
  ): Promise<OAuthAccountAvailability>;

  /** Restores the session display state from the local cache at startup: returns user info on success, with no remote token verification */
  restoreCachedSession(): Promise<UserInfo | null>;

  /** Restores the local display state, and distinguishes never logged in from needing re-authentication after the JWT expired. */
  restoreCachedSessionState(): Promise<OAuthCachedSessionRestoreResult>;

  /** Explicitly verifies the current provider session: returns user info on success, and null on failure or expiry */
  restoreSession(): Promise<UserInfo | null>;

  /**
   * Initiates OAuth: specify the provider, generate state, return the authorize URL
   * The state is reported by the renderer to the main process for deep link routing
   */
  startOAuth(provider: OAuthProviderId): Promise<OAuthStartResponse>;

  /** Initiates OAuth with a short-lived backend flow; currently only Z.AI supports it, and other providers keep the original flow. */
  startOAuthWithPolling(provider: OAuthProviderId): Promise<OAuthStartResponse>;

  /** Queries the current backend OAuth flow; returns null when it is not yet query time, still pending, or there is no flow. */
  pollPendingOAuth(): Promise<OAuthCallbackResult | null>;

  /**
   * Handles the OAuth callback: validates state; with a code, exchanges the token and stores credentials, with only attribution parameters, persists the attribution info
   * Returns null when the received callback is invalidated by a cancel or a new flow, and the caller ignores it silently.
   * @param url - the complete deep link URL
   */
  handleCallback(url: string): Promise<OAuthCallbackResult | null>;

  /**
   * Refreshes the token
   * @param provider - optional; when omitted the active provider is used
   */
  refreshToken(provider?: OAuthProviderId): Promise<void>;

  /**
   * Logs out of a provider
   * @param provider - optional; when omitted the active provider is logged out
   */
  logout(provider?: OAuthProviderId): Promise<void>;

  /** Logs out of all providers */
  logoutAll(): Promise<void>;

  /**
   * Cancels the pending OAuth
   * @param provider - optional; when omitted the current pending one is canceled
   */
  cancelPending(provider?: OAuthProviderId): Promise<void>;
}

export const IOAuthService = createServiceDescriptor<IOAuthService>(ServiceChannels.OAuth);
