import {
  ApiError,
  BIGMODEL_PROVIDER_ID,
  type ApiClient,
  type OAuthCallbackParams,
  type OAuthProviderMeta,
  type OAuthTokenSet,
  type OAuthUserProfile,
} from "@spark/shared";
import { readApiJson } from "../../providers/api/apiJson.js";
import { createServiceLogger } from "../../logger/serviceLogger.js";
import { parseOAuthLoginAttribution } from "../callbackAttribution.js";
import type { OAuthProviderRuntimeConfig } from "../runtimeConfig.js";
import type { OAuthProviderAdapter, OAuthProviderContext } from "./providerAdapter.js";

interface BigModelForgeTokenEnvelope {
  code?: number;
  msg?: string;
  data?: {
    token?: string | null;
    access_token?: string | null;
    accessToken?: string | null;
    bigmodel?: {
      access_token?: string | null;
      accessToken?: string | null;
      refresh_token?: string | null;
      refreshToken?: string | null;
    } | null;
  } | null;
}

interface BigModelCustomerInfo {
  customerNumber?: unknown;
  customerName?: unknown;
  nickName?: unknown;
  avatar?: unknown;
}

/** The longest wait allowed for OAuth startup recovery (1 minute) */
const OAUTH_USERINFO_TIMEOUT_MS = 60_000;
const log = createServiceLogger("bigmodelOAuth");

function maskOAuthCode(code: string): string {
  if (code.length <= 8) {
    return "*".repeat(code.length);
  }

  return `${code.slice(0, 4)}...${code.slice(-4)}`;
}

function readOptionalString(value: unknown): string | undefined {
  // BigModel userinfo is remote runtime data, and abnormal types must not take part in trim or be persisted as display fields.
  return typeof value === "string" ? value : undefined;
}

function readTrimmedString(value: unknown): string {
  return readOptionalString(value)?.trim() || "";
}

function resolveBigModelDisplayName(customer: BigModelCustomerInfo): string {
  const customerName = readTrimmedString(customer.customerName);
  const nickName = readTrimmedString(customer.nickName);
  return customerName || nickName || "user";
}

/** BigModel OAuth protocol adapter */
export class BigModelProviderAdapter implements OAuthProviderAdapter {
  readonly providerId = BIGMODEL_PROVIDER_ID;
  readonly meta: OAuthProviderMeta;
  readonly redirectUri: string;
  readonly apiClient: ApiClient;

  constructor(
    private config: OAuthProviderRuntimeConfig,
    apiClient: ApiClient,
  ) {
    this.meta = {
      id: config.id,
      displayName: config.displayName,
      enabled: config.enabled,
      order: config.order,
    };
    this.redirectUri = config.redirectUri;
    this.apiClient = apiClient;
  }

  async normalizePolledTokenSet(tokenSet: OAuthTokenSet): Promise<OAuthTokenSet> {
    // polling ready has already returned the BigModel business token; Z.AI's second business token exchange is not taken.
    return tokenSet;
  }

  parseCallbackParams(url: string): OAuthCallbackParams {
    const parsed = new URL(url);
    // The BigModel production callback historically used authCode, and the new version may fall back to code.
    // Both fields are accepted here, so the client does not simply fail to log in when the console switches the parameter name.
    const code = parsed.searchParams.get("authCode") ?? parsed.searchParams.get("code");
    const state = parsed.searchParams.get("state");

    if (!code || !state) {
      throw new Error("The OAuth callback is missing authCode/code or the state parameter");
    }

    const attribution = parseOAuthLoginAttribution(parsed.searchParams);

    return { code, state, ...(attribution ? { attribution } : {}) };
  }

  buildAuthorizeUrl(context: OAuthProviderContext): string {
    const query = new URLSearchParams({
      redirect: context.redirectUri,
      appId: this.config.appId,
      state: context.state,
    });

    return `${this.config.authorizeUrl}?${query.toString()}`;
  }

  async exchangeToken(
    params: OAuthCallbackParams,
    _context: OAuthProviderContext,
  ): Promise<OAuthTokenSet> {
    const tokenSet = await this.exchangeForgeJwtToken(params, _context);

    return {
      ...tokenSet,
    };
  }

  private async exchangeForgeJwtToken(
    params: OAuthCallbackParams,
    context: OAuthProviderContext,
  ): Promise<OAuthTokenSet> {
    log.info(undefined, "forge token request", {
      method: "POST",
      url: this.config.tokenUrl,
      headers: { "Content-Type": "application/json" },
      body: {
        provider: BIGMODEL_PROVIDER_ID,
        code: maskOAuthCode(params.code),
        codeLength: params.code.length,
        redirect_uri: context.redirectUri,
        state: context.state,
      },
    });

    try {
      const payload = await readApiJson<BigModelForgeTokenEnvelope>(
        this.apiClient,
        this.config.tokenUrl,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          // The backend token route for the spark JWT parses by OAuth callback authorization code semantics.
          // BigModel Start Plan must not exchange the access_token a second time in the later balance query stage,
          // otherwise the body is inconsistent with the Z.ai login chain and triggers HTTP 400. The provider uses the shared
          // OAuth provider enum value, so that after the front end and back end add more providers, identity is not guessed from redirect_uri alone.
          body: JSON.stringify({
            provider: BIGMODEL_PROVIDER_ID,
            code: params.code,
            redirect_uri: context.redirectUri,
            state: context.state,
          }),
        },
      );
      if (payload.code !== undefined && payload.code !== 0) {
        // BigModel's one-time authCode is now handed only to the spark token route.
        // If this fails, a half-logged-in state must not be saved, otherwise Start Plan would still show as not connected.
        log.warn(undefined, "forge token business response rejected", {
          code: payload.code,
          msg: payload.msg,
        });
        throw new Error(
          payload.msg?.trim() || `BigModel forge token exchange failed (code: ${payload.code})`,
        );
      }
      const forgeJwtToken = payload.data?.token?.trim() || "";
      if (!forgeJwtToken) {
        log.warn(undefined, "forge token response missing data.token", {
          code: payload.code,
          msg: payload.msg,
        });
        throw new Error("BigModel forge token exchange failed: the response has no data.token");
      }
      const accessToken = resolveBigModelBusinessAccessToken(payload);
      if (!accessToken) {
        // Coding Plan paid plans still call the bigmodel.cn business interface, and can use only the
        // BigModel business access token; the spark JWT may be written only to sparkjwttoken for Start Plan to use.
        // If the spark JWT kept being written into oauth:bigmodel:access_token, plan preview would steadily report a token-expired error.
        log.warn(undefined, "forge token response missing bigmodel access token", {
          code: payload.code,
          msg: payload.msg,
        });
        throw new Error("BigModel forge token exchange failed: the response has no data.bigmodel.access_token");
      }

      const refreshToken =
        payload.data?.bigmodel?.refresh_token?.trim() ??
        payload.data?.bigmodel?.refreshToken?.trim() ??
        "";
      return {
        accessToken,
        ...(refreshToken ? { refreshToken } : {}),
        forgeJwtToken,
      };
    } catch (error) {
      // The BigModel callback code is one-time, and the client must not first call
      // tokenByAuthCode to consume it; when the spark token exchange fails, abort the login directly and record the chain headers.
      log.warn(undefined, "forge token request failed", {
        message: error instanceof Error ? error.message : String(error),
        ...(error instanceof ApiError
          ? {
              method: error.method,
              status: error.status,
              url: error.url,
              responseHeaders: error.responseHeaders ?? {},
            }
          : {}),
      });
      throw error;
    }
  }

  async fetchUserInfo(
    tokenSet: OAuthTokenSet,
    _context: OAuthProviderContext,
  ): Promise<OAuthUserProfile> {
    if (tokenSet.forgeJwtToken && tokenSet.accessToken === tokenSet.forgeJwtToken) {
      // After removing tokenByAuthCode there is no BigModel access token in the callback stage.
      // The spark JWT cannot call the customer interface of bigmodel.cn, avoiding a meaningless auth-failure request.
      return {
        id: "unknown",
        username: "user",
        displayName: "User",
      };
    }

    const userinfoPayload = await readApiJson<{
      data?: BigModelCustomerInfo;
    }>(this.apiClient, this.config.userinfoUrl, {
      method: "GET",
      // Startup login-state recovery depends on this userinfo verification chain.
      // Without a timeout the network layer may stay pending for a long time, making the UI show "restoring" forever.
      // Here a fixed 1-minute timeout ensures the failure path settles in time, avoiding endless loading.
      timeoutMs: OAUTH_USERINFO_TIMEOUT_MS,
      headers: {
        // The BigModel customer info interface requires Authorization to pass the token directly,
        // and a Bearer prefix must not be used, otherwise it steadily returns an auth failure.
        Authorization: tokenSet.accessToken,
        "Content-Type": "application/json",
      },
    });
    const customer = userinfoPayload.data;

    if (!customer) {
      return {
        id: "unknown",
        username: "user",
        displayName: "User",
      };
    }

    // BigModel customerName is the account's real display name, and nickName is only a nickname fallback;
    // an empty string is equivalent to missing in API semantics, and must be trimmed before choosing, to avoid the account being displayed blank.
    const username = resolveBigModelDisplayName(customer);

    return {
      id: readOptionalString(customer.customerNumber) ?? "unknown",
      username,
      displayName: username,
      avatarUrl: readOptionalString(customer.avatar),
    };
  }

  async loadLegacyTokenSet(
    loadCredential: (key: string) => Promise<string | null>,
  ): Promise<OAuthTokenSet | null> {
    const accessToken = await loadCredential("auth_token");
    if (!accessToken) {
      return null;
    }

    const refreshToken = await loadCredential("refresh_token");

    // The old BigModel login state wrote only auth_token/refresh_token,
    // and without compatibility at the provider layer, after the upgrade it would be misjudged as "no token".
    return {
      accessToken,
      ...(refreshToken ? { refreshToken } : {}),
    };
  }

  normalizeError(error: unknown): Error {
    if (error instanceof Error) {
      return error;
    }

    return new Error(`BigModel OAuth error: ${String(error)}`);
  }
}

function resolveBigModelBusinessAccessToken(payload: BigModelForgeTokenEnvelope): string {
  return (
    payload.data?.bigmodel?.access_token?.trim() ??
    payload.data?.bigmodel?.accessToken?.trim() ??
    payload.data?.access_token?.trim() ??
    payload.data?.accessToken?.trim() ??
    ""
  );
}
