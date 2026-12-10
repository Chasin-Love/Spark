import { Buffer } from "node:buffer";
import {
  gateVendorOrigin,
  ApiError,
  type ApiClient,
  ZAI_CN_PROVIDER_ID,
  type OAuthProviderId,
  type OAuthLinkedBigModel,
  type OAuthCallbackParams,
  type OAuthProviderMeta,
  type OAuthTokenSet,
  type OAuthUserProfile,
} from "@spark/shared";
import { createServiceLogger } from "#src/logger/serviceLogger.js";
import { readApiJson } from "../../providers/api/apiJson.js";
import { ZaiBusinessTokenResolver } from "../../providers/zaiBusinessTokenResolver.js";
import { parseOAuthLoginAttribution } from "../callbackAttribution.js";
import type { OAuthProviderRuntimeConfig } from "../runtimeConfig.js";
import type { OAuthProviderAdapter, OAuthProviderContext } from "./providerAdapter.js";

interface ZaiBackendTokenPayload {
  code?: number;
  msg?: string;
  data?: {
    token?: string;
    zai?: {
      access_token?: string;
    } | null;
    bigmodel?: { customer_id?: string; access_token?: string } | null;
    expires_in?: number;
    user?: ZaiBackendUserPayload;
  } | null;
}

interface ZaiBackendUserPayload {
  user_id?: string;
  email?: string;
  avatar?: string;
  name?: string;
  created_at?: string;
}

interface ZaiUserInfoPayload {
  data?: {
    sub?: string;
    id?: string;
    name?: string;
    preferred_username?: string;
    email?: string;
    picture?: string;
  };
  sub?: string;
  id?: string;
  name?: string;
  preferred_username?: string;
  email?: string;
  picture?: string;
}

/** The longest wait allowed for OAuth startup recovery (1 minute) */
const OAUTH_USERINFO_TIMEOUT_MS = 60_000;
const ZAI_BUSINESS_TOKEN_TIMEOUT_MS = 10_000;
const log = createServiceLogger("zaiOAuth");

function normalizeExpiresIn(raw: number | undefined, now: () => number): number | undefined {
  if (!raw || !Number.isFinite(raw)) {
    return undefined;
  }

  return now() + raw * 1000;
}

function inferBase64ImageMimeType(decoded: Buffer): string {
  if (
    decoded.length >= 8 &&
    decoded[0] === 0x89 &&
    decoded[1] === 0x50 &&
    decoded[2] === 0x4e &&
    decoded[3] === 0x47
  ) {
    return "image/png";
  }

  if (decoded.length >= 3 && decoded[0] === 0xff && decoded[1] === 0xd8 && decoded[2] === 0xff) {
    return "image/jpeg";
  }

  if (decoded.length >= 6 && decoded.toString("ascii", 0, 3) === "GIF") {
    return "image/gif";
  }

  if (
    decoded.length >= 12 &&
    decoded.toString("ascii", 0, 4) === "RIFF" &&
    decoded.toString("ascii", 8, 12) === "WEBP"
  ) {
    return "image/webp";
  }

  return "image/png";
}

function toBase64ImageDataUrl(raw: string): string | null {
  const normalized = raw.replace(/\s/g, "");
  if (normalized.length < 16 || !/^[A-Za-z0-9+/]+={0,2}$/.test(normalized)) {
    return null;
  }

  const decoded = Buffer.from(normalized, "base64");
  if (decoded.length === 0) {
    return null;
  }

  const encoded = decoded.toString("base64").replace(/=+$/, "");
  if (encoded !== normalized.replace(/=+$/, "")) {
    return null;
  }

  return `data:${inferBase64ImageMimeType(decoded)};base64,${normalized}`;
}

function normalizeBackendAvatarUrl(avatar: string | undefined): string | undefined {
  const trimmed = avatar?.trim();
  if (!trimmed) {
    return undefined;
  }

  if (/^data:image\/[^;]+;base64,/i.test(trimmed) || /^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }

  const dataUrl = toBase64ImageDataUrl(trimmed);
  if (dataUrl) {
    return dataUrl;
  }

  // The ZAI backend now stably returns a displayable URL or base64, and the client continuing to prepend the chat.z.ai prefix would break the server's semantics.
  // Only the original value is kept here, to avoid reprocessing the avatar returned by the backend into a wrong address.
  return trimmed;
}

function toBackendUserProfile(user: ZaiBackendUserPayload | undefined): OAuthUserProfile {
  if (!user) {
    return {
      id: "unknown",
      username: "user",
      displayName: "User",
    };
  }

  const id = user.user_id ?? "unknown";
  // The user.name in the ZAI backend token body is the user-visible nickname, and it used to read only email,
  // so after a successful login the sidebar and logs both showed the phone.local email; the avatar gets only the necessary base64 display format normalization.
  const username = user.name?.trim() || user.email || id;
  const avatarUrl = normalizeBackendAvatarUrl(user.avatar);

  return {
    id,
    username,
    displayName: username,
    ...(avatarUrl ? { avatarUrl } : {}),
    rawProfile: user,
  };
}

function hasMeaningfulBackendUser(
  user: ZaiBackendUserPayload | undefined,
): user is ZaiBackendUserPayload {
  if (!user) {
    return false;
  }

  return Boolean(
    user.user_id?.trim() || user.email?.trim() || user.name?.trim() || user.avatar?.trim(),
  );
}

function maskOAuthCode(code: string): string {
  if (code.length <= 8) {
    return "*".repeat(code.length);
  }

  return `${code.slice(0, 4)}...${code.slice(-4)}`;
}

function sanitizeTokenPayloadForLog(tokenPayload: ZaiBackendTokenPayload): unknown {
  // When the backend adds bigmodel or other association fields, spreading data and then masking item by item would miss new credentials.
  // Output only a fixed structural summary, and do not let fields newly added upstream or error text enter the log directly.
  const data = tokenPayload.data;
  return {
    code: typeof tokenPayload.code === "number" ? tokenPayload.code : undefined,
    hasData: Boolean(data),
    hasForgeToken: typeof data?.token === "string" && data.token.length > 0,
    hasZaiToken: typeof data?.zai?.access_token === "string" && data.zai.access_token.length > 0,
    hasUser: Boolean(data?.user),
  };
}

function logTokenResponseError(error: unknown): void {
  if (!(error instanceof ApiError)) {
    return;
  }

  // Troubleshooting backend 4xx/5xx needs the request id in the response; logging the complete headers would write sensitive values such as cookies to disk.
  // readApiJson exposes only safe trace headers, and they are printed here together with the status code, so the backend can locate by x-request-id.
  log.warn(undefined, "token response error", {
    method: error.method,
    url: error.url,
    status: error.status,
    responseHeaders: error.responseHeaders ?? {},
  });
}

/** ZAI OAuth protocol adapter */
export class ZaiProviderAdapter implements OAuthProviderAdapter {
  readonly providerId: OAuthProviderId;
  readonly meta: OAuthProviderMeta;
  readonly redirectUri: string;
  readonly apiClient: ApiClient;
  private readonly businessTokenResolver: ZaiBusinessTokenResolver;
  private lastBackendUserProfile: {
    state: string;
    profile: OAuthUserProfile;
  } | null = null;

  constructor(
    private config: OAuthProviderRuntimeConfig,
    apiClient: ApiClient,
  ) {
    this.providerId = config.id;
    this.meta = {
      id: config.id,
      displayName: config.displayName,
      enabled: config.enabled,
      order: config.order,
    };
    this.redirectUri = config.redirectUri;
    this.apiClient = apiClient;
    this.businessTokenResolver = new ZaiBusinessTokenResolver({
      apiClient,
      // The ZAI access_token returned by the test OAuth app must be sent to the test business domain to exchange for a business token;
      // if the production api.z.ai kept being hardcoded, local test login would fail after the OAuth token succeeded.
      // Vendor master switch: the fallback stays gated even when a caller skips the runtime config builder.
      loginUrl: gateVendorOrigin(
        config.businessLoginUrl ?? "https://api.z.ai/api/auth/z/login",
        process.env,
      ),
      timeoutMs: ZAI_BUSINESS_TOKEN_TIMEOUT_MS,
    });
  }

  parseCallbackParams(url: string): OAuthCallbackParams {
    const parsed = new URL(url);
    const code = parsed.searchParams.get("code") ?? parsed.searchParams.get("authCode");
    const state = parsed.searchParams.get("state");

    if (!code || !state) {
      throw new Error("The OAuth callback is missing code/authCode or the state parameter");
    }

    const attribution = parseOAuthLoginAttribution(parsed.searchParams);

    return { code, state, ...(attribution ? { attribution } : {}) };
  }

  buildAuthorizeUrl(context: OAuthProviderContext): string {
    if (this.providerId === ZAI_CN_PROVIDER_ID)
      throw new Error("The China-region authorization must use the URL returned by the server init");
    const query = new URLSearchParams({
      redirect_uri: context.redirectUri,
      response_type: "code",
      client_id: this.config.appId,
      state: context.state,
    });

    return `${this.config.authorizeUrl}?${query.toString()}`;
  }

  async normalizePolledTokenSet(tokenSet: OAuthTokenSet): Promise<OAuthTokenSet> {
    // The ready.access_token of the CLI flow is still the Z.AI OAuth token, while the existing contract of Desktop's
    // oauth:zai:access_token is the business token returned by /api/auth/z/login.
    // polling and the deep link must complete the conversion at the same adapter boundary, to avoid the two login methods persisting split semantics.
    return {
      ...tokenSet,
      accessToken:
        this.providerId === ZAI_CN_PROVIDER_ID
          ? tokenSet.accessToken
          : await this.businessTokenResolver.resolve(tokenSet.accessToken),
    };
  }

  async exchangeToken(
    params: OAuthCallbackParams,
    context: OAuthProviderContext,
  ): Promise<OAuthTokenSet> {
    // When troubleshooting the backend OAuth token route, the original log recorded only the 404 result, and the request shape the client actually sent could not be seen.
    // Here the method/url/headers/body structure is recorded, with the one-time code redacted, so the sensitive authorization code does not hit the disk.
    log.info(undefined, "token request", {
      method: "POST",
      url: this.config.tokenUrl,
      headers: { "Content-Type": "application/json" },
      body: {
        provider: this.providerId,
        code: maskOAuthCode(params.code),
        codeLength: params.code.length,
        redirect_uri: context.redirectUri,
        state: context.state,
      },
    });

    let tokenPayload: ZaiBackendTokenPayload;
    try {
      tokenPayload = await readApiJson<ZaiBackendTokenPayload>(
        this.apiClient,
        this.config.tokenUrl,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          // The spark OAuth token backend now serves both Z.ai and BigModel.
          // Pass the provider enum value explicitly, to avoid inferring the login domain from redirect_uri alone and exchanging on the wrong route.
          body: JSON.stringify({
            provider: this.providerId,
            code: params.code,
            redirect_uri: context.redirectUri,
            state: context.state,
          }),
        },
      );
    } catch (error) {
      logTokenResponseError(error);
      throw error;
    }

    log.info(undefined, "token final response summary", sanitizeTokenPayloadForLog(tokenPayload));

    if (tokenPayload.code !== 0) {
      throw new Error(tokenPayload.msg?.trim() || "ZAI backend token exchange failed");
    }

    const forgeJwtToken = tokenPayload.data?.token;
    if (!forgeJwtToken) {
      throw new Error("Token exchange failed: the response has no data.token");
    }

    const accessToken = tokenPayload.data?.zai?.access_token;
    if (!accessToken) {
      throw new Error("Token exchange failed: the response has no data.zai.access_token");
    }
    // The Z.AI business interface recognizes only the platform JWT returned by /api/auth/z/login.
    // The conversion is completed in the login stage here, so what oauth:zai:access_token persists is the business token, and no fallback second exchange is done later.
    const businessAccessToken =
      this.providerId === ZAI_CN_PROVIDER_ID
        ? accessToken
        : await this.businessTokenResolver.resolve(accessToken);

    const backendUser = tokenPayload.data?.user ?? undefined;
    if (!backendUser?.user_id?.trim())
      throw new Error("Token exchange failed: the response has no data.user.user_id");
    if (hasMeaningfulBackendUser(backendUser)) {
      this.lastBackendUserProfile = {
        state: context.state,
        profile: toBackendUserProfile(backendUser),
      };
    } else {
      // When the backend occasionally returns no data.user (or only an empty object), it used to cache unknown/User and short-circuit the later userinfo.
      // That made the UI show the fallback text for a long time after login. When there is no valid user, nothing is cached, and fetchUserInfo may compensate remotely.
      this.lastBackendUserProfile = null;
    }
    const expiresAt = normalizeExpiresIn(tokenPayload.data?.expires_in, context.now);

    return {
      accessToken: businessAccessToken,
      forgeJwtToken,
      linkedBigModel: readLinkedBigModel(tokenPayload.data?.bigmodel),
      ...(expiresAt ? { expiresAt } : {}),
    };
  }

  async fetchUserInfo(
    tokenSet: OAuthTokenSet,
    _context: OAuthProviderContext,
  ): Promise<OAuthUserProfile> {
    if (this.lastBackendUserProfile?.state === _context.state) {
      const profile = this.lastBackendUserProfile.profile;
      this.lastBackendUserProfile = null;
      return profile;
    }

    if (this.providerId === ZAI_CN_PROVIDER_ID) {
      if (!tokenSet.forgeJwtToken) throw new Error("The China-region profile has no Spark JWT");
      const payload = await readApiJson<ZaiBackendTokenPayload>(
        this.apiClient,
        this.config.userinfoUrl,
        {
          headers: { Authorization: `Bearer ${tokenSet.forgeJwtToken}` },
          authFailurePolicy: "caller-handled",
          timeoutMs: OAUTH_USERINFO_TIMEOUT_MS,
        },
      );
      if (payload.code !== 0 || !payload.data?.user?.user_id?.trim())
        throw new Error("The China-region profile response is invalid");
      return toBackendUserProfile(payload.data.user);
    }

    const userinfoPayload = await readApiJson<ZaiUserInfoPayload>(
      this.apiClient,
      this.config.userinfoUrl,
      {
        method: "GET",
        // Startup login-state recovery blocks the UI's "restoring" from settling.
        // Without a timeout fallback here, on a weak network the request may hang for a long time, and the UI would stay on loading.
        // A uniform 1-minute limit is set here, and after the timeout the state converges by the failure path, avoiding infinite waiting.
        timeoutMs: OAUTH_USERINFO_TIMEOUT_MS,
        headers: {
          Authorization: `Bearer ${tokenSet.accessToken}`,
          "Content-Type": "application/json",
        },
      },
    );
    const user = userinfoPayload.data ?? userinfoPayload;

    const id = user.sub ?? user.id ?? "unknown";
    const username = user.name ?? user.preferred_username ?? user.email ?? id;

    return {
      id,
      username,
      displayName: username,
      avatarUrl: user.picture,
    };
  }

  normalizeError(error: unknown): Error {
    if (error instanceof Error) {
      return error;
    }

    return new Error(`ZAI OAuth error: ${String(error)}`);
  }
}

/** Accepts only a complete association the server explicitly returned; a missing block does not inherit the previous account's data. */
export function readLinkedBigModel(value: unknown): OAuthLinkedBigModel | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object") throw new Error("The BigModel link response is invalid");
  const raw = value as Record<string, unknown>;
  const customerId = typeof raw.customer_id === "string" ? raw.customer_id.trim() : "";
  const accessToken = typeof raw.access_token === "string" ? raw.access_token.trim() : "";
  if (!customerId || !accessToken) throw new Error("The BigModel link response has no identity or credential");
  return { customerId, accessToken };
}
