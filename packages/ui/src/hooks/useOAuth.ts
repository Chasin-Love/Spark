/**
 * useOAuth: OAuth login flow hook
 *
 * Responsible only for starting the login and UI state management.
 * The OAuth callback listener lives in the persistent Root/App layer, not in this hook.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { OAuthProviderId, OAuthProviderMeta } from "@spark/shared";
import { isBuiltinOAuthProvider, resolveSafeTelemetryHostname } from "@spark/shared";
import { reportAppTelemetryEvent } from "@/lib/appTelemetry.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import type { LoginEntryPurpose } from "@/store/index.js";
import { useSparkStore } from "@/store/StoreProvider.js";
import { logger } from "@/logger.js";
import { usePlatform } from "@/hooks/usePlatform.js";
import { useServices } from "@/hooks/useServices.js";

type OAuthStatus = "idle" | "waiting" | "error";

export function useOAuth() {
  const { oauthService } = useServices();
  const platform = usePlatform();
  const { intl } = useSparkIntl();
  const [status, setStatus] = useState<OAuthStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const [providers, setProviders] = useState<OAuthProviderMeta[]>([]);
  const [activeProvider, setActiveProvider] = useState<OAuthProviderId | null>(null);
  const [loadingProviders, setLoadingProviders] = useState(true);
  // True when reading activeProvider fails. null by itself cannot tell "confirmed not logged in" from "not read",
  // and callers that need to tell them apart (targeted display in the plugin store) use it to decide; other callers are not affected.
  const [activeProviderReadFailed, setActiveProviderReadFailed] = useState(false);
  const [pendingProvider, setPendingProvider] = useState<OAuthProviderId | null>(null);
  const [authorizeUrl, setAuthorizeUrl] = useState<string | null>(null);
  const loginAttemptRef = useRef(0);
  const providerRefreshRef = useRef(0);
  const setOAuthPollingActive = useSparkStore((state) => state.setOAuthPollingActive);

  const refreshProviders = useCallback(async () => {
    const refresh = ++providerRefreshRef.current;
    const isCurrent = () => providerRefreshRef.current === refresh;
    try {
      setLoadingProviders(true);
      setActiveProviderReadFailed(false);
      const providerList = await oauthService.getProviders();
      if (!isCurrent()) return;
      setProviders(providerList);

      try {
        const active = await oauthService.getActiveProvider();
        if (!isCurrent()) return;
        setActiveProvider(active);
      } catch (err) {
        if (!isCurrent()) return;
        // A failed account read does not mean the channel is unavailable; keep the metadata already obtained and clear only the local account projection.
        // Credentials are not cleaned up or rebuilt in the UI, so a whole-store corruption or an IO fault is not treated as a recoverable single ciphertext.
        logger.warn("[useOAuth] Failed to load the active provider, keeping the sign-in channel:", err);
        setActiveProvider(null);
        setActiveProviderReadFailed(true);
      }
    } catch (err) {
      if (!isCurrent()) return;
      logger.error("[useOAuth] Failed to load the provider list:", err);
      setProviders([]);
      setActiveProvider(null);
      // When the channel list fails, activeProvider is not read either, which is likewise not "confirmed not logged in".
      setActiveProviderReadFailed(true);
    } finally {
      if (isCurrent()) setLoadingProviders(false);
    }
  }, [oauthService]);

  useEffect(() => {
    void refreshProviders();
    // A late success, failure and finally must not overwrite the state of a new service instance or an unmounted UI.
    return () => {
      providerRefreshRef.current += 1;
    };
  }, [refreshProviders]);

  const startLogin = useCallback(
    async (provider: OAuthProviderId, options: { purpose?: LoginEntryPurpose } = {}) => {
      const loginAttempt = ++loginAttemptRef.current;
      try {
        setStatus("waiting");
        setError(null);
        setPendingProvider(provider);
        setAuthorizeUrl(null);

        const {
          authorizeUrl,
          state,
          provider: startedProvider,
        } = await oauthService.startOAuthWithPolling(provider);

        if (loginAttemptRef.current !== loginAttempt) {
          return;
        }

        setAuthorizeUrl(authorizeUrl);
        platform.registerOAuthState({ state, provider: startedProvider });
        setOAuthPollingActive(isBuiltinOAuthProvider(startedProvider));
        platform.openExternal(authorizeUrl);
        void reportAppTelemetryEvent(
          platform,
          {
            elementName: "app_login_ck",
            eventRegion: "app",
            eventType: "ck",
            eventExtraDetail: {
              // The authorization URL contains state/credential parameters; telemetry takes only the hostname, and the browser still uses the full address above.
              login_url: resolveSafeTelemetryHostname(authorizeUrl),
            },
          },
          "useOAuth",
        );

        logger.info("[useOAuth] The OAuth flow started, waiting for the browser callback", {
          provider: startedProvider,
          purpose: options.purpose ?? "app-login",
        });
      } catch (err) {
        // The failure of an old init may return later than a new login success, and must not in reverse close the new flow's polling or overwrite the UI.
        if (loginAttemptRef.current !== loginAttempt) {
          return;
        }
        logger.error("[useOAuth] Failed to start OAuth:", err);
        setOAuthPollingActive(false);
        setStatus("error");
        setAuthorizeUrl(null);
        // An OAuth start failure is also a login failure, and the original server or platform error text is not shown to the user.
        // The original text is rendered through i18n, so specific failure reasons such as provider/token do not appear on the login page.
        setError(intl.formatMessage({ id: "login.oauth.loginFailure" }));
        setPendingProvider(null);
      }
    },
    [intl, oauthService, platform, setOAuthPollingActive],
  );

  const cancel = useCallback(
    async (provider?: OAuthProviderId) => {
      loginAttemptRef.current += 1;
      setAuthorizeUrl(null);
      await oauthService.cancelPending(provider);
      setOAuthPollingActive(false);
      setStatus("idle");
      setError(null);
      setPendingProvider(null);
    },
    [oauthService, setOAuthPollingActive],
  );

  const reset = useCallback(() => {
    setStatus("idle");
    setError(null);
    setPendingProvider(null);
    setAuthorizeUrl(null);
  }, []);

  /** Called by the callback listener in the Root/App layer to update the UI state */
  const setOAuthError = useCallback((message: string) => {
    setStatus("error");
    setError(message);
    setPendingProvider(null);
    setAuthorizeUrl(null);
  }, []);

  const setOAuthSuccess = useCallback(async () => {
    setStatus("idle");
    setError(null);
    setPendingProvider(null);
    setAuthorizeUrl(null);
    await refreshProviders();
  }, [refreshProviders]);

  return {
    startLogin,
    cancel,
    reset,
    status,
    error,
    providers,
    activeProvider,
    activeProviderReadFailed,
    loadingProviders,
    pendingProvider,
    authorizeUrl,
    refreshProviders,
    setOAuthError,
    setOAuthSuccess,
  };
}
