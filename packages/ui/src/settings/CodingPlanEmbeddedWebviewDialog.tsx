/* oxlint-disable eslint(max-lines) -- The Coding Plan webview container centrally maintains credential injection, purchase-complete callback, third-party payment navigation and error fallback. */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ExternalLinkIcon, RefreshCwIcon } from "lucide-react";
import { useServices } from "@/hooks/useServices.js";
import { usePlatform } from "@/hooks/usePlatform.js";
import { RENDERER_ZCODE_ENDPOINT_URLS } from "@/lib/rendererSparkEndpoint.js";
import { logger } from "@/logger.js";
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import { EmbeddedWebsiteHeader } from "@/components/EmbeddedWebsiteHeader.js";
import { useSparkIntl } from "@/i18n/IntlProvider.js";
import { useSparkStoreWithDefault } from "@/store/StoreProvider.js";
import { normalizeThemePreference, resolveTheme } from "@/useTheme.js";
import type { CodingPlanProviderId } from "@/settings/model-provider-section/constants.js";
import type { CodingPlanFunnelContext } from "@/lib/codingPlanFunnelTelemetry.js";
import {
  buildCodingPlanEmbeddedWebviewUrl,
  buildCodingPlanEmbeddedReportContext,
  createCodingPlanAuthInjectionScript,
  createCodingPlanCredentialClearScript,
  createCodingPlanLangInjectionScript,
  createCodingPlanScrollbarHideScript,
  isTrustedCodingPlanEmbeddedWebviewUrl,
  resolveCodingPlanEmbeddedOrigin,
  resolveCodingPlanWebsiteProvider,
  type CodingPlanEmbeddedCredentials,
  type CodingPlanEmbeddedTheme,
  type CodingPlanPurchaseAudience,
  CODING_PLAN_WEBVIEW_OVERRIDE_ENV_KEY,
} from "@/settings/model-provider-section/codingPlanEmbeddedWebview.js";
import {
  CodingPlanWebviewChannels,
  type CodingPlanPurchaseCompletePayload,
  SPARK_ENV,
  SPARK_VERSION,
  toZhOrEnLocale,
} from "@spark/shared";

interface CodingPlanEmbeddedWebviewDialogProps {
  onOpenChange: (open: boolean) => void;
  open: boolean;
  onOpenResult?: (opened: boolean) => void;
  providerId: CodingPlanProviderId;
  funnelContext?: CodingPlanFunnelContext | null;
  audience?: CodingPlanPurchaseAudience;
  teamPlanKey?: string | null;
  /**
   * Callback after a successful purchase on the official site page.
   *
   * The official site page, through window.zcodeBridge.notifyPurchaseComplete({ provider }) injected by preload,
   * sends a message on the spark:coding-plan-purchase-complete channel; this component recognizes that channel in the webview's
   * ipc-message event and triggers this callback (through onPurchaseCompleteRef to avoid a stale closure).
   * The upper layer (CodingPlanUpgradeDialog) refreshes entitlements/providers in this callback and closes the webview.
   */
  onPurchaseComplete?: () => void;
}

interface CodingPlanWebviewImportMetaEnv {
  DEV?: boolean;
  VITE_CODING_PLAN_WEBVIEW_ORIGIN?: string;
  VITE_ZCODE_E2E_STORE_BRIDGE?: string;
}

interface CodingPlanWebviewNavigationState {
  canGoBack: boolean;
  canGoForward: boolean;
  isLoading: boolean;
}

function readCodingPlanWebviewImportMetaEnv(): CodingPlanWebviewImportMetaEnv {
  return ((import.meta as ImportMeta & { env?: CodingPlanWebviewImportMetaEnv }).env ??
    {}) as CodingPlanWebviewImportMetaEnv;
}

export function CodingPlanEmbeddedWebviewDialog({
  onOpenChange,
  open,
  providerId,
  funnelContext,
  audience,
  teamPlanKey,
  onPurchaseComplete,
  onOpenResult,
}: CodingPlanEmbeddedWebviewDialogProps) {
  const { intl, locale } = useSparkIntl();
  const { oauthService } = useServices();
  const authGeneration = useRef(0);
  const platform = usePlatform();
  const theme = useSparkStoreWithDefault((state) => state.theme, "zai-dark");
  const userId = useSparkStoreWithDefault((state) => state.user?.id ?? null, null);
  const webviewRef = useRef<ElectronWebviewTag | null>(null);
  const onOpenResultRef = useRef(onOpenResult);
  onOpenResultRef.current = onOpenResult;
  // The current locale is used as the webview language hint / injected value. The official site has only Chinese and English, so non-Chinese UI languages use English.
  const webviewLocale = toZhOrEnLocale(locale);
  const webviewCleanupRef = useRef<(() => void) | null>(null);
  // Whether the webview has reached dom-ready: executeJavaScript is called only after ready,
  // otherwise it would throw "WebView must be attached to the DOM and dom-ready emitted".
  const webviewReadyRef = useRef(false);
  const frozenWebviewUrlRef = useRef<string | null>(null);
  const injectAuthRef = useRef<(webview: ElectronWebviewTag | null) => Promise<void>>(
    async () => {},
  );
  // onPurchaseComplete is accessed through a ref in the ref callback / event listeners, to avoid a stale closure
  // (handleWebviewRef uses useCallback([],) and binds events only once, not depending on the latest onPurchaseComplete).
  const onPurchaseCompleteRef = useRef<(() => void) | undefined>(onPurchaseComplete);
  useEffect(() => {
    onPurchaseCompleteRef.current = onPurchaseComplete;
  }, [onPurchaseComplete]);
  const [authError, setAuthError] = useState<string | null>(null);
  // loadError: the fallback state when the webview fails to load/crashes.
  // Per the user's decision (code comment text only), when the webview is unavailable it only reports an error and guides to buying on the official site, and does not fall back to the old Dialog.
  const [loadError, setLoadError] = useState<string | null>(null);
  const [navigationState, setNavigationState] = useState<CodingPlanWebviewNavigationState>({
    canGoBack: false,
    canGoForward: false,
    isLoading: false,
  });
  const provider = resolveCodingPlanWebsiteProvider(providerId);
  const embeddedTheme: CodingPlanEmbeddedTheme =
    normalizeThemePreference(theme) === "zai-dark" || resolveTheme(theme) === "dark"
      ? "zai-dark"
      : "zai-light";
  const computedWebviewUrl = useMemo(() => {
    const env = readCodingPlanWebviewImportMetaEnv();
    const origin = resolveCodingPlanEmbeddedOrigin({
      dev: env.DEV === true,
      endpointOrigin: RENDERER_ZCODE_ENDPOINT_URLS.origin,
      e2eStoreBridgeEnabled: env.VITE_ZCODE_E2E_STORE_BRIDGE === "1",
      overrideOrigin: env.VITE_CODING_PLAN_WEBVIEW_ORIGIN,
      zcodeEnv: SPARK_ENV,
    });
    // The URL carries a ?lang= hint so the official site's first screen has the right language, avoiding an English flash before injection.
    // Also carry a ?theme= hint, to avoid the official site's SSR default dark flashing on the first frame under the App's light theme.
    return buildCodingPlanEmbeddedWebviewUrl({
      origin,
      provider,
      locale: webviewLocale,
      theme: embeddedTheme,
      audience,
      teamPlanKey,
    });
  }, [audience, embeddedTheme, provider, teamPlanKey, webviewLocale]);
  if (open && frozenWebviewUrlRef.current === null) {
    // theme=system follows the OS automatically, and if src changed with it, it would reload the PayPal page being authorized.
    // The dialog fixes only the first-frame hint for one open lifecycle, and the runtime theme is still synced to the official site through the auth injection script.
    frozenWebviewUrlRef.current = computedWebviewUrl;
  } else if (!open && frozenWebviewUrlRef.current !== null) {
    frozenWebviewUrlRef.current = null;
  }
  const webviewUrl = frozenWebviewUrlRef.current ?? computedWebviewUrl;

  const injectAuth = useCallback(
    async (webview: ElectronWebviewTag | null = webviewRef.current) => {
      if (!webview) {
        return;
      }
      const generation = ++authGeneration.current;
      setAuthError(null);
      try {
        const env = readCodingPlanWebviewImportMetaEnv();
        const currentUrl = typeof webview.getURL === "function" ? webview.getURL() : "";
        if (
          !isTrustedCodingPlanEmbeddedWebviewUrl(currentUrl, {
            e2eStoreBridgeEnabled: env.VITE_ZCODE_E2E_STORE_BRIDGE === "1",
          })
        ) {
          // dom-ready fires again on later main frame navigations, and a trusted initial src does not mean
          // the current page is still the official site purchase page. After leaving a trusted page only same-origin cleanup may be done, and App credentials must not be injected.
          await webview.executeJavaScript(createCodingPlanCredentialClearScript(), true);
          return;
        }
        // The persistent partition first revokes the old session, then waits for the Host's atomic snapshot, to avoid joining several single-key reads into an account.
        await webview.executeJavaScript(createCodingPlanCredentialClearScript(), true);
        const [session, deviceMid] = await Promise.all([
          oauthService.getWebsiteSession(),
          Promise.resolve()
            .then(() => platform.getDeviceId())
            .catch(() => null),
        ]);
        const current = await oauthService.getAccountAvailability();
        if (
          generation !== authGeneration.current ||
          webviewRef.current !== webview ||
          webview.getURL() !== currentUrl ||
          !webviewReadyRef.current
        )
          return;
        if (
          current.userId !== (session?.userId ?? null) ||
          current.loginProvider !== (session?.loginProvider ?? null) ||
          (session && current.sessionRevision !== session.sessionRevision)
        ) {
          // Profile completion may also advance the generation; after rejecting the old material, show the existing retry entry, and it must not silently stay on a blank page.
          throw new Error("OAuth session changed during website handoff");
        }
        const credentials: CodingPlanEmbeddedCredentials = {
          zcodeJwtToken: session?.zcodeJwtToken,
          zaiAccessToken:
            session?.loginProvider === "zai" && provider === "zai"
              ? session.legacyOAuthToken
              : null,
          bigmodelAccessToken:
            session?.loginProvider === "bigmodel" && provider === "bigmodel"
              ? session.legacyOAuthToken
              : null,
        };
        const reportContext = buildCodingPlanEmbeddedReportContext({
          funnelContext,
          deviceMid,
          userId: session?.userId,
          appVersion: SPARK_VERSION,
        });
        const script = createCodingPlanAuthInjectionScript({
          provider,
          credentials,
          theme: embeddedTheme,
          locale: webviewLocale,
          reportContext,
          loginProvider: session?.loginProvider ?? null,
          expectedUrl: currentUrl,
        });
        // The webview uses a persistent partition, and on a provider/account switch the old token must not
        // briefly remain in localStorage and be read by the official site's first-screen logic. Clear sensitive keys before injecting, then write the current credentials.
        await webview.executeJavaScript(
          `${createCodingPlanCredentialClearScript()};\n${script}`,
          true,
        );
      } catch (error) {
        // The WebView and the App renderer are different storage partitions, and the official site page cannot read the App credentialService directly.
        // When injection fails a retryable state must be given, otherwise the page stays in a logged-out/skeleton state and the user cannot recover.
        if (generation !== authGeneration.current) return;
        setAuthError(error instanceof Error ? error.message : String(error));
        logger.warn("[CodingPlanEmbeddedWebviewDialog] Failed to inject the purchase credential", {
          provider,
          error,
        });
      }
    },
    [oauthService, embeddedTheme, funnelContext, platform, provider, userId, webviewLocale],
  );

  // When the App locale changes at runtime, inject a lang update script into a webview that has reached dom-ready,
  // so the official site switches language seamlessly (a webviewUrl change reloads the whole page; this handles the case where "the locale changed within the same page").
  // Skip when the webview has not reached dom-ready: the auth injection script after dom-ready carries the latest locale itself,
  // so there is no need to inject early here (an early executeJavaScript would throw an attach/dom-ready error).
  useEffect(() => {
    if (!open) return;
    if (!webviewReadyRef.current) return;
    const webview = webviewRef.current;
    if (!webview) return;
    const script = createCodingPlanLangInjectionScript(webviewLocale);
    void webview.executeJavaScript(script, true).catch(() => {
      // executeJavaScript rejects when the webview has been destroyed, so staying silent is fine.
    });
  }, [open, webviewLocale]);

  injectAuthRef.current = injectAuth;
  useEffect(() => {
    const subscription = oauthService.onDidChangeSession(() => {
      ++authGeneration.current;
      if (webviewReadyRef.current) void injectAuthRef.current(webviewRef.current);
    });
    return () => subscription.dispose();
  }, [oauthService]);
  useEffect(() => {
    if (open && webviewReadyRef.current) void injectAuthRef.current(webviewRef.current);
  }, [open, injectAuth]);

  const syncNavigationState = useCallback((webview: ElectronWebviewTag | null) => {
    if (!webview) {
      setNavigationState({
        canGoBack: false,
        canGoForward: false,
        isLoading: false,
      });
      return;
    }
    try {
      setNavigationState((current) => ({
        ...current,
        canGoBack: webview.canGoBack(),
        canGoForward: webview.canGoForward(),
      }));
    } catch (error) {
      // During third-party payment page navigation churn the webview may briefly be unattached.
      // The navigation buttons are only auxiliary controls, and a sync failure should not affect the payment flow.
      logger.debug("[CodingPlanEmbeddedWebviewDialog] Failed to sync the webview navigation state", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }, []);

  const handleGoBack = useCallback(() => {
    const webview = webviewRef.current;
    if (!webview || !navigationState.canGoBack) return;
    webview.goBack();
    syncNavigationState(webview);
  }, [navigationState.canGoBack, syncNavigationState]);

  const handleGoForward = useCallback(() => {
    const webview = webviewRef.current;
    if (!webview || !navigationState.canGoForward) return;
    webview.goForward();
    syncNavigationState(webview);
  }, [navigationState.canGoForward, syncNavigationState]);

  const handleReloadWebview = useCallback(() => {
    webviewRef.current?.reload();
  }, []);

  const handleWebviewRef = useCallback(
    (element: ElectronWebviewTag | null) => {
      webviewCleanupRef.current?.();
      webviewCleanupRef.current = null;
      webviewRef.current = element;
      if (!element) {
        webviewReadyRef.current = false;
        setNavigationState({
          canGoBack: false,
          canGoForward: false,
          isLoading: false,
        });
        return;
      }
      const handleDomReady = () => {
        // Mark ready, allowing later executeJavaScript injection on locale changes.
        webviewReadyRef.current = true;
        syncNavigationState(element);
        // The official site and the third-party payment pages inherit their own native scrollbars, and once embedded in the App they look abrupt next to the borderless
        // webview shell; only the scrollbar is hidden, and page scrolling is not disabled.
        void element
          .executeJavaScript(createCodingPlanScrollbarHideScript(), true)
          .catch((error) => {
            logger.debug("[CodingPlanEmbeddedWebviewDialog] Failed to hide the webview scrollbar", {
              error: error instanceof Error ? error.message : String(error),
            });
          });
        void injectAuthRef.current(element);
        onOpenResultRef.current?.(true);
      };
      const handleDidStartLoading = () => {
        // A new navigation starts: reset ready, to avoid executeJavaScript on a page that is not ready.
        ++authGeneration.current;
        webviewReadyRef.current = false;
        setAuthError(null);
        setLoadError(null);
        setNavigationState((current) => ({ ...current, isLoading: true }));
      };
      const handleDidStopLoading = () => {
        setNavigationState((current) => ({ ...current, isLoading: false }));
        syncNavigationState(element);
      };
      const handleNavigation = () => {
        syncNavigationState(element);
      };
      // did-fail-load: the main frame failed to load (network interruption, DNS failure, connection refused, etc.).
      // Report errors only for the main frame, to avoid a sub-resource failure turning the whole webview into an error state.
      const handleDidFailLoad = (event: ElectronWebviewDidFailLoadEvent) => {
        if (!event.isMainFrame) {
          return;
        }
        const description = event.errorDescription || String(event.errorCode);
        logger.warn("[CodingPlanEmbeddedWebviewDialog] The webview failed to load", {
          provider,
          errorCode: event.errorCode,
          errorDescription: event.errorDescription,
          validatedURL: event.validatedURL,
        });
        setLoadError(description);
        onOpenResultRef.current?.(false);
        setNavigationState((current) => ({ ...current, isLoading: false }));
      };
      // render-process-gone: the renderer process crashed/ran out of memory/was killed, the webview can no longer recover, and likewise enters the error state.
      const handleRenderProcessGone = (event: ElectronWebviewRenderProcessGoneEvent) => {
        logger.warn("[CodingPlanEmbeddedWebviewDialog] The webview render process crashed", {
          provider,
          reason: event.details.reason,
          exitCode: event.details.exitCode,
        });
        setLoadError(event.details.reason);
        onOpenResultRef.current?.(false);
      };
      // ipc-message: the official site page, through the preload's window.zcodeBridge.notifyPurchaseComplete,
      // sends back the purchase-complete signal (spark:coding-plan-purchase-complete).
      // Follows the ipc-message handler pattern of useEmbeddedBrowserWheelChain.ts.
      const handleIpcMessage = (event: ElectronWebviewIpcMessageEvent) => {
        if (event.channel !== CodingPlanWebviewChannels.PurchaseComplete) {
          return;
        }
        const raw = event.args[0] as CodingPlanPurchaseCompletePayload | undefined;
        if (raw?.provider !== "zai" && raw?.provider !== "bigmodel") {
          // The payload is invalid and is ignored, to avoid forged or dirty data triggering a refresh.
          logger.warn("[CodingPlanEmbeddedWebviewDialog] Received an invalid purchase-complete payload", {
            channel: event.channel,
            args: event.args,
          });
          return;
        }
        logger.info("[CodingPlanEmbeddedWebviewDialog] Received the official site purchase-complete signal, triggering a refresh", {
          provider: raw.provider,
          timestamp: raw.timestamp,
        });
        onPurchaseCompleteRef.current?.();
      };

      element.addEventListener("dom-ready", handleDomReady);
      element.addEventListener("did-start-loading", handleDidStartLoading);
      element.addEventListener("did-stop-loading", handleDidStopLoading);
      element.addEventListener("did-navigate", handleNavigation);
      element.addEventListener("did-navigate-in-page", handleNavigation);
      element.addEventListener("did-fail-load", handleDidFailLoad);
      element.addEventListener("render-process-gone", handleRenderProcessGone);
      element.addEventListener("ipc-message", handleIpcMessage);
      // The React effect binding may come later than the <webview>'s first-round dom-ready.
      // Bind the Electron events immediately when the ref mounts, to ensure executeJavaScript happens only after dom-ready.
      webviewCleanupRef.current = () => {
        ++authGeneration.current;
        webviewReadyRef.current = false;
        element.removeEventListener("dom-ready", handleDomReady);
        element.removeEventListener("did-start-loading", handleDidStartLoading);
        element.removeEventListener("did-stop-loading", handleDidStopLoading);
        element.removeEventListener("did-navigate", handleNavigation);
        element.removeEventListener("did-navigate-in-page", handleNavigation);
        element.removeEventListener("did-fail-load", handleDidFailLoad);
        element.removeEventListener("render-process-gone", handleRenderProcessGone);
        element.removeEventListener("ipc-message", handleIpcMessage);
      };
    },
    [syncNavigationState],
  );

  useEffect(() => {
    return () => {
      const webview = webviewRef.current;
      if (webviewReadyRef.current && webview) {
        // When the purchase page is closed, actively clear the credential keys inside the persistent partition, to narrow the window for cross-account residue.
        void webview.executeJavaScript(createCodingPlanCredentialClearScript(), true).catch(() => {
          // The webview may already be destroyed, and the main process clear-all-data will clean up the partition as a fallback.
        });
      }
      webviewCleanupRef.current?.();
      webviewCleanupRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (open) {
      setAuthError(null);
      setLoadError(null);
      setNavigationState({
        canGoBack: false,
        canGoForward: false,
        isLoading: false,
      });
    }
  }, [open, webviewUrl]);

  // Open the official site purchase page: when the webview is unavailable, guide the user to buy on the official site themselves.
  const handleOpenWebsite = useCallback(() => {
    platform.openExternal(webviewUrl);
  }, [platform, webviewUrl]);

  if (!open) {
    return null;
  }

  const pageContentWidthClass = "max-w-5xl";

  return (
    <section
      data-testid="coding-plan-upgrade-surface"
      className="fixed inset-0 z-50 flex flex-col overflow-hidden bg-background pt-12 text-foreground"
    >
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <EmbeddedWebsiteHeader
          title={intl.formatMessage({ id: "settings.modelProvider.codingPlan.webview.title" })}
          loading={navigationState.isLoading}
          canGoBack={navigationState.canGoBack}
          canGoForward={navigationState.canGoForward}
          onBack={handleGoBack}
          onForward={handleGoForward}
          onReload={handleReloadWebview}
          onClose={() => onOpenChange(false)}
        />

        <main
          className={cn(
            "mx-auto flex w-full flex-1 flex-col px-6 pt-2 pb-8 max-sm:px-4 max-sm:pt-2 max-sm:pb-5",
            pageContentWidthClass,
          )}
        >
          {authError ? (
            <div className="mb-3 flex items-center justify-between gap-3 rounded-xl border border-border bg-surface p-3 text-ui-base text-foreground-subtle">
              <span>
                {intl.formatMessage({
                  id: "settings.modelProvider.codingPlan.webview.authInjectFailed",
                })}
              </span>
              <Button size="sm" variant="outline" onClick={() => void injectAuth()}>
                <RefreshCwIcon className="size-3.5" />
                {intl.formatMessage({
                  id: "settings.modelProvider.codingPlan.webview.retry",
                })}
              </Button>
            </div>
          ) : null}
          {loadError ? (
            <div
              className="mb-3 flex flex-col gap-3 rounded-xl border border-border bg-surface p-4 text-ui-base text-foreground-subtle"
              data-testid="coding-plan-embedded-webview-load-error"
            >
              <span className="font-medium text-foreground">
                {intl.formatMessage({
                  id: "settings.modelProvider.codingPlan.webview.loadFailed",
                })}
              </span>
              <span className="text-ui-sm text-foreground-subtle">{loadError}</span>
              <div className="flex items-center gap-2">
                <Button size="sm" variant="outline" onClick={handleOpenWebsite}>
                  <ExternalLinkIcon className="size-3.5" />
                  {intl.formatMessage({
                    id: "settings.modelProvider.codingPlan.webview.openWebsite",
                  })}
                </Button>
                <Button size="sm" variant="ghost" onClick={handleReloadWebview}>
                  <RefreshCwIcon className="size-3.5" />
                  {intl.formatMessage({
                    id: "settings.modelProvider.codingPlan.webview.retry",
                  })}
                </Button>
              </div>
            </div>
          ) : null}
          <webview
            ref={handleWebviewRef}
            allowpopups={"" as unknown as boolean}
            partition="persist:spark-coding-plan"
            src={webviewUrl}
            className={cn(
              "min-h-0 flex-1 bg-background [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
              loadError && "hidden",
            )}
            data-testid="coding-plan-embedded-webview"
          />
        </main>
      </div>
    </section>
  );
}

export { CODING_PLAN_WEBVIEW_OVERRIDE_ENV_KEY };
