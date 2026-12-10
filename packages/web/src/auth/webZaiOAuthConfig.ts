import type { WebZaiOAuthProviderConfig } from "./zaiWebOAuthProvider.js";
import {
  buildSparkEndpointUrls,
  DEFAULT_SPARK_ENDPOINT_ORIGIN,
  resolveBigModelApiOrigin,
} from "@spark/shared";

interface WebImportMetaEnv {
  VITE_DEV_ORIGIN?: string;
  VITE_ZAI_OAUTH_CLIENT_ID?: string;
  VITE_ZAI_OAUTH_ORIGIN?: string;
  VITE_BIGMODEL_OAUTH_ORIGIN?: string;
  VITE_BIGMODEL_OAUTH_APP_ID?: string;
  VITE_SPARK_BASE_URL?: string;
  VITE_SPARK_ENDPOINT_ORIGIN?: string;
  VITE_WEB_REMOTE_ALLOW_DEV_RETURN_TO?: string;
}

export interface WebZaiOAuthConfig extends WebZaiOAuthProviderConfig {
  devOrigin?: string;
  shareRedirectUri: string;
  allowDevReturnToRedirect: boolean;
}

function normalizeZaiOAuthOrigin(value: string): string {
  return new URL(value.trim()).origin;
}

function buildZaiOAuthAuthorizeUrl(origin: string | undefined): string {
  return `${normalizeZaiOAuthOrigin(origin?.trim() || "https://chat.z.ai")}/api/oauth/authorize`;
}

/**
 * BigModel's authorization entry.
 *
 * must follow the environment: hardcoding bigmodel.cn in the test environment would carry test accounts to the production authorization page. At build time
 * vite.config injects VITE_BIGMODEL_OAUTH_ORIGIN via resolveBigModelApiOrigin; the
 * resolveBigModelApiOrigin({}) here is only the last-resort fallback (equivalent to the production origin).
 */
function buildBigModelAuthorizeUrl(origin: string | undefined): string {
  const trimmed = origin?.trim();
  return `${trimmed ? new URL(trimmed).origin : resolveBigModelApiOrigin({})}/login`;
}

export function createWebZaiOAuthConfig(env: WebImportMetaEnv = {}): WebZaiOAuthConfig {
  const devOrigin = env.VITE_DEV_ORIGIN?.trim().replace(/\/$/, "");
  const forgeEndpointUrls = buildSparkEndpointUrls(
    env.VITE_SPARK_BASE_URL?.trim() ||
      env.VITE_SPARK_ENDPOINT_ORIGIN?.trim() ||
      DEFAULT_SPARK_ENDPOINT_ORIGIN,
  );

  return {
    // ZAI's current OAuth authorization entry uses the /api/oauth prefix; going through /auth/oauth opens the old entry.
    authorizeUrl: buildZaiOAuthAuthorizeUrl(env.VITE_ZAI_OAUTH_ORIGIN),
    tokenUrl: "/api/v1/oauth/token",
    // client_id appears in authorization URLs and is public config; VITE_ injection is allowed here, but never secret/token.
    clientId: env.VITE_ZAI_OAUTH_CLIENT_ID?.trim() || "client_P8X5CMWmlaRO9gyO-KSqtg",
    bigmodelAuthorizeUrl: buildBigModelAuthorizeUrl(env.VITE_BIGMODEL_OAUTH_ORIGIN),
    // BigModel uses appId instead of client_id, and the default value is the "spark" the desktop already uses.
    bigmodelAppId: env.VITE_BIGMODEL_OAUTH_APP_ID?.trim() || "forge",
    redirectUri: forgeEndpointUrls.webRemoteCallbackUrl,
    shareRedirectUri: forgeEndpointUrls.webShareCallbackUrl,
    ...(devOrigin ? { devOrigin } : {}),
    allowDevReturnToRedirect: env.VITE_WEB_REMOTE_ALLOW_DEV_RETURN_TO === "true",
  };
}

const env = ((import.meta as ImportMeta & { env?: WebImportMetaEnv }).env ??
  {}) as WebImportMetaEnv;

export const WEB_ZAI_OAUTH_CONFIG: WebZaiOAuthConfig = createWebZaiOAuthConfig(env);

export function resolveWebAuthDevReturnTo(
  config: WebZaiOAuthConfig,
  surface: "remote" | "share" = "remote",
): string | undefined {
  return config.devOrigin
    ? `${config.devOrigin}/${surface === "share" ? "share/callback" : "remote/v4"}`
    : undefined;
}
