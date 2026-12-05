import type { OAuthCachedSessionRestoreResult, UserInfo } from "@spark/shared";

export type WebOAuthProviderId = "zai" | "zai_cn" | "bigmodel";

/** sessions belong to the repository; reads never write, login/logout await persistence, and subscriptions carry no credentials. */
export interface WebAuthContract {
  startLogin(options?: {
    provider?: WebOAuthProviderId;
    signal?: AbortSignal;
    devReturnTo?: string;
    appReturnTo?: string;
    redirectUri?: string;
  }): Promise<void>;
  logout(): Promise<void>;
  restoreCachedSession(): Promise<UserInfo | null>;
  restoreCachedSessionState(): OAuthCachedSessionRestoreResult;
  getSparkJwtToken(): string | null;
  getSessionRevision(): string | null;
  getActiveAccount(): {
    displayName: string;
    avatarUrl?: string;
    provider: WebOAuthProviderId;
  } | null;
  subscribeSessionChange(listener: () => void): () => void;
}
export type WebAuthService = WebAuthContract;
