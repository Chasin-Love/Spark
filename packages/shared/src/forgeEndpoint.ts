import type { SparkEnv } from "./env.js";

export const DEFAULT_SPARK_ENDPOINT_ORIGIN = "https://forge.z.ai";
export const TEST_SPARK_ENDPOINT_ORIGIN = "https://forge.z.ai";
export const CODING_PLAN_LOCAL_WEBVIEW_ORIGIN = "http://localhost:3000";
export const DEFAULT_BIGMODEL_API_ORIGIN = "https://bigmodel.cn";
export const TEST_BIGMODEL_API_ORIGIN = "https://bigmodel.cn";
export const DEFAULT_ZAI_OAUTH_ORIGIN = "https://chat.z.ai";
export const TEST_ZAI_OAUTH_ORIGIN = "https://chat.z.ai";
export const DEFAULT_ZAI_BUSINESS_BASE_URL = "https://api.z.ai";
export const TEST_ZAI_BUSINESS_BASE_URL = "https://api.z.ai";
export const DEFAULT_ZAI_OAUTH_CLIENT_ID = "client_P8X5CMWmlaRO9gyO-KSqtg";
export const TEST_ZAI_OAUTH_CLIENT_ID = "client_P8X5CMWmlaRO9gyO-KSqtg";
export const DEFAULT_WEB_REMOTE_CONTROL_RELAY_WS_URL = "wss://forge.z.ai/api/v1/remote/ws2";
export const WEB_REMOTE_CONTROL_V4_MIN_APP_VERSION = "3.4.0";

// Vendor master switch (private copy). Z.ai and BigModel hosts are reached only when
// SPARK_ALLOW_VENDOR_ENDPOINTS=1 is set on purpose. Otherwise every vendor origin resolves to a
// loopback address that nothing listens on, so calls fail at once and nothing leaves the machine.
// Your own central server (any other host) is never touched by this gate.
export const INERT_ENDPOINT_ORIGIN = "http://127.0.0.1:9";

/** True when the origin is the inert loopback address that the vendor gate swaps in. */
export function isInertEndpointOrigin(origin: string): boolean {
  return origin === INERT_ENDPOINT_ORIGIN;
}

/** v135: one host list for every gate (z.ai, bigmodel.cn, zhipuai.cn, codegeex.cn). */
export function isVendorHost(origin: string): boolean {
  try {
    const host = new URL(origin).hostname.toLowerCase();
    return /(^|\.)(z\.ai|bigmodel\.cn|zhipuai\.cn|codegeex\.cn)$/u.test(host);
  } catch {
    return false;
  }
}

function vendorSwitchOn(env: Record<string, string | undefined> | undefined): boolean {
  return env?.["SPARK_ALLOW_VENDOR_ENDPOINTS"]?.trim() === "1";
}

/** True only when the vendor master switch SPARK_ALLOW_VENDOR_ENDPOINTS=1 is set on purpose. */
export function isVendorEndpointsAllowed(
  env: Record<string, string | undefined> | undefined,
): boolean {
  return vendorSwitchOn(env);
}

export function gateVendorOrigin(
  origin: string,
  env: Record<string, string | undefined> | undefined,
): string {
  return isVendorHost(origin) && !vendorSwitchOn(env) ? INERT_ENDPOINT_ORIGIN : origin;
}

export interface BuildSparkEndpointUrlsOptions {
  appVersion?: string;
}

function isWebRemoteControlV4AppVersion(appVersion: string | undefined): boolean {
  if (!appVersion) {
    return false;
  }

  // forgeEndpoint is imported directly by the Vite config at Node load time, so it cannot rely on source-state `.js` runtime imports.
  // Here we only compare the fixed stable-version threshold; pre-release versions above 3.4.0 still meet the threshold, while pre-release versions of 3.4.0 itself do not.
  const normalizedVersion = appVersion.trim().replace(/^v/i, "");
  const match = normalizedVersion.match(
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([^+]+))?(?:\+(.+))?$/,
  );
  if (!match) {
    return false;
  }

  const prereleaseIdentifiers = match[4]?.split(".");
  const hasValidPrerelease =
    prereleaseIdentifiers === undefined ||
    prereleaseIdentifiers.every(
      (identifier) =>
        /^[0-9A-Za-z-]+$/.test(identifier) &&
        (!/^\d+$/.test(identifier) || /^(0|[1-9]\d*)$/.test(identifier)),
    );
  const buildIdentifiers = match[5]?.split(".");
  const hasValidBuild =
    buildIdentifiers === undefined ||
    buildIdentifiers.every((identifier) => /^[0-9A-Za-z-]+$/.test(identifier));
  if (!hasValidPrerelease || !hasValidBuild) {
    return false;
  }

  const versionParts = [Number(match[1]), Number(match[2]), Number(match[3])];
  const floorParts = WEB_REMOTE_CONTROL_V4_MIN_APP_VERSION.split(".").map(Number);
  for (let index = 0; index < floorParts.length; index += 1) {
    if (versionParts[index]! !== floorParts[index]!) {
      return versionParts[index]! > floorParts[index]!;
    }
  }

  return prereleaseIdentifiers === undefined;
}

export interface SparkEndpointUrls {
  origin: string;
  apiBaseUrl: string;
  remoteUrl: string;
  webRemoteCallbackUrl: string;
  webShareCallbackUrl: string;
  relayWsUrl: string;
  forgePlanOpenAiBaseUrl: string;
  forgePlanAnthropicBaseUrl: string;
  forgePlanBillingCurrentUrl: string;
  forgePlanBillingBalanceUrl: string;
}

export interface RuntimeSparkEndpointEnv {
  [key: string]: string | undefined;
  SPARK_ENV?: string;
  SPARK_BASE_URL?: string;
  SPARK_ENDPOINT_ORIGIN?: string;
  SPARK_TEST_BASE_URL?: string;
  SPARK_PRODUCTION_BASE_URL?: string;
}

export interface RuntimeBigModelApiEnv {
  [key: string]: string | undefined;
  SPARK_ENV?: string;
  BIGMODEL_API_BASE_URL?: string;
  BIGMODEL_TEST_API_BASE_URL?: string;
  BIGMODEL_PRODUCTION_API_BASE_URL?: string;
}

export interface RuntimeZaiEndpointEnv {
  [key: string]: string | undefined;
  SPARK_ENV?: string;
  ZAI_OAUTH_ORIGIN?: string;
  ZAI_TEST_OAUTH_ORIGIN?: string;
  ZAI_PRODUCTION_OAUTH_ORIGIN?: string;
  ZAI_BUSINESS_BASE_URL?: string;
  ZAI_TEST_BUSINESS_BASE_URL?: string;
  ZAI_PRODUCTION_BUSINESS_BASE_URL?: string;
  ZAI_OAUTH_CLIENT_ID?: string;
  ZAI_TEST_OAUTH_CLIENT_ID?: string;
  ZAI_PRODUCTION_OAUTH_CLIENT_ID?: string;
  ZAI_OAUTH_APP_ID?: string;
}

export interface RuntimeProductEndpointEnv
  extends RuntimeSparkEndpointEnv, RuntimeBigModelApiEnv, RuntimeZaiEndpointEnv {}

export interface RuntimeProductEndpointConfig {
  sparkEnv: SparkEnv;
  sparkEndpointOrigin: string;
  forgeEndpointUrls: SparkEndpointUrls;
  zaiOAuthOrigin: string;
  zaiBusinessBaseUrl: string;
  zaiOAuthClientId: string;
  bigModelApiOrigin: string;
}

function readRuntimeEnvValue(
  env: Record<string, string | undefined>,
  key: string,
): string | undefined {
  const value = env[key]?.trim();
  return value ? value : undefined;
}

function readRuntimeSparkEnvScopedValue(
  env: Record<string, string | undefined>,
  sparkEnv: SparkEnv,
  testKey: string,
  productionKey: string,
): string | undefined {
  return readRuntimeEnvValue(env, sparkEnv === "production" ? productionKey : testKey);
}

export function normalizeSparkEndpointOrigin(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error("Spark endpoint origin is empty");
  }

  const parsed = new URL(trimmed);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("Spark endpoint origin must use http or https");
  }
  return parsed.origin;
}

function isLoopbackHostname(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
}

export function isTrustedCodingPlanWebviewOrigin(
  value: string | null | undefined,
  options?: {
    e2eStoreBridgeEnabled?: boolean;
  },
): boolean {
  if (!value) return false;
  try {
    const origin = normalizeSparkEndpointOrigin(value);
    if (
      origin === DEFAULT_SPARK_ENDPOINT_ORIGIN ||
      origin === TEST_SPARK_ENDPOINT_ORIGIN ||
      origin === CODING_PLAN_LOCAL_WEBVIEW_ORIGIN
    ) {
      return true;
    }
    const parsed = new URL(origin);
    return options?.e2eStoreBridgeEnabled === true && isLoopbackHostname(parsed.hostname);
  } catch {
    return false;
  }
}

export function resolveSparkEndpointOrigin(options?: {
  env?: SparkEnv;
  envBaseOrigin?: string | null;
  overrideOrigin?: string | null;
  /** Where SPARK_ALLOW_VENDOR_ENDPOINTS is read from. Defaults to process.env. */
  gateEnv?: Record<string, string | undefined>;
}): string {
  // Vendor master switch: the vendor default (forge.z.ai) is reached only with SPARK_ALLOW_VENDOR_ENDPOINTS=1.
  // Your own server (any other host) passes through untouched.
  return gateVendorOrigin(
    resolveSparkEndpointOriginUngated(options),
    options?.gateEnv ?? (typeof process !== "undefined" ? process.env : undefined),
  );
}

function resolveSparkEndpointOriginUngated(options?: {
  env?: SparkEnv;
  envBaseOrigin?: string | null;
  overrideOrigin?: string | null;
}): string {
  const env = options?.env ?? "test";
  const envBaseOrigin = options?.envBaseOrigin?.trim();
  if (env === "production") {
    return envBaseOrigin
      ? normalizeSparkEndpointOrigin(envBaseOrigin)
      : DEFAULT_SPARK_ENDPOINT_ORIGIN;
  }

  const overrideOrigin = options?.overrideOrigin?.trim();
  if (overrideOrigin) {
    return normalizeSparkEndpointOrigin(overrideOrigin);
  }

  return envBaseOrigin ? normalizeSparkEndpointOrigin(envBaseOrigin) : TEST_SPARK_ENDPOINT_ORIGIN;
}

export function resolveRuntimeSparkEnv(env: RuntimeSparkEndpointEnv = {}): SparkEnv {
  // When standalone CLI / service tests do not inject SPARK_ENV, the production domain is the default; the desktop test package explicitly sends SPARK_ENV=test.
  return env.SPARK_ENV?.trim().toLowerCase() === "test" ? "test" : "production";
}

export function resolveRuntimeSparkEndpointOrigin(
  env: RuntimeSparkEndpointEnv = {},
  options?: { overrideOrigin?: string | null },
): string {
  const sparkEnv = resolveRuntimeSparkEnv(env);
  const scopedBaseOrigin =
    sparkEnv === "production"
      ? readRuntimeEnvValue(env, "SPARK_PRODUCTION_BASE_URL")
      : readRuntimeEnvValue(env, "SPARK_TEST_BASE_URL");

  return gateVendorOrigin(
    resolveSparkEndpointOriginUngated({
      env: sparkEnv,
      envBaseOrigin:
        readRuntimeEnvValue(env, "SPARK_BASE_URL") ??
        readRuntimeEnvValue(env, "SPARK_ENDPOINT_ORIGIN") ??
        scopedBaseOrigin,
      overrideOrigin: options?.overrideOrigin,
    }),
    env as Record<string, string | undefined>,
  );
}

export function buildRuntimeSparkEndpointUrls(
  env: RuntimeSparkEndpointEnv = {},
): SparkEndpointUrls {
  return buildSparkEndpointUrls(resolveRuntimeSparkEndpointOrigin(env));
}

export function buildRuntimeSparkApiUrl(env: RuntimeSparkEndpointEnv = {}, path: string): string {
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  return `${resolveRuntimeSparkEndpointOrigin(env)}${normalizedPath}`;
}

export function resolveWebRemoteControlRelayWsUrl(options?: {
  endpointOrigin?: string | null | undefined;
  overrideUrl?: string | null | undefined;
}): string {
  const overrideUrl = options?.overrideUrl?.trim();
  if (overrideUrl) {
    return overrideUrl;
  }

  // Vendor master switch: the fallback origin is the vendor default, so gate it the same way
  // resolveSparkEndpointOrigin does (callers already pass gated origins; this covers the fallback).
  const origin = new URL(
    normalizeSparkEndpointOrigin(
      gateVendorOrigin(
        options?.endpointOrigin?.trim() || DEFAULT_SPARK_ENDPOINT_ORIGIN,
        typeof process !== "undefined" ? process.env : undefined,
      ),
    ),
  );
  origin.protocol = origin.protocol === "https:" ? "wss:" : "ws:";
  origin.pathname = "/api/v1/remote/ws2";
  return origin.toString();
}

export function resolveBigModelApiOrigin(env: RuntimeBigModelApiEnv = {}): string {
  const sparkEnv = resolveRuntimeSparkEnv(env);
  const scopedBaseOrigin =
    sparkEnv === "production"
      ? readRuntimeEnvValue(env, "BIGMODEL_PRODUCTION_API_BASE_URL")
      : readRuntimeEnvValue(env, "BIGMODEL_TEST_API_BASE_URL");
  const fallbackOrigin =
    sparkEnv === "production" ? DEFAULT_BIGMODEL_API_ORIGIN : TEST_BIGMODEL_API_ORIGIN;

  return gateVendorOrigin(
    normalizeSparkEndpointOrigin(
      readRuntimeEnvValue(env, "BIGMODEL_API_BASE_URL") ?? scopedBaseOrigin ?? fallbackOrigin,
    ),
    env as Record<string, string | undefined>,
  );
}

export function buildBigModelApiUrl(env: RuntimeBigModelApiEnv = {}, path: string): string {
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  return `${resolveBigModelApiOrigin(env)}${normalizedPath}`;
}

export function buildBigModelCodingPlanPersonalManageUrl(env: RuntimeBigModelApiEnv = {}): string {
  // Reason for the fix: the BigModel Coding Plan management page must follow SPARK_ENV;
  // if the test environment kept hard-coding bigmodel.cn, it would take test accounts to the production plan page.
  return buildBigModelApiUrl(env, "/coding-plan/personal/overview");
}

export function buildBigModelCodingPlanTeamManageUrl(env: RuntimeBigModelApiEnv = {}): string {
  return buildBigModelApiUrl(env, "/coding-plan/team/plans");
}

export function resolveZaiOAuthOrigin(env: RuntimeZaiEndpointEnv = {}): string {
  const sparkEnv = resolveRuntimeSparkEnv(env);
  const scopedOrigin = readRuntimeSparkEnvScopedValue(
    env,
    sparkEnv,
    "ZAI_TEST_OAUTH_ORIGIN",
    "ZAI_PRODUCTION_OAUTH_ORIGIN",
  );
  const fallbackOrigin =
    sparkEnv === "production" ? DEFAULT_ZAI_OAUTH_ORIGIN : TEST_ZAI_OAUTH_ORIGIN;

  return gateVendorOrigin(
    normalizeSparkEndpointOrigin(
      readRuntimeEnvValue(env, "ZAI_OAUTH_ORIGIN") ?? scopedOrigin ?? fallbackOrigin,
    ),
    env as Record<string, string | undefined>,
  );
}

export function resolveZaiBusinessBaseUrl(env: RuntimeZaiEndpointEnv = {}): string {
  const sparkEnv = resolveRuntimeSparkEnv(env);
  const scopedOrigin = readRuntimeSparkEnvScopedValue(
    env,
    sparkEnv,
    "ZAI_TEST_BUSINESS_BASE_URL",
    "ZAI_PRODUCTION_BUSINESS_BASE_URL",
  );
  const fallbackOrigin =
    sparkEnv === "production" ? DEFAULT_ZAI_BUSINESS_BASE_URL : TEST_ZAI_BUSINESS_BASE_URL;

  return gateVendorOrigin(
    normalizeSparkEndpointOrigin(
      readRuntimeEnvValue(env, "ZAI_BUSINESS_BASE_URL") ?? scopedOrigin ?? fallbackOrigin,
    ),
    env as Record<string, string | undefined>,
  );
}

export function resolveZaiOAuthClientId(env: RuntimeZaiEndpointEnv = {}): string {
  const sparkEnv = resolveRuntimeSparkEnv(env);
  const scopedClientId = readRuntimeSparkEnvScopedValue(
    env,
    sparkEnv,
    "ZAI_TEST_OAUTH_CLIENT_ID",
    "ZAI_PRODUCTION_OAUTH_CLIENT_ID",
  );
  const fallbackClientId =
    sparkEnv === "production" ? DEFAULT_ZAI_OAUTH_CLIENT_ID : TEST_ZAI_OAUTH_CLIENT_ID;

  return (
    readRuntimeEnvValue(env, "ZAI_OAUTH_CLIENT_ID") ??
    scopedClientId ??
    readRuntimeEnvValue(env, "ZAI_OAUTH_APP_ID") ??
    fallbackClientId
  );
}

export function buildZaiOAuthUrl(origin: string, path: string): string {
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  return `${normalizeSparkEndpointOrigin(origin)}${normalizedPath}`;
}

export function buildRuntimeZaiOAuthUrl(env: RuntimeZaiEndpointEnv = {}, path: string): string {
  return buildZaiOAuthUrl(resolveZaiOAuthOrigin(env), path);
}

export function buildRuntimeZaiBusinessUrl(env: RuntimeZaiEndpointEnv = {}, path: string): string {
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  return `${resolveZaiBusinessBaseUrl(env)}${normalizedPath}`;
}

export function resolveRuntimeProductEndpointConfig(
  env: RuntimeProductEndpointEnv = {},
): RuntimeProductEndpointConfig {
  const sparkEnv = resolveRuntimeSparkEnv(env);
  const sparkEndpointOrigin = resolveRuntimeSparkEndpointOrigin(env);

  return {
    sparkEnv,
    sparkEndpointOrigin,
    forgeEndpointUrls: buildSparkEndpointUrls(sparkEndpointOrigin),
    zaiOAuthOrigin: resolveZaiOAuthOrigin(env),
    zaiBusinessBaseUrl: resolveZaiBusinessBaseUrl(env),
    zaiOAuthClientId: resolveZaiOAuthClientId(env),
    bigModelApiOrigin: resolveBigModelApiOrigin(env),
  };
}

export function buildSparkEndpointUrls(
  origin: string,
  options: BuildSparkEndpointUrlsOptions = {},
): SparkEndpointUrls {
  const normalizedOrigin = normalizeSparkEndpointOrigin(origin);
  const parsed = new URL(normalizedOrigin);
  const wsProtocol = parsed.protocol === "https:" ? "wss:" : "ws:";
  const wsOrigin = `${wsProtocol}//${parsed.host}`;
  // When it cannot be parsed or is below the cutoff version, v3 is conservatively used, so dev versions and old clients do not enter the v4 page they are incompatible with.
  const remoteVersion = isWebRemoteControlV4AppVersion(options.appVersion) ? "v4" : "v3";

  return {
    origin: normalizedOrigin,
    apiBaseUrl: `${normalizedOrigin}/api/v1`,
    remoteUrl: `${normalizedOrigin}/remote/${remoteVersion}`,
    webRemoteCallbackUrl: `${normalizedOrigin}/remote/v4`,
    webShareCallbackUrl: `${normalizedOrigin}/cn/share/callback`,
    relayWsUrl: `${wsOrigin}/api/v1/remote/ws2`,
    forgePlanOpenAiBaseUrl: `${normalizedOrigin}/api/v1/forge-plan`,
    forgePlanAnthropicBaseUrl: `${normalizedOrigin}/api/v1/forge-plan/anthropic`,
    forgePlanBillingCurrentUrl: `${normalizedOrigin}/api/v1/forge-plan/billing/current`,
    forgePlanBillingBalanceUrl: `${normalizedOrigin}/api/v1/forge-plan/billing/balance`,
  };
}

export function rewriteSparkEndpointUrl(input: string | URL, endpointOrigin: string): string | URL {
  const originalUrl = typeof input === "string" ? input : input.toString();
  let parsed: URL;
  try {
    parsed = new URL(originalUrl);
  } catch {
    return input;
  }
  const sourceOrigin = DEFAULT_SPARK_ENDPOINT_ORIGIN;
  if (parsed.origin !== sourceOrigin) {
    return input;
  }

  const targetOrigin = normalizeSparkEndpointOrigin(endpointOrigin);
  if (targetOrigin === sourceOrigin) {
    return input;
  }

  const target = new URL(targetOrigin);
  target.pathname = parsed.pathname;
  target.search = parsed.search;
  target.hash = parsed.hash;
  return target.toString();
}
