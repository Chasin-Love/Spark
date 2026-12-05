import { dirname, join } from "node:path";
import {
  discoverOAuthServerInfo,
  OAuthError,
  OAuthErrorCode,
  refreshAuthorization,
  selectResourceURL,
  type AuthorizationServerMetadata,
  type FetchLike,
  type OAuthDiscoveryState,
} from "@modelcontextprotocol/client";
import type { Logger } from "@spark/contracts";
import { isSparkFileLockTimeoutError } from "@spark/shared";
import { withFileLock } from "@spark/shared/node";
import type { SharedSparkCredentialStore } from "../auth/shared-credentials.js";
import {
  invalidateCanonicalCredentials,
  loadCredentialPair,
  publishCanonicalCredentials,
  type CredentialPairSnapshot,
} from "./oauth-credentials.js";
import {
  createInteractiveAuthorizationRequiredError,
  createTemporaryRefreshFailureError,
} from "./oauth-errors.js";
import { sanitizeKeyPrefix } from "./oauth-lease.js";
import { loadDiscoveryRecord, saveDiscoveryRecord } from "./oauth-shared.js";

/**
 * The acquisition budget for the refresh lock.
 *
 * It must cover the in-lock network budget (one discovery + one token request), or waiters would time out before the winner
 * has published the result. \`withFileLock\`'s default is only 8 seconds (privateFilePersistence.ts:9), not enough.
 */
const REFRESH_LOCK_MAX_WAIT_MS = 45_000;

export interface RefreshMcpOAuthTokensInput {
  credentialStore: SharedSparkCredentialStore;
  fetchFn?: FetchLike;
  keyPrefix: string;
  logger?: Logger;
  /**
   * reactive = triggered by a 401's \`onUnauthorized\`.
   *
   * It decides the semantics on network failure: proactive (near-expiry refresh) may fail-soft and return the current value, because that token has not
   * been rejected by the resource server yet; reactive cannot: it was just rejected, returning it guarantees a second 401 and throws
   * \`ClientHttpAuthentication\`, and it would misjudge a transient AS failure as needing interactive authorization.
   */
  reactive: boolean;
  serverName: string;
  serverUrl: string;
  /** A statically configured clientId. When present, \`invalid_client\` cannot heal itself through interactive authorization.*/
  staticClientId?: string;
}

export interface ResolvedAsMetadata {
  authorizationServerUrl: string;
  metadata?: AuthorizationServerMetadata;
  resource?: URL;
}

/**
 * Refreshes the access token inside the cross-process single-flight lock and returns a usable access token.
 *
 * The concurrent refresh problem: multiple CLI processes share one credential file, and \`withFileLock\` only covers credential reads and writes, not the network
 * token exchange. When the access token expires, each process refreshes concurrently with the same refresh token, tripping the authorization server's
 * rotation reuse-detection; the whole token family is revoked, degrading into re-authorization.
 */
export async function refreshMcpOAuthTokensUnderLock(
  input: RefreshMcpOAuthTokensInput,
): Promise<string> {
  const observedGeneration = (await loadCredentialPair(input.credentialStore, input.keyPrefix))
    ?.generation;
  const lockPath = resolveRefreshLockPath(input.credentialStore.filePath, input.keyPrefix);

  try {
    return await withFileLock(lockPath, async () => await refreshLocked(input, observedGeneration), {
      lockMaxWaitMs: REFRESH_LOCK_MAX_WAIT_MS,
    });
  } catch (error) {
    if (!isSparkFileLockTimeoutError(error)) throw error;
    // A lock-wait timeout does not mean the refresh failed: the winner may have published already. Reread first; if the generation changed and a token exists, use it directly.
    const current = await loadCredentialPair(input.credentialStore, input.keyPrefix);
    if (current?.tokens && current.generation !== observedGeneration) {
      return current.tokens.access_token;
    }
    throw createTemporaryRefreshFailureError({ cause: error, serverName: input.serverName });
  }
}

async function refreshLocked(
  input: RefreshMcpOAuthTokensInput,
  observedGeneration: string | undefined,
): Promise<string> {
  const current = await loadCredentialPair(input.credentialStore, input.keyPrefix);

  // Merge: if someone already refreshed while we waited for the lock, reuse it with zero extra requests. This is the key to rotation reuse-detection.
  if (current?.tokens && current.generation !== observedGeneration) {
    return current.tokens.access_token;
  }
  if (!current?.tokens) {
    // The generation changed but the winner left no token (for example it got invalid_grant): this must not be silently returned as "no credentials",
    // it must move into interactive authorization.
    throw createInteractiveAuthorizationRequiredError({
      reason: "no_credentials",
      serverName: input.serverName,
    });
  }
  const refreshToken = current.tokens.refresh_token;
  const clientInformation = current.clientInformation;
  if (!refreshToken || !clientInformation) {
    throw createInteractiveAuthorizationRequiredError({
      reason: "no_refresh_token",
      serverName: input.serverName,
    });
  }

  let resolved: ResolvedAsMetadata;
  try {
    resolved = await resolveAsMetadata(input, current);
  } catch (error) {
    // A discovery failure must never be treated as a grant invalidation.
    return failSoft(input, current, error);
  }

  try {
    const next = await refreshAuthorization(resolved.authorizationServerUrl, {
      clientInformation,
      refreshToken,
      ...(resolved.metadata ? { metadata: resolved.metadata } : {}),
      ...(resolved.resource ? { resource: resolved.resource } : {}),
      ...(input.fetchFn ? { fetchFn: input.fetchFn } : {}),
    });
    const published = await publishCanonicalCredentials(input.credentialStore, input.keyPrefix, {
      clientInformation,
      ...(current.issuer ? { issuer: current.issuer } : {}),
      publishedBy: `refresh:${input.keyPrefix}`,
      tokens: next,
    });
    input.logger?.info("MCP OAuth access token refreshed", {
      event: "mcp.oauth.refresh.completed",
      credentialKeyPrefix: input.keyPrefix,
      mcpServerName: input.serverName,
      processId: process.pid,
      publishedGeneration: published.generation.slice(0, 12),
      reactive: input.reactive,
      refreshTokenRotated: next.refresh_token !== refreshToken,
      status: "completed",
    });
    return next.access_token;
  } catch (error) {
    return await handleRefreshFailure(input, current, error);
  }
}

async function handleRefreshFailure(
  input: RefreshMcpOAuthTokensInput,
  current: CredentialPairSnapshot,
  error: unknown,
): Promise<never | string> {
  const oauthErrorCode = error instanceof OAuthError ? error.code : undefined;
  input.logger?.warn("MCP OAuth access token refresh failed", {
    event: "mcp.oauth.refresh.failed",
    credentialKeyPrefix: input.keyPrefix,
    credentialSource: current.source,
    mcpServerName: input.serverName,
    oauthErrorCode,
    processId: process.pid,
    reactive: input.reactive,
    status: "failed",
  });

  if (oauthErrorCode === OAuthErrorCode.InvalidGrant) {
    // Deterministic invalidation: the refresh token has been revoked or expired. CAS-clears tokens, keeping the client as the re-authorization seed.
    if (current.raw) {
      await invalidateCanonicalCredentials(
        input.credentialStore,
        input.keyPrefix,
        current.raw,
        "tokens",
      );
    }
    throw createInteractiveAuthorizationRequiredError({
      cause: error,
      reason: "invalid_grant",
      serverName: input.serverName,
    });
  }

  if (
    oauthErrorCode === OAuthErrorCode.InvalidClient ||
    oauthErrorCode === OAuthErrorCode.UnauthorizedClient
  ) {
    if (input.staticClientId) {
      // With a statically configured client, invalid_client cannot heal through interactive authorization: Phase 2 would still use the same client,
      // and turning to authorization would only loop. Report it as a config error.
      throw new Error(
        `MCP server ${input.serverName} OAuth client was rejected by the authorization server (invalid_client). ` +
          `The configured clientId is not usable; fix the MCP oauth configuration.`,
        { cause: error },
      );
    }
    if (current.raw) {
      await invalidateCanonicalCredentials(
        input.credentialStore,
        input.keyPrefix,
        current.raw,
        "all",
      );
    }
    throw createInteractiveAuthorizationRequiredError({
      cause: error,
      reason: "invalid_client",
      serverName: input.serverName,
    });
  }

  return failSoft(input, current, error);
}

/**
 * Non-deterministic failures (network, 5xx, \`server_error\`).
 *
 * proactive returns the current value: the token has not been rejected, so the request proceeds, and the 401 path keeps the final say.
 * reactive must throw a temporary error: the current value was just rejected, and returning it guarantees another 401.
 */
function failSoft(
  input: RefreshMcpOAuthTokensInput,
  current: CredentialPairSnapshot,
  error: unknown,
): string {
  if (input.reactive || !current.tokens) {
    throw createTemporaryRefreshFailureError({ cause: error, serverName: input.serverName });
  }
  return current.tokens.access_token;
}

/**
 * Resolves the authorization server metadata and the validated resource.
 *
 * The discovery record carries a TTL and is shared with Phase 2; \`resource\` must be resolved and carried into the refresh request (RFC 8707),
 * The SDK's own refresh passes it; after bypassing \`auth()\` we must supply it ourselves, or audience binding is lost.
 */
export async function resolveAsMetadata(
  input: Pick<
    RefreshMcpOAuthTokensInput,
    "credentialStore" | "fetchFn" | "keyPrefix" | "serverUrl"
  >,
  current: Pick<CredentialPairSnapshot, "issuer">,
): Promise<ResolvedAsMetadata> {
  const cached = await loadDiscoveryRecord(input.credentialStore, input.keyPrefix, {
    ...(current.issuer ? { expectedIssuer: current.issuer } : {}),
  });
  const discovered: OAuthDiscoveryState =
    cached ??
    (await discoverOAuthServerInfo(input.serverUrl, {
      ...(input.fetchFn ? { fetchFn: input.fetchFn } : {}),
    }));
  if (!cached) {
    await saveDiscoveryRecord(input.credentialStore, input.keyPrefix, discovered);
  }

  const resource = await selectResourceURL(
    input.serverUrl,
    // selectResourceURL only reads the provider's validateResourceURL; there is no provider here, so an empty shell is enough.
    {} as never,
    discovered.resourceMetadata,
  );
  return {
    authorizationServerUrl: discovered.authorizationServerUrl,
    ...(discovered.authorizationServerMetadata
      ? { metadata: discovered.authorizationServerMetadata }
      : {}),
    ...(resource ? { resource } : {}),
  };
}

/**
 * The refresh lock file path.
 *
 * It must be independent of the credentials file: inside the lock, \`publishCanonicalCredentials\` is called, and it locks
 * credentials.json itself; the same path would self-reenter and deadlock. The basename contains only hash and hyphens (Windows file names
 * do not allow colons).
 */
export function resolveRefreshLockPath(credentialsFilePath: string, keyPrefix: string): string {
  return join(dirname(credentialsFilePath), `${sanitizeKeyPrefix(keyPrefix)}.refresh`);
}
