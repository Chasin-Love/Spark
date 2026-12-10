import { createBrowserNonce } from "#src/auth/oauthStateCodec.js";
import { BIGMODEL_PROVIDER_ID, ZAI_PROVIDER_ID, type UserInfo } from "@spark/shared";
import {
  forwardRegionalOAuthCallback,
  initializeRegionalOAuth,
  pollRegionalOAuth,
  waitForRegionalPoll,
  type RegionalOAuthProvider,
} from "#src/auth/webRegionalOAuth.js";
import {
  BrowserOAuthCredentialRepo,
  type PendingOAuthLogin,
  type PendingRegionalFlow,
  type WebOAuthProviderId,
} from "./browserOAuthCredentialRepo.js";
import {
  buildOAuthState,
  buildReturnToCallbackUrl,
  buildWebRemoteOAuthRedirectUri,
  isTrustedDevReturnTo,
  parseOAuthState,
  parseOptionalUrl,
  resolveSafeAppReturnTo,
} from "./oauthStateCodec.js";
import { WEB_ZAI_OAUTH_CONFIG, type WebZaiOAuthConfig } from "./webZaiOAuthConfig.js";
import { ZaiWebOAuthProvider } from "./zaiWebOAuthProvider.js";

interface WebAuthServiceRuntime {
  assign(url: string): void;
  createNonce(): string;
  getCurrentHref(): string;
  getCurrentOrigin(): string;
  replace(url: string): void;
}

interface WebAuthServiceDependencies {
  config?: WebZaiOAuthConfig;
  provider?: ZaiWebOAuthProvider;
  repo?: BrowserOAuthCredentialRepo;
  runtime?: WebAuthServiceRuntime;
}

interface WebAuthLoginOptions {
  signal?: AbortSignal;
  devReturnTo?: string;
  appReturnTo?: string;
  redirectUri?: string;
  /** defaults to zai, keeping the existing behavior of entries like /remote unchanged. */
  provider?: WebOAuthProviderId;
}

export interface WebAuthCallbackResult {
  userInfo: UserInfo;
  appReturnTo: string | null;
}

function createDefaultRuntime(): WebAuthServiceRuntime {
  return {
    assign: (url) => {
      window.location.assign(url);
    },
    createNonce: createBrowserNonce,
    getCurrentHref: () => window.location.href,
    getCurrentOrigin: () => window.location.origin,
    replace: (url) => {
      window.location.replace(url);
    },
  };
}

export class WebAuthService {
  private readonly config: WebZaiOAuthConfig;
  private readonly provider: ZaiWebOAuthProvider;
  private readonly repo: BrowserOAuthCredentialRepo;
  private readonly runtime: WebAuthServiceRuntime;
  private loginController: AbortController | null = null;

  constructor(dependencies: WebAuthServiceDependencies = {}) {
    this.config = dependencies.config ?? WEB_ZAI_OAUTH_CONFIG;
    this.provider = dependencies.provider ?? new ZaiWebOAuthProvider(this.config);
    this.repo = dependencies.repo ?? new BrowserOAuthCredentialRepo();
    this.runtime = dependencies.runtime ?? createDefaultRuntime();
  }

  async startLogin(options: WebAuthLoginOptions = {}): Promise<void> {
    this.loginController?.abort();
    if (options.provider === BIGMODEL_PROVIDER_ID) {
      await this.startLegacyLogin(options);
      return;
    }
    const controller = new AbortController();
    this.loginController = controller;
    const abort = () => controller.abort();
    options.signal?.addEventListener("abort", abort, { once: true });
    if (options.signal?.aborted) controller.abort();
    const nonce = this.runtime.createNonce();
    let navigated = false;
    try {
      controller.signal.throwIfAborted();
      const expected = await this.repo.beginLoginAttempt(nonce);
      const pollToken = Array.from(crypto.getRandomValues(new Uint8Array(32)), (value) =>
        value.toString(16).padStart(2, "0"),
      ).join("");
      const provider = options.provider ?? ZAI_PROVIDER_ID;
      const flow = await initializeRegionalOAuth(provider, pollToken, controller.signal);
      controller.signal.throwIfAborted();
      if (!this.repo.ownsLoginAttempt(nonce, expected))
        throw new Error("OAuth session was superseded");
      const currentOrigin = this.runtime.getCurrentOrigin();
      const appReturnTo = options.appReturnTo ?? this.runtime.getCurrentHref();
      const redirectUri = buildWebRemoteOAuthRedirectUri(
        options.redirectUri ?? this.config.redirectUri,
        appReturnTo,
        { currentOrigin },
      );
      const safeReturnTo = resolveSafeAppReturnTo(appReturnTo, { currentOrigin });
      // Bug cause: 3.18 opened the authorization in a new tab via window.open with the original page polling from memory. In the App's built-in browser the popup is null,
      // and replacing the current page or backgrounding the original page broke login. Switched to same-page navigation: the flow is recorded in same-origin pending and the callback page continues;
      // only redirect_uri changes - authorization site, client_id and state still come from the server's response.
      this.repo.savePendingLogin({
        nonce,
        provider,
        redirectUri,
        expectedSession: expected,
        ...(safeReturnTo ? { appReturnTo: safeReturnTo } : {}),
        regional: {
          flowId: flow.flowId,
          pollToken,
          state: flow.state,
          intervalMs: flow.intervalMs,
          // the remaining lifetime is computed from the server's server_time; the deadline is converted to the local clock, and the callback page compares against the same clock.
          deadline: Date.now() + flow.lifetimeMs,
        },
      });
      const authorizeUrl = new URL(flow.authorizeUrl);
      authorizeUrl.searchParams.set("redirect_uri", redirectUri);
      navigated = true;
      this.runtime.assign(authorizeUrl.toString());
    } finally {
      options.signal?.removeEventListener("abort", abort);
      if (this.loginController === controller) this.loginController = null;
      if (!navigated) {
        // cancelled or failed before navigation: this pending is voided together with the attempt, nothing left for the callback page.
        this.repo.takePendingLogin(nonce);
        await this.repo.finishLoginAttempt(nonce);
      }
    }
  }

  private async startLegacyLogin(options: WebAuthLoginOptions): Promise<void> {
    const nonce = this.runtime.createNonce();
    const provider = options.provider ?? ZAI_PROVIDER_ID;
    const appReturnTo = options.appReturnTo ?? this.runtime.getCurrentHref();
    const returnToOptions = { currentOrigin: this.runtime.getCurrentOrigin() };
    const redirectUri = buildWebRemoteOAuthRedirectUri(
      options.redirectUri ?? this.config.redirectUri,
      appReturnTo,
      returnToOptions,
    );
    const expectedSession = await this.repo.beginLoginAttempt(nonce);
    this.repo.savePendingLogin({ nonce, provider, redirectUri, expectedSession });

    const state = buildOAuthState({
      nonce,
      app_return_to: appReturnTo,
      ...(options.devReturnTo
        ? {
            return_to: buildWebRemoteOAuthRedirectUri(
              options.devReturnTo,
              appReturnTo,
              returnToOptions,
            ),
          }
        : {}),
    });

    this.runtime.assign(
      this.provider.buildAuthorizeUrl({
        state,
        provider,
        redirectUri,
      }),
    );
  }

  /** called before the callback page renders: after failure, "log in again" returns to the initiating page. Read-only, does not consume pending. */
  resolveCallbackReturnTo(url: string): string | null {
    const state = new URL(url).searchParams.get("state")?.trim();
    if (!state) return null;
    const regional = this.repo.findRegionalPendingLogin(state);
    if (regional) return regional.appReturnTo ?? null;
    return resolveSafeAppReturnTo(parseOAuthState(state)?.app_return_to, {
      currentOrigin: this.runtime.getCurrentOrigin(),
    });
  }

  async handleCallback(url: string): Promise<WebAuthCallbackResult | null> {
    const callback = this.provider.parseCallbackParams(url);
    // the regional login's state is the server's flow state, not a locally encoded state; find the pending by it first.
    const regionalLogin = this.repo.takeRegionalPendingLogin(callback.state);
    if (regionalLogin?.regional)
      return this.completeRegionalCallback(callback, regionalLogin, regionalLogin.regional);
    const statePayload = parseOAuthState(callback.state);
    if (!statePayload) {
      throw new Error("OAuth state is invalid");
    }

    const returnToUrl = parseOptionalUrl(statePayload.return_to);
    if (returnToUrl && returnToUrl.origin !== this.runtime.getCurrentOrigin()) {
      if (this.config.allowDevReturnToRedirect && isTrustedDevReturnTo(returnToUrl)) {
        const redirectUrl = buildReturnToCallbackUrl(returnToUrl.toString(), {
          ...(callback.code ? { code: callback.code } : {}),
          ...(callback.error ? { error: callback.error } : {}),
          state: callback.state,
        });
        if (redirectUrl) {
          this.runtime.replace(redirectUrl);
          return null;
        }
      }
    }

    if (callback.error) {
      throw new Error(`OAuth login failed: ${callback.error}`);
    }

    if (!callback.code) {
      throw new Error("OAuth callback missing code");
    }

    // provider and callback URL must come from the record saved before navigation: authorize parameter names and the access_token's
    // location in the token response are provider-specific, and the token request also needs the full callback URL from authorization time.
    const pendingLogin = this.repo.takePendingLogin(statePayload.nonce);
    if (!pendingLogin) {
      throw new Error("OAuth CSRF check failed");
    }
    const { provider, redirectUri, expectedSession } = pendingLogin;
    // the start snapshot comes from initiation time; a late callback cannot re-claim write eligibility for the current session.
    if (!this.repo.ownsLoginAttempt(pendingLogin.nonce, expectedSession))
      throw new Error("OAuth session was superseded");
    const exchange = await this.provider.exchangeToken({
      code: callback.code,
      state: callback.state,
      provider,
      redirectUri,
    });

    const token = exchange.tokenSet.forgeJwtToken;
    if (
      !token ||
      !(await this.repo.commitPrimarySession(
        {
          provider,
          forgeJwtToken: token,
          userInfo: exchange.userInfo,
          revision: this.runtime.createNonce(),
          ...(exchange.tokenSet.accessToken
            ? { businessAccessToken: exchange.tokenSet.accessToken }
            : {}),
        },
        expectedSession,
        pendingLogin.nonce,
      ))
    )
      throw new Error("OAuth session was superseded");

    return {
      userInfo: exchange.userInfo,
      appReturnTo: resolveSafeAppReturnTo(statePayload.app_return_to, {
        currentOrigin: this.runtime.getCurrentOrigin(),
      }),
    };
  }

  private async completeRegionalCallback(
    callback: { code?: string; error?: string; state: string },
    pending: PendingOAuthLogin,
    flow: PendingRegionalFlow,
  ): Promise<WebAuthCallbackResult> {
    const controller = new AbortController();
    let expiryTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      if (callback.error) throw new Error(`OAuth login failed: ${callback.error}`);
      if (!callback.code) throw new Error("OAuth callback missing code");
      // the start snapshot comes from initiation time; a new login/logout in another tab during navigation voids this result.
      if (!this.repo.ownsLoginAttempt(pending.nonce, pending.expectedSession))
        throw new Error("OAuth session was superseded");
      const remainingMs = flow.deadline - Date.now();
      if (remainingMs <= 0) throw new Error("OAuth flow expired");
      expiryTimer = setTimeout(
        () => controller.abort(new Error("OAuth flow expired")),
        remainingMs,
      );
      const provider = pending.provider as RegionalOAuthProvider;
      await forwardRegionalOAuthCallback(
        provider,
        callback.code,
        callback.state,
        controller.signal,
      );
      while (true) {
        if (!this.repo.ownsLoginAttempt(pending.nonce, pending.expectedSession))
          throw new Error("OAuth session was superseded");
        const session = await pollRegionalOAuth(
          { flowId: flow.flowId, provider },
          flow.pollToken,
          controller.signal,
        );
        if (session) {
          if (
            !(await this.repo.commitPrimarySession(
              { ...session, provider, revision: pending.nonce },
              pending.expectedSession,
              pending.nonce,
              controller.signal,
            ))
          )
            throw new Error("OAuth session was superseded");
          return { userInfo: session.userInfo, appReturnTo: pending.appReturnTo ?? null };
        }
        await waitForRegionalPoll(flow.intervalMs, controller.signal);
      }
    } finally {
      clearTimeout(expiryTimer);
      await this.repo.finishLoginAttempt(pending.nonce);
    }
  }

  async restoreCachedSession(): Promise<UserInfo | null> {
    return this.repo.loadCachedSession();
  }

  restoreCachedSessionState() {
    return this.repo.loadCachedSessionState();
  }

  subscribeSessionChange(listener: () => void): () => void {
    return this.repo.subscribeSessionChange(listener);
  }

  getSessionRevision(): string | null {
    return this.repo.getSessionRevision();
  }

  getSparkJwtToken(): string | null {
    return this.repo.loadSparkJwtToken();
  }

  /** display data for the device page's account row; read-only, not part of login judgment. */
  getActiveAccount(): {
    displayName: string;
    avatarUrl?: string;
    provider: WebOAuthProviderId;
  } | null {
    const account = this.repo.loadActiveAccount();
    if (!account) return null;
    const { userInfo, provider } = account;
    return {
      displayName: userInfo.displayName.trim() || userInfo.username,
      ...(userInfo.avatarUrl ? { avatarUrl: userInfo.avatarUrl } : {}),
      provider,
    };
  }

  async logout(): Promise<void> {
    this.loginController?.abort();
    await this.repo.clearSession();
  }
}

export function createWebAuthService(): WebAuthService {
  return new WebAuthService();
}
