import type { FetchLike, AuthProvider } from "@modelcontextprotocol/client";
import type { Logger, McpOAuthConfig } from "@spark/contracts";
import type { SharedSparkCredentialStore } from "../auth/shared-credentials.js";
import { isCanonicalTokenNearExpiry, loadCredentialPair } from "./oauth-credentials.js";
import { createInteractiveAuthorizationRequiredError } from "./oauth-errors.js";
import { refreshMcpOAuthTokensUnderLock } from "./oauth-refresh.js";

type McpAuthorizationCodeOAuthConfig = Extract<McpOAuthConfig, { type: "authorization_code" }>;

export interface CreateMcpOAuthTokenProviderInput {
  config: McpAuthorizationCodeOAuthConfig;
  credentialStore: SharedSparkCredentialStore;
  fetchFn?: FetchLike;
  keyPrefix: string;
  logger?: Logger;
  serverName: string;
  serverUrl: string;
}

/**
 * Phase 1 runtime AuthProvider.
 *
 * Implements only \`token()\` and \`onUnauthorized()\`, and is **not** an \`OAuthClientProvider\`: the transport's
 * \`isOAuthClientProvider()\` check therefore returns false and \`_oauthProvider\` stays empty
 * (client@2.0.0 \`index.mjs:4977-4980\`), so:
 *
 * - connecting does no discovery, no DCR, and opens no callback listener;
 * - a 401 only calls our \`onUnauthorized()\` and auto-retries once; the SDK's \`auth()\` never takes part,
 *   and every refresh is forced into our cross-process single-flight lock.
 *
 * Never pass an \`OAuthClientProvider\` to the runtime transport: it would be wrapped by \`adaptOAuthProvider\`,
 * a 401 would walk the SDK's \`handleOAuthUnauthorized()\` -> \`auth()\`, bypassing the refresh lock, and the concurrent refresh problem would return at once.
 */
export function createMcpOAuthTokenProvider(
  input: CreateMcpOAuthTokenProviderInput,
): AuthProvider {
  const refreshInput = {
    credentialStore: input.credentialStore,
    ...(input.fetchFn ? { fetchFn: input.fetchFn } : {}),
    keyPrefix: input.keyPrefix,
    ...(input.logger ? { logger: input.logger } : {}),
    serverName: input.serverName,
    serverUrl: input.serverUrl,
    ...(input.config.clientId ? { staticClientId: input.config.clientId } : {}),
  };

  return {
    async token(): Promise<string | undefined> {
      const pair = await loadCredentialPair(input.credentialStore, input.keyPrefix);
      // Returns undefined when there is no token: the request goes out, gets a 401, and onUnauthorized classifies it uniformly.
      if (!pair?.tokens) return undefined;
      if (!isCanonicalTokenNearExpiry(pair)) return pair.tokens.access_token;
      // Proactive refresh near expiry. With no refresh token, ride the current value to the 401 instead of inventing a refresh.
      if (!pair.tokens.refresh_token) return pair.tokens.access_token;
      return await refreshMcpOAuthTokensUnderLock({ ...refreshInput, reactive: false });
    },

    async onUnauthorized(): Promise<void> {
      const pair = await loadCredentialPair(input.credentialStore, input.keyPrefix);
      if (!pair?.tokens?.refresh_token) {
        throw createInteractiveAuthorizationRequiredError({
          reason: pair?.tokens ? "no_refresh_token" : "no_credentials",
          serverName: input.serverName,
        });
      }
      // The contract is "make the next token() return a usable token"; the return value itself is ignored by the SDK. The refresh result is already published to
      // canonical, and the next token() rereads it.
      await refreshMcpOAuthTokensUnderLock({ ...refreshInput, reactive: true });
    },
  };
}
