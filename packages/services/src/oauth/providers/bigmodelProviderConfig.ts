import { BIGMODEL_PROVIDER_ID, buildBigModelApiUrl } from "@spark/shared";
import type { OAuthProviderRuntimeConfig } from "../runtimeConfig.js";
import {
  buildDesktopOAuthRedirectUriFromEnv,
  buildSparkApiUrlFromEnv,
  readBoolean,
  readEnv,
} from "./configUtils.js";

const BIGMODEL_USERINFO_PATH = "/api/biz/customer/getCustomerInfo";
const BIGMODEL_AUTHORIZE_PATH = "/login";

// Vendor master switch: the static fallback config names vendor hosts only when
// SPARK_ALLOW_VENDOR_ENDPOINTS=1; every real path resolves through the gated runtime factory below.
const VENDOR_ENDPOINTS_ON =
  typeof process !== "undefined" && process.env?.SPARK_ALLOW_VENDOR_ENDPOINTS === "1";
const INERT = "http://127.0.0.1:9";

export const BIGMODEL_OAUTH_PROVIDER_CONFIG: Omit<OAuthProviderRuntimeConfig, "appSecret"> = {
  id: BIGMODEL_PROVIDER_ID,
  displayName: "BigModel",
  enabled: true,
  order: 0,
  authorizeUrl: VENDOR_ENDPOINTS_ON ? "https://bigmodel.cn/login" : `${INERT}/login`,
  tokenUrl: VENDOR_ENDPOINTS_ON ? "https://zcode.z.ai/api/v1/oauth/token" : `${INERT}/api/v1/oauth/token`,
  // buildBigModelApiUrl gates on the env object it is given; without the switch this fallback is already inert.
  userinfoUrl: buildBigModelApiUrl({ SPARK_ENV: "production" }, BIGMODEL_USERINFO_PATH),
  appId: "zcode",
  redirectUri: "spark://oauth/callback",
};

export function createBigModelProviderRuntimeConfig(
  env: NodeJS.ProcessEnv,
): OAuthProviderRuntimeConfig {
  return {
    ...BIGMODEL_OAUTH_PROVIDER_CONFIG,
    enabled: readBoolean(env, "BIGMODEL_OAUTH_ENABLED", BIGMODEL_OAUTH_PROVIDER_CONFIG.enabled),
    authorizeUrl:
      readEnv(env, "BIGMODEL_OAUTH_AUTHORIZE_URL") ??
      buildBigModelApiUrl(env, BIGMODEL_AUTHORIZE_PATH),
    tokenUrl:
      readEnv(env, "BIGMODEL_OAUTH_TOKEN_URL") ??
      buildSparkApiUrlFromEnv(env, "/api/v1/oauth/token"),
    userinfoUrl: resolveBigModelUserinfoUrl(env),
    appId: readEnv(env, "BIGMODEL_OAUTH_APP_ID") ?? BIGMODEL_OAUTH_PROVIDER_CONFIG.appId,
    redirectUri: buildDesktopOAuthRedirectUriFromEnv(env),
    // The historical fallback secret is deprecated, and a built-in key must no longer be baked into the runtime config.
    // The current BigModel callback consumes only the spark OAuth token route, and an explicit appSecret is kept only for
    // old-interface compatibility scenarios, and must stay undefined when missing.
    appSecret: readEnv(env, "BIGMODEL_OAUTH_APP_SECRET"),
  };
}

export function resolveBigModelUserinfoUrl(env: NodeJS.ProcessEnv): string {
  return (
    readEnv(env, "BIGMODEL_OAUTH_USERINFO_URL") ?? buildBigModelApiUrl(env, BIGMODEL_USERINFO_PATH)
  );
}
