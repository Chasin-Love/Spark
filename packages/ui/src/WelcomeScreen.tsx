/* oxlint-disable eslint(max-lines) */
/**
 * WelcomeScreen - OAuth / API Key login entry
 *
 * Drives the OAuth flow through the useOAuth hook.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { LoaderCircle } from "lucide-react";
import {
  type OAuthProviderMeta,
  BIGMODEL_PROVIDER_ID,
  ZAI_PROVIDER_ID,
  ZAI_CN_PROVIDER_ID,
} from "@spark/shared";
import {
  TID_LOGIN_USE_API_KEY_BUTTON,
  TID_OAUTH_CANCEL,
  TID_OAUTH_COPY_LOGIN_LINK,
  TID_OAUTH_ERROR,
} from "@spark/shared/test-ids";
import { Alert, AlertDescription } from "./components/ui/alert.js";
import { Button } from "./components/ui/button.js";
import { SparkAboutLogo } from "@/components/ui/SparkAboutLogo.js";
import { useOAuth } from "./hooks/useOAuth.js";
import { useSparkIntl } from "./i18n/IntlProvider.js";
import { LoginApiKeyForm } from "./login/LoginApiKeyForm.js";
import { ThemeHeroVisual } from "./openWorkspacePageThemeHero.js";
import { useSparkStore } from "./store/StoreProvider.js";
import { DesktopOverlayWindowControls } from "@/DesktopOverlayWindowControls.js";
import { toast } from "@/components/ui/toast.js";
import type { useCredentialStoreRecovery } from "@/hooks/useCredentials.js";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
} from "@/components/ui/alert-dialog.js";
import { PRODUCT_NAME } from "@/branding/productName.js";

export function CredentialStoreRecovery({
  recovery,
}: {
  recovery: ReturnType<typeof useCredentialStoreRecovery>;
}) {
  const { intl } = useSparkIntl();
  const [confirming, setConfirming] = useState(false);
  const text = (id: Parameters<typeof intl.formatMessage>[0]["id"]) => intl.formatMessage({ id });
  return (
    <main
      data-testid="credential-store-recovery"
      className="relative flex min-h-dvh items-center justify-center bg-background p-4 text-foreground"
    >
      <DesktopOverlayWindowControls />
      <section className="w-full max-w-md space-y-4 rounded-2xl border border-popover-border bg-background p-6 text-ui-base shadow-md">
        <h1 className="text-ui-lg font-semibold">{text("login.credentialStore.title")}</h1>
        <p className="text-foreground-subtle">
          {text(
            recovery.state?.status === "recovered"
              ? "login.credentialStore.done"
              : recovery.state?.status === "changed"
                ? "login.credentialStore.changed"
                : "login.credentialStore.description",
          )}
        </p>
        {recovery.state?.status === "recovered" && (
          <p className="break-all text-ui-sm text-foreground-subtle">{recovery.state.backupPath}</p>
        )}
        {recovery.failed && (
          <Alert variant="destructive" data-testid="credential-store-recovery-error">
            <AlertDescription>{text("login.credentialStore.failed")}</AlertDescription>
          </Alert>
        )}
        {recovery.state?.status === "corrupt" ? (
          <Button
            data-testid="credential-store-recovery-open"
            disabled={recovery.busy}
            onClick={() => setConfirming(true)}
          >
            {text("login.credentialStore.restore")}
          </Button>
        ) : (
          <Button
            data-testid="credential-store-recovery-reload"
            onClick={() => window.location.reload()}
          >
            {text("login.credentialStore.reload")}
          </Button>
        )}
      </section>
      <AlertDialog
        open={confirming}
        onOpenChange={(open) => {
          if (!recovery.busy) setConfirming(open);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{text("login.credentialStore.restore")}</AlertDialogTitle>
            <AlertDialogDescription>{text("login.credentialStore.confirm")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel
              data-testid="credential-store-recovery-cancel"
              disabled={recovery.busy}
            >
              {text("common.cancel")}
            </AlertDialogCancel>
            <Button
              variant="destructive"
              data-testid="credential-store-recovery-confirm"
              disabled={recovery.busy}
              onClick={async () => {
                await recovery.recover();
                setConfirming(false);
              }}
            >
              {text("login.credentialStore.restore")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </main>
  );
}

interface WelcomeScreenProps {
  onComplete: (reason: LoginCompleteReason) => void | Promise<void>;
}

export type LoginCompleteReason = "oauth" | "apiKey" | "skip";

/** Display state for the login page's region; real region routing lands once Z.ai's domestic first-party login provider is ready. */
type SingleLoginRegion = "domestic" | "global";

/** The region display state follows the UI language: English defaults to overseas, Chinese to domestic. */
export function resolveLoginRegionForLocale(locale: string): SingleLoginRegion {
  return locale === "en-US" ? "global" : "domestic";
}

export function WelcomeScreen({ onComplete }: WelcomeScreenProps) {
  const { intl } = useSparkIntl();
  return (
    <main className="relative h-full min-h-dvh overflow-hidden bg-background text-foreground">
      <ThemeHeroVisual className="absolute inset-0" />
      {/* Native drag hit testing is not bound by pointer-events/z-index; the drag layer must avoid the window controls and be declared before the no-drag area. */}
      <div className="pointer-events-none absolute left-0 top-0 right-0 z-10 flex h-12 items-center [app-region:drag] platform-windows-desktop:right-[134px] platform-linux-desktop:right-[134px]" />
      <DesktopOverlayWindowControls />
      {/* When a short window expands the form, the absolutely positioned agreement would cover the action area; the same scroll layout keeps both reachable, and the window controls stay in the outer layer. */}
      <div className="relative z-10 flex h-dvh flex-col items-center overflow-y-auto px-4 pb-6 pt-14 sm:px-6">
        <div className="flex w-full flex-1 shrink-0 items-center justify-center py-6">
          <section className="flex w-full max-w-sm shrink-0 flex-col gap-7 rounded-2xl bg-background p-8 text-ui-base/relaxed shadow-md sm:p-10">
            <LoginPanel active onComplete={onComplete} />
          </section>
        </div>
        <footer className="pointer-events-none flex shrink-0 flex-col items-center gap-2 text-center text-ui-xs text-foreground-subtle">
          <p>{intl.formatMessage({ id: "login.copyright" })}</p>
        </footer>
      </div>
    </main>
  );
}

interface LoginPanelProps {
  active: boolean;
  onComplete: (reason: LoginCompleteReason) => void | Promise<void>;
}

interface ActiveLoginEntryAttempt {
  id: number;
  providerId: OAuthProviderMeta["id"];
}

export function shouldCompleteProviderLoginAttempt(params: {
  attempt: ActiveLoginEntryAttempt | null;
  successProvider: OAuthProviderMeta["id"] | null;
}): boolean {
  return !params.attempt || params.successProvider === params.attempt.providerId;
}

export function shouldCompleteLoginFromExistingUser(params: {
  hasUser: boolean;
  attempt: ActiveLoginEntryAttempt | null;
}): boolean {
  return params.hasUser && !params.attempt;
}

export function LoginPanel({ active, onComplete }: LoginPanelProps) {
  const { intl } = useSparkIntl();
  const {
    startLogin,
    cancel,
    reset,
    status,
    error,
    providers,
    pendingProvider,
    authorizeUrl,
    refreshProviders,
  } = useOAuth();
  const user = useSparkStore((s) => s.user);
  const oauthError = useSparkStore((s) => s.oauthError);
  const setOAuthError = useSparkStore((s) => s.setOAuthError);
  const oauthSuccessSeq = useSparkStore((s) => s.oauthSuccessSeq);
  const lastOAuthSuccessProvider = useSparkStore((s) => s.lastOAuthSuccessProvider);
  const loginEntryRequest = useSparkStore((s) => s.loginEntryRequest);
  const clearLoginEntryRequest = useSparkStore((s) => s.clearLoginEntryRequest);
  const markLoginEntryAttemptStatus = useSparkStore((s) => s.markLoginEntryAttemptStatus);
  const [loginMode, setLoginMode] = useState<"providers" | "apiKey">("providers");
  const wasActiveRef = useRef(active);
  const consumedLoginRequestRef = useRef<number | null>(null);
  const observedOAuthSuccessSeqRef = useRef(oauthSuccessSeq);
  const lastAttemptProviderRef = useRef<OAuthProviderMeta["id"] | null>(null);
  const activeLoginEntryAttemptRef = useRef<ActiveLoginEntryAttempt | null>(null);
  const shownLoginErrorRef = useRef<string | null>(null);

  const finishActiveLoginEntryAttempt = useCallback(
    (status: "succeeded" | "cancelled" | "failed") => {
      const attempt = activeLoginEntryAttemptRef.current;
      if (!attempt) {
        return;
      }
      activeLoginEntryAttemptRef.current = null;
      markLoginEntryAttemptStatus(attempt.id, status);
    },
    [markLoginEntryAttemptStatus],
  );

  const startTrackedLogin = useCallback(
    (
      provider: OAuthProviderMeta["id"],
      options?: Parameters<typeof startLogin>[1],
      loginEntryAttemptId?: number,
    ) => {
      const activeAttempt = activeLoginEntryAttemptRef.current;
      if (activeAttempt && activeAttempt.id !== loginEntryAttemptId) {
        // When the user starts another login flow on the unified login page, an old purchase intent must not keep waiting.
        finishActiveLoginEntryAttempt("cancelled");
      }
      // If a leftover store oauthError from a previous failure is not cleared, after the new flow enters its waiting state
      // the failure notice would share the screen with the waiting notice (e.g. closing the login entry after a failure, then resuming login automatically from the settings page).
      shownLoginErrorRef.current = null;
      setOAuthError(null);
      if (loginEntryAttemptId !== undefined) {
        activeLoginEntryAttemptRef.current = {
          id: loginEntryAttemptId,
          providerId: provider,
        };
        markLoginEntryAttemptStatus(loginEntryAttemptId, "waiting");
      }
      lastAttemptProviderRef.current = provider;
      return startLogin(provider, options);
    },
    [finishActiveLoginEntryAttempt, markLoginEntryAttemptStatus, setOAuthError, startLogin],
  );

  const visibleProviders = useMemo(() => resolveVisibleLoginProviders(providers), [providers]);

  useEffect(() => {
    if (active) {
      void refreshProviders();
    }
  }, [active, refreshProviders]);

  useEffect(() => {
    if (
      !active ||
      !loginEntryRequest?.providerId ||
      consumedLoginRequestRef.current === loginEntryRequest.id
    ) {
      return;
    }

    consumedLoginRequestRef.current = loginEntryRequest.id;
    clearLoginEntryRequest(loginEntryRequest.id);
    // Model Provider's login/connect entry used to bypass the unified login entry and launch OAuth directly,
    // leaving users without the unified waiting, cancel and error states. Here the specified provider auto-starts after WelcomeScreen opens,
    // reusing the login entry's loading flow, with a request id preventing duplicate launches under React strict mode.
    void startTrackedLogin(
      loginEntryRequest.providerId,
      {
        purpose: loginEntryRequest.purpose,
      },
      loginEntryRequest.id,
    );
  }, [active, clearLoginEntryRequest, loginEntryRequest, startTrackedLogin]);

  // When the Root-layer OAuth callback fails it writes to the Zustand oauthError, and the unified login entry displays the error.
  useEffect(() => {
    if (oauthError && active) {
      finishActiveLoginEntryAttempt("failed");
      reset(); // Reset useOAuth's waiting state
      // oauthError is already in the store, and the UI below will read and show it
    }
  }, [active, finishActiveLoginEntryAttempt, oauthError, reset]);

  useEffect(() => {
    if (active && status === "error") {
      finishActiveLoginEntryAttempt("failed");
    }
  }, [active, finishActiveLoginEntryAttempt, status]);

  // Login failures uniformly use a global toast: the notice takes no login-card layout, and the card keeps only retry/cancel actions.
  // The same message toasts only once; starting a new login clears the dedup marker, allowing the same error to notify again.
  useEffect(() => {
    if (!active) {
      return;
    }
    const message = oauthError || (status === "error" ? error : null);
    if (!message || shownLoginErrorRef.current === message) {
      return;
    }
    shownLoginErrorRef.current = message;
    toast(message);
  }, [active, error, oauthError, status]);

  // After a successful OAuth callback the Root layer sets user, and the unified login entry closes automatically.
  useEffect(() => {
    if (
      active &&
      shouldCompleteLoginFromExistingUser({
        hasUser: Boolean(user),
        attempt: activeLoginEntryAttemptRef.current,
      })
    ) {
      // The global user may come from another Provider, so the just-started purchase login must not be
      // misjudged as successful; a Provider-specific attempt completes only on a matching OAuth success.
      reset();
      setOAuthError(null);
      void onComplete("oauth");
    }
  }, [active, finishActiveLoginEntryAttempt, onComplete, reset, setOAuthError, user]);

  useEffect(() => {
    if (!active) {
      observedOAuthSuccessSeqRef.current = oauthSuccessSeq;
      return;
    }

    if (oauthSuccessSeq > observedOAuthSuccessSeqRef.current) {
      observedOAuthSuccessSeqRef.current = oauthSuccessSeq;
    } else {
      return;
    }

    if (
      status === "waiting" &&
      shouldCompleteProviderLoginAttempt({
        attempt: activeLoginEntryAttemptRef.current,
        successProvider: lastOAuthSuccessProvider,
      })
    ) {
      // provider connection reuses the same login entry's visual flow,
      // but does not write App user on success; here the Root's success signal closes the login entry, keeping user interaction unchanged.
      finishActiveLoginEntryAttempt("succeeded");
      reset();
      setOAuthError(null);
      void onComplete("oauth");
    }
  }, [
    active,
    finishActiveLoginEntryAttempt,
    lastOAuthSuccessProvider,
    oauthSuccessSeq,
    onComplete,
    reset,
    setOAuthError,
    status,
  ]);

  const resetApiKeyForm = useCallback(() => {
    setLoginMode("providers");
  }, []);

  const handleCopyLoginLink = useCallback(async () => {
    if (!authorizeUrl || typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
      toast(intl.formatMessage({ id: "login.oauth.copyLinkFailed" }));
      return;
    }

    try {
      await navigator.clipboard.writeText(authorizeUrl);
      toast(intl.formatMessage({ id: "login.oauth.copyLinkSuccess" }));
    } catch {
      toast(intl.formatMessage({ id: "login.oauth.copyLinkFailed" }));
    }
  }, [authorizeUrl, intl]);

  useEffect(() => {
    if (active) {
      wasActiveRef.current = true;
      return;
    }

    if (!wasActiveRef.current) {
      return;
    }
    wasActiveRef.current = false;

    if (status === "waiting") {
      void cancel(pendingProvider ?? undefined);
    }
    finishActiveLoginEntryAttempt("cancelled");
    reset();
    setOAuthError(null);
    clearLoginEntryRequest();
    resetApiKeyForm();
  }, [
    active,
    cancel,
    clearLoginEntryRequest,
    finishActiveLoginEntryAttempt,
    pendingProvider,
    reset,
    resetApiKeyForm,
    setOAuthError,
    status,
  ]);

  return (
    <>
      <LoginPanelHeader
        title={intl.formatMessage({ id: "login.title" })}
        description={intl.formatMessage({ id: "login.description" })}
      >
        {null}
      </LoginPanelHeader>

      {/* idle → waiting replaces the whole action area, and the waiting state is shorter than the button list; when the page is vertically centered
          the card would first shrink, then grow taller after the authorization link appears, which shows up as a jitter when clicking login.
          A fixed minimum height for the state area keeps the card frame stable during the switch. */}
      <div className="min-h-36 space-y-6">
        {/* Bugfix: after the Root layer writes oauthError (polling/callback failure), an effect resets useOAuth back to idle,
            and judging only status==="idle" would put the failure block and the channel button list on screen together with tangled state.
            During a failure the failure block below takes over uniformly (log in again/cancel), and the channel list comes back once the error is cleared. */}
        {status === "idle" && !oauthError && loginMode === "providers" && (
          <div className="space-y-4">
            <div className="flex flex-col items-center">
              {/* Spark: no vendor browser login and no region switch. Bring-your-own-key is the main
                  route; "Continue without a model" only closes this card (warn, never block). */}
              <Button
                variant="default"
                className="h-11 w-full rounded-lg text-ui-base font-medium"
                size="lg"
                data-testid={TID_LOGIN_USE_API_KEY_BUTTON}
                onClick={() => {
                  setLoginMode("apiKey");
                }}
              >
                {intl.formatMessage({ id: "login.useApiKey" })}
              </Button>
              <Button
                variant="outline"
                className="mt-2.5 h-10 w-full rounded-lg text-ui-base font-medium"
                size="lg"
                data-testid="login-continue-without-model"
                onClick={() => {
                  void onComplete("skip");
                }}
              >
                {intl.formatMessage({ id: "login.continueWithoutModel" })}
              </Button>
            </div>
          </div>
        )}

        {status === "idle" && loginMode === "apiKey" ? (
          <LoginApiKeyForm
            onCancel={() => setLoginMode("providers")}
            onSaved={() => {
              resetApiKeyForm();
              return onComplete("apiKey");
            }}
            onSkipped={() => {
              resetApiKeyForm();
              return onComplete("skip");
            }}
          />
        ) : null}

        {status === "waiting" && (
          <div className="flex flex-col">
            <div className="flex h-11 items-center justify-center gap-2 rounded-lg border border-border bg-surface px-2 text-ui-base text-foreground-subtle">
              <LoaderCircle className="size-4 animate-spin" />
              {intl.formatMessage({ id: "login.singleLogin.waiting" })}
            </div>
            <Button
              variant="outline"
              className="mt-2.5 h-10 w-full text-ui-base"
              size="lg"
              data-testid={TID_OAUTH_CANCEL}
              onClick={() => {
                // "Cancel" in the OAuth waiting state should only cancel the browser authorization wait;
                // it must not close the whole login entry, or the user would have to reopen the entry to switch login methods.
                finishActiveLoginEntryAttempt("cancelled");
                void cancel(pendingProvider ?? undefined);
              }}
            >
              {intl.formatMessage({ id: "login.oauth.cancel" })}
            </Button>
            {/* The third row is a fixed placeholder; when the authorization link arrives late, only the content is replaced, and card height and button position do not change. */}
            <div className="mt-4 flex h-7 items-center justify-center gap-1 text-center text-ui-sm text-foreground-subtle">
              {authorizeUrl ? (
                <>
                  <span>{intl.formatMessage({ id: "login.oauth.browserNotOpened" })}</span>
                  <button
                    type="button"
                    className="font-medium text-brand underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    data-testid={TID_OAUTH_COPY_LOGIN_LINK}
                    onClick={() => void handleCopyLoginLink()}
                  >
                    {intl.formatMessage({ id: "login.oauth.copyLoginLink" })}
                  </button>
                </>
              ) : null}
            </div>
          </div>
        )}

        {(status === "error" || oauthError) && (
          // Error copy is now a global toast; here only failure-state actions remain, and the test id keeps marking the failure state.
          <div className="space-y-4" data-testid={TID_OAUTH_ERROR}>
            <Button
              className="h-10 w-full text-ui-base"
              size="lg"
              onClick={() => {
                const retryProvider = resolveLoginRetryProvider({
                  pendingProvider,
                  lastAttemptProvider: lastAttemptProviderRef.current,
                  providers: visibleProviders,
                });
                if (!retryProvider) {
                  return;
                }
                // A failed OAuth callback triggers reset(), which clears pendingProvider.
                // A re-login must reuse the channel that just failed; with no record, fall back to the currently selected region.
                // Leftover store errors are cleaned up uniformly by startTrackedLogin before launching.
                void startTrackedLogin(retryProvider);
              }}
            >
              {intl.formatMessage({ id: "login.oauth.retry" })}
            </Button>
            <Button
              variant="outline"
              className="h-10 w-full text-ui-base"
              size="lg"
              data-testid={TID_OAUTH_CANCEL}
              onClick={() => {
                // The failure state cannot offer only "log in again" retrying the same channel: switching channels would mean closing
                // and reopening the login entry, easy to fail repeatedly on the same failure chain. Here we align with the waiting-state cancel
                // semantics: end this failed flow and return to the channel list, without closing the login entry.
                finishActiveLoginEntryAttempt("cancelled");
                setOAuthError(null);
                void cancel(pendingProvider ?? undefined);
              }}
            >
              {intl.formatMessage({ id: "login.oauth.cancel" })}
            </Button>
          </div>
        )}
      </div>
    </>
  );
}

function LoginPanelHeader({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <header className="flex flex-col items-center gap-4 text-center">
      <LoginPanelLogo />
      <div className="flex flex-col items-center gap-1 text-center">
        <h1 className="text-ui-xl font-semibold tracking-tight">{title}</h1>
        <p className="text-ui-base/relaxed text-foreground-subtle">{description}</p>
      </div>
      {children}
    </header>
  );
}

function LoginPanelLogo() {
  return (
    // The approved v12 tile is shown whole (it carries its own navy background and rounded corners), with no extra frame.
    <div className="relative flex size-16 items-center justify-center" aria-label={PRODUCT_NAME} role="img">
      <SparkAboutLogo className="size-full object-contain" />
    </div>
  );
}

function getProviderPriority(provider: OAuthProviderMeta): number {
  switch (provider.id) {
    // Keep the built-in providers' stable order; the login entry always picks Z.ai, and other providers serve only explicit connection requests.
    case ZAI_PROVIDER_ID:
      return 0;
    case BIGMODEL_PROVIDER_ID:
      return 1;
    default:
      return 10 + provider.order;
  }
}

export function resolveVisibleLoginProviders(providers: OAuthProviderMeta[]): OAuthProviderMeta[] {
  // Keep the stable order of Z.ai first and BigModel second.
  return [...providers].sort((left, right) => {
    return getProviderPriority(left) - getProviderPriority(right);
  });
}

export function resolveSingleLoginProvider(
  providers: OAuthProviderMeta[],
  region: SingleLoginRegion,
): OAuthProviderMeta["id"] | null {
  const providerId = region === "domestic" ? ZAI_CN_PROVIDER_ID : ZAI_PROVIDER_ID;
  return providers.find((provider) => provider.id === providerId && provider.enabled)?.id ?? null;
}

export function resolveLoginRetryProvider({
  pendingProvider,
  lastAttemptProvider,
  providers,
}: {
  pendingProvider: OAuthProviderMeta["id"] | null;
  lastAttemptProvider: OAuthProviderMeta["id"] | null;
  providers: OAuthProviderMeta[];
}): OAuthProviderMeta["id"] | null {
  return pendingProvider ?? lastAttemptProvider ?? providers[0]?.id ?? null;
}
