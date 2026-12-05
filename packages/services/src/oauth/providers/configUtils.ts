import {
  SPARK_VERSION,
  buildRuntimeSparkApiUrl,
  buildRuntimeSparkEndpointUrls,
} from "@spark/shared";

const DESKTOP_OAUTH_CALLBACK_URI = "zcode://oauth/callback";

export function readEnv(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const value = env[key];
  if (!value) {
    return undefined;
  }

  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

export function readBoolean(env: NodeJS.ProcessEnv, key: string, fallback: boolean): boolean {
  const raw = readEnv(env, key);
  if (raw == null) {
    return fallback;
  }

  return raw !== "0" && raw.toLowerCase() !== "false";
}

export function buildSparkApiUrlFromEnv(env: NodeJS.ProcessEnv, path: string): string {
  // OAuth providers are runtime config and must follow the passed-in env.SPARK_ENV;
  // addresses come from generic variables in .env, defaulting to production; login and token exchange must use the same config source.
  return buildRuntimeSparkApiUrl(env, path);
}

export function buildDesktopOAuthRedirectUriFromEnv(env: NodeJS.ProcessEnv): string {
  const url = new URL("/app/oauth/login", buildRuntimeSparkEndpointUrls(env).origin);
  url.searchParams.set("redirect", DESKTOP_OAUTH_CALLBACK_URI);
  // The Website needs to decide by App version whether to turn off the automatic deep link; when the version is missing, old client behavior must be kept compatible.
  url.searchParams.set("app_version", SPARK_VERSION);
  return url.toString();
}
