import type { ProviderFamilyDomain } from "./model-provider-family.js";

/**
 * OAuth domain type definitions
 *
 * Note: sensitive information (such as appSecret) and the provider default endpoint config
 * may only be placed in the provider module of services, and not in the shared layer.
 */

/** The built-in BigModel provider id*/
export const BIGMODEL_PROVIDER_ID = "bigmodel" as const;

/** The built-in ZAI provider id*/
export const ZAI_PROVIDER_ID = "zai" as const;
export const ZAI_CN_PROVIDER_ID = "zai_cn" as const;
export const OAUTH_LINKED_BIGMODEL_KEY = "oauth:linked_bigmodel" as const;

export function isZaiOAuthProvider(provider: string | null | undefined): boolean {
  return provider === ZAI_PROVIDER_ID || provider === ZAI_CN_PROVIDER_ID;
}

export function isBuiltinOAuthProvider(provider: string): boolean {
  return isZaiOAuthProvider(provider) || provider === BIGMODEL_PROVIDER_ID;
}

/** The associated business credential of the same Spark principal, for internal Host use only. */
export interface OAuthLinkedBigModel {
  customerId: string;
  accessToken: string;
}

/** Maintained jointly by the currently supported Host/CLI writers, used to recognize different submissions of a repeated login on the same account. */
export const OAUTH_SESSION_REVISION_KEY = "oauth:session_revision" as const;

/** The error prefix for a credential decryption failure*/
export const CREDENTIAL_DECRYPT_ERROR_PREFIX = "Failed to decrypt the credential: " as const;

/** The stable error code for a credential decryption failure*/
export const CREDENTIAL_DECRYPT_ERROR_CODE = "SPARK_CREDENTIAL_DECRYPT_FAILED" as const;

/** Judge whether an error comes from a local credential decryption failure*/
export function isCredentialDecryptError(error: unknown): boolean {
  const code = readCredentialErrorCode(error);
  if (code) {
    return code === CREDENTIAL_DECRYPT_ERROR_CODE;
  }

  // Compatible with historical errors and old payloads that lost the code across a boundary; new errors should prefer carrying the stable code.
  if (readCredentialErrorMessage(error).startsWith(CREDENTIAL_DECRYPT_ERROR_PREFIX)) {
    return true;
  }

  return false;
}

function readCredentialErrorCode(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    return String((error as { code?: unknown }).code ?? "");
  }

  return "";
}

function readCredentialErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  if (typeof error === "object" && error !== null && "message" in error) {
    return String((error as { message?: unknown }).message ?? "");
  }

  return "";
}

/** The OAuth provider identifier*/
export type OAuthProviderId =
  | typeof BIGMODEL_PROVIDER_ID
  | typeof ZAI_PROVIDER_ID
  | (string & { readonly __oauthProviderBrand?: never });

/** Provider display meta information*/
export interface OAuthProviderMeta {
  id: OAuthProviderId;
  displayName: string;
  enabled: boolean;
  order: number;
}

/** Initiate an OAuth request*/
export interface OAuthStartRequest {
  provider: OAuthProviderId;
}

/** The return of initiating OAuth*/
export interface OAuthStartResponse {
  provider: OAuthProviderId;
  authorizeUrl: string;
  state: string;
}

/** The app login callback result*/
export interface OAuthSessionCallbackResult {
  kind: "session";
  provider: OAuthProviderId;
  userInfo: {
    id: string;
    username: string;
    displayName: string;
    avatarUrl?: string;
  };
}

/** The OAuth deep link callback result carrying only attribution parameters*/
export interface OAuthAttributionCallbackResult {
  kind: "attribution";
  provider: OAuthProviderId;
  attribution: OAuthLoginAttribution;
}

/** A deep link arriving late after the same login was already completed by polling; the caller only needs to ignore it. */
export interface OAuthDuplicateCallbackResult {
  kind: "duplicate";
  provider: OAuthProviderId;
}

/** The OAuth callback normalized result*/
export type OAuthCallbackResult =
  | OAuthSessionCallbackResult
  | OAuthAttributionCallbackResult
  | OAuthDuplicateCallbackResult;

/** The state report structure used when the Main process routes deep links*/
export interface OAuthStateRegistration {
  state: string;
  provider?: OAuthProviderId;
}

/** The normalized callback parameters*/
export interface OAuthCallbackParams {
  state: string;
  code: string;
  attribution?: OAuthLoginAttribution;
}

/** OAuth login attribution parameters: from the official site relay page or a campaign link*/
export interface OAuthLoginAttribution {
  channel_id?: string;
  utm_source?: string;
  utm_campaign?: string;
}

/** The normalized token structure*/
export interface OAuthTokenSet {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  forgeJwtToken?: string;
  linkedBigModel?: OAuthLinkedBigModel;
}

export interface UserInfo {
  id: string;
  username: string;
  displayName: string;
  avatarUrl?: string;
}

export type OAuthCachedSessionRestoreResult =
  | { status: "authenticated"; userInfo: UserInfo }
  | { status: "signed-out" }
  | { status: "reauthentication-required"; reason: "jwt-expired" };

/** The account capability safe projection; access tokens or raw backend responses must not be added here. */
export interface OAuthAccountAvailability {
  loginProvider: OAuthProviderId | null;
  userId: string | null;
  sessionRevision: string | null;
  families: ProviderFamilyDomain[];
}

/** The main session handover for a trusted embedded web page. The associated business credential still stays in the Host, and does not include the China-region upstream token. */
export interface OAuthWebsiteSession {
  loginProvider: OAuthProviderId;
  userId: string;
  sessionRevision: string | null;
  forgeJwtToken: string | null;
  legacyOAuthToken: string | null;
}

/** The OAuth owner has finished a session credential change; carries no user profile or token. */
export type OAuthSessionState = "signed-in" | "signed-out";

/** After detecting that the Spark JWT has expired, the Host notifies the Renderer to show a confirmation and restart. */
export const SPARK_JWT_INVALID_BROADCAST_CHANNEL = "auth:forge-jwt-invalid";

export type JwtExpirationResult =
  | { kind: "valid"; expiresAt: number }
  | { kind: "expired"; expiresAt: number }
  | { kind: "unknown" };

/**
 * Parse only the exp of the JWT to judge the local lifecycle, and do not take on signature verification.
 * Historical or non-standard tokens that cannot be proven expired stay compatible, and the final validity is still decided by the server.
 */
export function resolveJwtExpiration(
  token: string,
  now = Date.now(),
  clockSkewMs = 30_000,
): JwtExpirationResult {
  try {
    const payloadSegment = token.split(".")[1];
    if (!payloadSegment) {
      return { kind: "unknown" };
    }

    const normalized = payloadSegment.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
    const decoded = globalThis.atob(padded);
    const bytes = Uint8Array.from(decoded, (character) => character.charCodeAt(0));
    const payload = JSON.parse(new TextDecoder().decode(bytes)) as { exp?: unknown };
    if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp) || payload.exp <= 0) {
      return { kind: "unknown" };
    }

    const expiresAt = payload.exp * 1_000;
    return now + Math.max(0, clockSkewMs) >= expiresAt
      ? { kind: "expired", expiresAt }
      : { kind: "valid", expiresAt };
  } catch {
    return { kind: "unknown" };
  }
}

/** Normalized user information*/
export interface OAuthUserProfile {
  id: string;
  username: string;
  displayName: string;
  avatarUrl?: string;
  rawProfile?: unknown;
}

/** The logout scope*/
export type OAuthLogoutScope = "active" | "all";
