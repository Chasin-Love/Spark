import { createBrowserNonce } from "#src/auth/oauthStateCodec.js";
import type { WebOAuthProviderId } from "#src/auth/contract.js";
export type { WebOAuthProviderId } from "#src/auth/contract.js";
import {
  BIGMODEL_PROVIDER_ID,
  ZAI_PROVIDER_ID,
  ZAI_CN_PROVIDER_ID,
  type OAuthProviderId,
  type OAuthTokenSet,
  type OAuthCachedSessionRestoreResult,
  type UserInfo,
  resolveJwtExpiration,
} from "@spark/shared";
import { toUserInfo } from "./zaiWebOAuthProvider.js";

const ACTIVE_PROVIDER_KEY = "oauth:active_provider";
const SPARK_JWT_TOKEN_KEY = "zcodejwttoken";
const ZAI_ACCESS_TOKEN_KEY = "oauth:zai:access_token";
const ZAI_USER_INFO_KEY = "oauth:zai:user_info";
const BIGMODEL_ACCESS_TOKEN_KEY = "oauth:bigmodel:access_token";
const BIGMODEL_USER_INFO_KEY = "oauth:bigmodel:user_info";
const OAUTH_PENDING_LOGINS_KEY = "oauth_pending_logins";
const BROWSER_SESSION_KEY = "oauth:browser_session";
const LOGIN_ATTEMPT_KEY = "oauth:browser_login_attempt";
const SESSION_EPOCH_KEY = "oauth:browser_session_epoch";
// multiple tabs in one browser can start logins simultaneously; keep only the most recent few so abandoned logins do not accumulate forever.
const MAX_PENDING_LOGINS = 5;

export function isWebOAuthProviderId(value: unknown): value is WebOAuthProviderId {
  return (
    value === ZAI_PROVIDER_ID || value === ZAI_CN_PROVIDER_ID || value === BIGMODEL_PROVIDER_ID
  );
}

/** historical channel keys exist for compatibility reads only; new logins write one complete session uniformly. */
function providerKeys(provider: WebOAuthProviderId): { accessToken: string; userInfo: string } {
  if (provider === ZAI_CN_PROVIDER_ID)
    return { accessToken: "oauth:zai_cn:access_token", userInfo: "oauth:zai_cn:user_info" };
  return provider === BIGMODEL_PROVIDER_ID
    ? { accessToken: BIGMODEL_ACCESS_TOKEN_KEY, userInfo: BIGMODEL_USER_INFO_KEY }
    : { accessToken: ZAI_ACCESS_TOKEN_KEY, userInfo: ZAI_USER_INFO_KEY };
}

interface BrowserOAuthSession {
  version: 1;
  provider: WebOAuthProviderId;
  userInfo: UserInfo;
  zcodeJwtToken: string;
  revision: string;
  /** business material for the current channel only, for the same-origin official site; not a linked-account credential. */
  businessAccessToken?: string;
}

interface BrowserOAuthCredentialRepoStorage {
  localStorage: Storage;
}

/**
 * the flow before a regional login (zai / zai_cn) navigates away.
 *
 * Bug cause: 3.18 opened the authorization in a new tab via window.open with the original page polling from memory; in the App's built-in browser the popup is null,
 * and replacing the current page or backgrounding the original page broke login. After switching to same-page navigation the original page's memory no longer exists, so the poll credential must
 * land in same-origin localStorage with the pending, letting the callback page (possibly another tab) keep polling the same flow.
 */
export interface PendingRegionalFlow {
  flowId: string;
  /** random credential valid for this flow only; deleted on read and cleared with the pending on exit. */
  pollToken: string;
  /** server-side authorization state; the callback finds this record by it. */
  state: string;
  intervalMs: number;
  /** deadline on the local clock: Date.now() at initiation + the remaining lifetime computed from server_time. */
  deadline: number;
}

/** one navigate-away login: the callback page validates state with it and completes login with the same provider and callback URL. */
export interface PendingOAuthLogin {
  nonce: string;
  provider: WebOAuthProviderId;
  redirectUri: string;
  expectedSession: string;
  /** the regional login's state comes from the server and cannot carry a return address, so it is recorded here. */
  appReturnTo?: string;
  regional?: PendingRegionalFlow;
}

function isPendingRegionalFlow(value: unknown): value is PendingRegionalFlow {
  if (!value || typeof value !== "object") return false;
  const flow = value as Partial<Record<keyof PendingRegionalFlow, unknown>>;
  return (
    typeof flow.flowId === "string" &&
    hasText(flow.flowId) &&
    typeof flow.pollToken === "string" &&
    hasText(flow.pollToken) &&
    typeof flow.state === "string" &&
    hasText(flow.state) &&
    typeof flow.intervalMs === "number" &&
    Number.isFinite(flow.intervalMs) &&
    typeof flow.deadline === "number" &&
    Number.isFinite(flow.deadline)
  );
}

function isPendingOAuthLogin(value: unknown): value is PendingOAuthLogin {
  if (!value || typeof value !== "object") return false;
  const login = value as Partial<Record<keyof PendingOAuthLogin, unknown>>;
  return (
    typeof login.nonce === "string" &&
    hasText(login.nonce) &&
    isWebOAuthProviderId(login.provider) &&
    typeof login.redirectUri === "string" &&
    hasText(login.redirectUri) &&
    typeof login.expectedSession === "string" &&
    hasText(login.expectedSession) &&
    (login.appReturnTo === undefined || typeof login.appReturnTo === "string") &&
    (login.regional === undefined || isPendingRegionalFlow(login.regional))
  );
}

interface BrowserOAuthCredentialRepoOptions {
  now?: () => number;
}

interface WebZaiTokenSet {
  zcodeJwtToken: string;
  zaiAccessToken: string;
  expiresAt?: number;
}

function getBrowserStorage(): BrowserOAuthCredentialRepoStorage {
  return { localStorage: window.localStorage };
}

function hasText(value: string | null): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

/** browser OAuth credential repository: centralizes localStorage reads/writes so auth-state judgments do not scatter across the business layer. */
export class BrowserOAuthCredentialRepo {
  private readonly localStorage: Storage;
  private readonly now: () => number;

  constructor(
    storage: BrowserOAuthCredentialRepoStorage = getBrowserStorage(),
    options: BrowserOAuthCredentialRepoOptions = {},
  ) {
    this.localStorage = storage.localStorage;
    this.now = options.now ?? Date.now;
  }

  private readPrimarySession(): BrowserOAuthSession | null {
    try {
      const raw = this.localStorage.getItem(BROWSER_SESSION_KEY);
      if (!raw) return null;
      const session = JSON.parse(raw) as BrowserOAuthSession;
      const userInfo = toUserInfo(session.userInfo);
      return session.version === 1 &&
        isWebOAuthProviderId(session.provider) &&
        userInfo &&
        userInfo.id !== "unknown" &&
        hasText(session.zcodeJwtToken) &&
        hasText(session.revision)
        ? { ...session, userInfo }
        : null;
    } catch {
      return null;
    }
  }

  private sessionSnapshot(): string {
    return JSON.stringify(
      [
        BROWSER_SESSION_KEY,
        SESSION_EPOCH_KEY,
        ACTIVE_PROVIDER_KEY,
        SPARK_JWT_TOKEN_KEY,
        ZAI_ACCESS_TOKEN_KEY,
        ZAI_USER_INFO_KEY,
        BIGMODEL_ACCESS_TOKEN_KEY,
        BIGMODEL_USER_INFO_KEY,
      ].map((key) => this.localStorage.getItem(key)),
    );
  }

  private withSessionLock<T>(run: () => T): Promise<T> {
    if (!navigator.locks)
      return Promise.reject(new Error("Browser session locking is unavailable"));
    return navigator.locks.request("zcode-browser-oauth", run);
  }

  beginLoginAttempt(nonce: string): Promise<string> {
    return this.withSessionLock(() => {
      this.localStorage.setItem(LOGIN_ATTEMPT_KEY, nonce);
      return this.sessionSnapshot();
    });
  }

  ownsLoginAttempt(nonce: string, expected: string): boolean {
    return (
      this.localStorage.getItem(LOGIN_ATTEMPT_KEY) === nonce && this.sessionSnapshot() === expected
    );
  }

  finishLoginAttempt(nonce: string): Promise<void> {
    if (this.localStorage.getItem(LOGIN_ATTEMPT_KEY) !== nonce) return Promise.resolve();
    // a lockless browser creates no new attempt; cleaning an old attempt must not overwrite the original login error.
    if (!navigator.locks) return Promise.resolve();
    return this.withSessionLock(() => {
      if (this.localStorage.getItem(LOGIN_ATTEMPT_KEY) === nonce)
        this.localStorage.removeItem(LOGIN_ATTEMPT_KEY);
    });
  }

  commitPrimarySession(
    session: Omit<BrowserOAuthSession, "version">,
    expected: string,
    nonce: string,
    signal?: AbortSignal,
  ): Promise<boolean> {
    return this.withSessionLock(() => {
      // an old ready/old callback from another tab must not overwrite a newer login or logout; the check and the single-record commit share one lock.
      if (
        signal?.aborted ||
        this.sessionSnapshot() !== expected ||
        this.localStorage.getItem(LOGIN_ATTEMPT_KEY) !== nonce
      )
        return false;
      this.localStorage.setItem(BROWSER_SESSION_KEY, JSON.stringify({ version: 1, ...session }));
      this.localStorage.removeItem(LOGIN_ATTEMPT_KEY);
      window.dispatchEvent(new Event("zcode-browser-auth-change"));
      return true;
    });
  }

  subscribeSessionChange(listener: () => void): () => void {
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key.startsWith("oauth:") || event.key === SPARK_JWT_TOKEN_KEY)
        listener();
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener("zcode-browser-auth-change", listener);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("zcode-browser-auth-change", listener);
    };
  }

  getSessionRevision(): string | null {
    if (this.localStorage.getItem(BROWSER_SESSION_KEY) !== null)
      return this.readPrimarySession()?.revision ?? null;
    const account = this.loadActiveAccount();
    return account
      ? JSON.stringify([
          account.provider,
          account.userInfo,
          this.localStorage.getItem(SESSION_EPOCH_KEY),
        ])
      : null;
  }

  clearSession(): Promise<void> {
    // logout is still allowed without Web Locks; a new login does not support lockless commit, so it cannot commit concurrently with this cleanup.
    if (!navigator.locks) {
      this.clearAll();
      return Promise.resolve();
    }
    return this.withSessionLock(() => this.clearAll());
  }

  saveTokenSet(tokenSet: WebZaiTokenSet | OAuthTokenSet, provider: WebOAuthProviderId): void {
    const accessToken =
      "zaiAccessToken" in tokenSet ? tokenSet.zaiAccessToken : tokenSet.accessToken;
    const zcodeJwtToken = tokenSet.zcodeJwtToken;

    this.localStorage.setItem(providerKeys(provider).accessToken, accessToken);
    if (zcodeJwtToken) {
      this.localStorage.setItem(SPARK_JWT_TOKEN_KEY, zcodeJwtToken);
    } else {
      this.localStorage.removeItem(SPARK_JWT_TOKEN_KEY);
    }
  }

  saveUserInfo(user: unknown, provider: WebOAuthProviderId): void {
    const rawUserInfo = JSON.stringify(user);
    this.localStorage.setItem(providerKeys(provider).userInfo, rawUserInfo);
  }

  setActiveProvider(provider: WebOAuthProviderId | null): void {
    if (!provider) {
      this.localStorage.removeItem(ACTIVE_PROVIDER_KEY);
      return;
    }

    this.localStorage.setItem(ACTIVE_PROVIDER_KEY, provider);
  }

  getActiveProvider(): OAuthProviderId | null {
    if (this.localStorage.getItem(BROWSER_SESSION_KEY) !== null)
      return this.readPrimarySession()?.provider ?? null;
    return this.localStorage.getItem(ACTIVE_PROVIDER_KEY);
  }

  loadCachedSession(): UserInfo | null {
    const result = this.loadCachedSessionState();
    return result.status === "authenticated" ? result.userInfo : null;
  }

  /**
 * read-only account display data (the device page's account row). Not a login gate: no JWT validation, no cleanup of partial credentials,
 * otherwise rendering the list once could log the user out early; login facts are still decided by loadCachedSessionState / JWT.
   */
  loadActiveAccount(): { provider: WebOAuthProviderId; userInfo: UserInfo } | null {
    try {
      if (this.localStorage.getItem(BROWSER_SESSION_KEY) !== null) {
        const session = this.readPrimarySession();
        return session ? { provider: session.provider, userInfo: session.userInfo } : null;
      }
      const provider = this.localStorage.getItem(ACTIVE_PROVIDER_KEY);
      if (!isWebOAuthProviderId(provider)) return null;
      const rawUserInfo = this.localStorage.getItem(providerKeys(provider).userInfo);
      if (!hasText(rawUserInfo)) return null;
      const userInfo = toUserInfo(JSON.parse(rawUserInfo));
      return userInfo ? { provider, userInfo } : null;
    } catch {
      return null;
    }
  }

  loadCachedSessionState(): OAuthCachedSessionRestoreResult {
    if (this.localStorage.getItem(BROWSER_SESSION_KEY) !== null) {
      const session = this.readPrimarySession();
      if (!session) return { status: "signed-out" };
      return resolveJwtExpiration(session.zcodeJwtToken, this.now()).kind === "expired"
        ? { status: "reauthentication-required", reason: "jwt-expired" }
        : { status: "authenticated", userInfo: session.userInfo };
    }
    const activeProvider = this.localStorage.getItem(ACTIVE_PROVIDER_KEY);
    const zcodeJwtToken = this.localStorage.getItem(SPARK_JWT_TOKEN_KEY);
    // there is only one activeProvider at a time (switching provider = re-login and overwrite), so key segments are read by it.
    const keys = isWebOAuthProviderId(activeProvider) ? providerKeys(activeProvider) : null;
    const accessToken = keys ? this.localStorage.getItem(keys.accessToken) : null;
    const rawUserInfo = keys ? this.localStorage.getItem(keys.userInfo) : null;

    if (!keys || !hasText(zcodeJwtToken) || !hasText(accessToken) || !hasText(rawUserInfo)) {
      return { status: "signed-out" };
    }

    if (resolveJwtExpiration(zcodeJwtToken, this.now()).kind === "expired") {
      // Web localStorage used to check only whether a JWT existed, restoring a fake login state after expiry.
      return { status: "reauthentication-required", reason: "jwt-expired" };
    }

    try {
      const userInfo = toUserInfo(JSON.parse(rawUserInfo));
      if (userInfo) {
        return { status: "authenticated", userInfo };
      }
    } catch {
      // localStorage may hold corrupted JSON from an old version or manual edits.
      // return logged-out on read-only here, so rendering or an old read task cannot mistakenly clear the new session.
    }

    return { status: "signed-out" };
  }

  loadSparkJwtToken(): string | null {
    // loadCachedSessionState is read-only; optional config reads never clean an expired or partial login state along the way.
    const session = this.loadCachedSessionState();
    if (session.status !== "authenticated") return null;
    return (
      this.readPrimarySession()?.zcodeJwtToken ??
      this.localStorage.getItem(SPARK_JWT_TOKEN_KEY)?.trim() ??
      null
    );
  }

  clearAll(): void {
    // even if there was no login at logout time, in-flight old callbacks must be invalidated; a clear must not be misjudged as no change.
    this.localStorage.setItem(SESSION_EPOCH_KEY, createBrowserNonce());
    this.localStorage.removeItem(BROWSER_SESSION_KEY);
    this.localStorage.removeItem(LOGIN_ATTEMPT_KEY);
    this.localStorage.removeItem(OAUTH_PENDING_LOGINS_KEY);
    this.localStorage.removeItem(ACTIVE_PROVIDER_KEY);
    this.localStorage.removeItem(SPARK_JWT_TOKEN_KEY);
    // clear both providers' key segments together: switching provider must not leave fragments of the previous identity,
    // otherwise loadCachedSessionState may read half a credential set.
    this.localStorage.removeItem(ZAI_ACCESS_TOKEN_KEY);
    this.localStorage.removeItem(ZAI_USER_INFO_KEY);
    this.localStorage.removeItem(BIGMODEL_ACCESS_TOKEN_KEY);
    this.localStorage.removeItem(BIGMODEL_USER_INFO_KEY);
    this.localStorage.removeItem("oauth:zai_cn:access_token");
    this.localStorage.removeItem("oauth:zai_cn:user_info");
    window.dispatchEvent(new Event("zcode-browser-auth-change"));
  }

  /**
 * remembers this navigate-away login, distinguished by nonce.
   *
 * fix: nonce/provider/callback URL used to live in the initiating page's sessionStorage. On some phone browsers the OAuth
 * callback does not land in the tab that started login, or the tab was reclaimed and rebuilt by the system, so the callback page cannot read the nonce
 * and reported "OAuth CSRF check failed" before the token exchange - and re-login failed the same way. After moving to same-origin localStorage, any tab
 * of the same browser can complete the callback; the nonce stays random and single-use, so CSRF strength is unchanged.
   */
  savePendingLogin(login: PendingOAuthLogin): void {
    const logins = this.readPendingLogins().filter((pending) => pending.nonce !== login.nonce);
    this.writePendingLogins([...logins, login].slice(-MAX_PENDING_LOGINS));
  }

  /** takes out and deletes the login record for a nonce; other tabs' records are untouched when not found. */
  takePendingLogin(nonce: string): PendingOAuthLogin | null {
    const logins = this.readPendingLogins();
    const login = logins.find((pending) => pending.nonce === nonce);
    if (!login) return null;
    this.writePendingLogins(logins.filter((pending) => pending !== login));
    return login;
  }

  /** read-only: the callback page uses it to determine the retry address before rendering; does not consume the record. */
  findRegionalPendingLogin(state: string): PendingOAuthLogin | null {
    return this.readPendingLogins().find((pending) => pending.regional?.state === state) ?? null;
  }

  /** takes out and deletes the regional login record for a server state; other records are untouched when not found. */
  takeRegionalPendingLogin(state: string): PendingOAuthLogin | null {
    const login = this.findRegionalPendingLogin(state);
    return login ? this.takePendingLogin(login.nonce) : null;
  }

  private readPendingLogins(): PendingOAuthLogin[] {
    const raw = this.localStorage.getItem(OAUTH_PENDING_LOGINS_KEY);
    if (!raw) return [];
    try {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter(isPendingOAuthLogin) : [];
    } catch {
      // a corrupted record must not count as this login; the next login initiation overwrites it wholesale.
      return [];
    }
  }

  private writePendingLogins(logins: PendingOAuthLogin[]): void {
    if (logins.length > 0) {
      this.localStorage.setItem(OAUTH_PENDING_LOGINS_KEY, JSON.stringify(logins));
    } else {
      this.localStorage.removeItem(OAUTH_PENDING_LOGINS_KEY);
    }
  }
}
