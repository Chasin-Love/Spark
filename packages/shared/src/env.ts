import type { SparkRuntimeEnv } from "./runtimeEnv.js";

export type SparkEnv = "test" | "production";
/** The installer identity: decides the app name, app id, Electron data directory and update policy; a separate axis from the backend environment `SparkEnv`. */
export type SparkProductFlavor = "production" | "preview";
export type ArmsRumEnv = "local" | "prod";

// In a non-build environment (such as mocha in e2e tests) define does not exist, so use a typeof check + fallback to avoid ReferenceError
declare const __SPARK_ENV__: string;
declare const __SPARK_PRODUCT_FLAVOR__: string;
declare const __SPARK_ARMS_RUM_ENDPOINT__: string;
declare const __SPARK_TELEMETRY_REPORT_ENDPOINT__: string;
declare const __SPARK_AUTO_UPDATE_ENABLED__: boolean;

export function normalizeSparkEnv(value: string | undefined): SparkEnv {
  return value?.trim().toLowerCase() === "production" ? "production" : "test";
}

export const SPARK_ENV = normalizeSparkEnv(
  typeof __SPARK_ENV__ !== "undefined" ? __SPARK_ENV__ : undefined,
);

/**
 * The identity default follows the backend environment (test -> preview, production -> production).
 * The desktop build explicitly injects preview through `SPARK_PREVIEW_IDENTITY=1`, getting a Preview package connected to the production backend;
 * a bundle without the injected define (web, CLI, tests) keeps the old single-axis semantics.
 */
export function normalizeSparkProductFlavor(
  value: string | undefined,
  sparkEnv: SparkEnv,
): SparkProductFlavor {
  const normalized = value?.trim().toLowerCase();
  if (normalized === "production" || normalized === "preview") {
    return normalized;
  }
  return sparkEnv === "production" ? "production" : "preview";
}

export const SPARK_PRODUCT_FLAVOR = normalizeSparkProductFlavor(
  typeof __SPARK_PRODUCT_FLAVOR__ !== "undefined" ? __SPARK_PRODUCT_FLAVOR__ : undefined,
  SPARK_ENV,
);
export const SPARK_APP_VERSION_ENV = "SPARK_APP_VERSION" as const;
export const SPARK_BUILD_COMMIT_ID_ENV = "SPARK_BUILD_COMMIT_ID" as const;
/**
 * The current UI language (BCP-47) written when Desktop starts the Agent child process, for X-Client-Language of the Agent's model requests.
 * The Agent process Intl represents only the system language (it falls back to en-US when launched from the Dock with no LANG), so the Host explicitly passes it down at spawn;
 * for the rules see apps/spark-cli/docs/design/v2/model/README.md.
 */
export const SPARK_CLIENT_LANGUAGE_ENV = "SPARK_CLIENT_LANGUAGE" as const;

// ── Runtime environment variables (not compiled or bundled, read from process.env at startup) ──
// Enable debug mode, the value is the inspect-brk port number, such as SPARK_DEBUG=9230
export const RUNTIME_SPARK_DEBUG =
  typeof process !== "undefined" ? process.env.SPARK_DEBUG : undefined;

// ── Optional build-time capabilities (see docs/desktop/build-time-optional-capabilities.md), always off when not injected ──
// Telemetry master switch (private copy): even a build that injects endpoints sends nothing
// unless SPARK_TELEMETRY_ENABLED=1 is set on purpose at start-up. Default OFF.
const TELEMETRY_OPT_IN: boolean =
  typeof process !== "undefined" && process.env?.SPARK_TELEMETRY_ENABLED === "1";
/** The ARMS RUM report address; when empty the SDK initializes with enable=false and produces no reports. */
export const SPARK_ARMS_RUM_ENDPOINT: string =
  TELEMETRY_OPT_IN && typeof __SPARK_ARMS_RUM_ENDPOINT__ !== "undefined"
    ? __SPARK_ARMS_RUM_ENDPOINT__
    : "";
/** The event reporting (data warehouse) address; when empty nothing is reported. */
export const SPARK_TELEMETRY_REPORT_ENDPOINT: string =
  TELEMETRY_OPT_IN && typeof __SPARK_TELEMETRY_REPORT_ENDPOINT__ !== "undefined"
    ? __SPARK_TELEMETRY_REPORT_ENDPOINT__
    : "";
/** Whether desktop auto-update is enabled. */
export const SPARK_AUTO_UPDATE_ENABLED: boolean =
  typeof __SPARK_AUTO_UPDATE_ENABLED__ !== "undefined" ? __SPARK_AUTO_UPDATE_ENABLED__ : false;

/** Map the local run state and the compile-time SPARK_ENV to the report environment label recognized by the ARMS console */
export function mapSparkEnvToArmsRumEnv(runtimeEnv: SparkRuntimeEnv): ArmsRumEnv {
  return runtimeEnv !== "development" && SPARK_ENV === "production" ? "prod" : "local";
}
