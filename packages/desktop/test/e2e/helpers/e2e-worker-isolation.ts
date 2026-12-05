import { resolve } from "node:path";

const DEFAULT_E2E_WEBDRIVER_REQUEST_TIMEOUT_MS = 30_000;
const MAX_E2E_WEBDRIVER_REQUEST_TIMEOUT_MS = 5 * 60_000;
const DEFAULT_E2E_WEBDRIVER_REQUEST_RETRY_COUNT = 0;
const MAX_E2E_WEBDRIVER_REQUEST_RETRY_COUNT = 3;
const BG26_SPEC_MARKER = "conversation-session-background-subagent-rate-limit.test.ts";
const MODEL_SWITCH_RESTORE_REPRO_SPEC_MARKER =
  "conversation-session-model-switch-restore-repro.test.ts";
const BG25_SPEC_MARKER = "conversation-session-subagent-respond-to-coordinator.test.ts";
const I55_SPEC_MARKER = "conversation-session-thought-level-session-isolation.test.ts";
const REPLAY_MODEL_STREAM_IDLE_TIMEOUT_MS = 10_000;
const SSE_STALL_DIAGNOSTIC_SPEC_MARKER = "conversation-session-sse-stall-diagnostic.test.ts";
const SSE_STALL_DIAGNOSTIC_IDLE_TIMEOUT_MS = 1_000;
const REPLAY_PROXY_ISOLATED_SPEC_MARKERS = [BG25_SPEC_MARKER, I55_SPEC_MARKER] as const;
const MODEL_RETRY_DISABLED_SPEC_MARKERS = [
  BG26_SPEC_MARKER,
  MODEL_SWITCH_RESTORE_REPRO_SPEC_MARKER,
  // N05 verifies only TurnError's queue retention / explicit recovery; the retry count is N03/N04's separate contract,
  // so the default retry must be off, avoiding the fixture hanging on an unmatched retry request after consuming one 500.
  "conversation-session-turn-error-queue-preserved.test.ts",
  // The cold-recovery history activity regression reuses the same 500 + accepted queue window, and must not let unrelated retries
  // keep the turn streaming either, so N05's zero-retry isolation carries over.
  "conversation-session-turn-error-history-activity.test.ts",
] as const;
const MODEL_RETRY_MAX_RETRIES_ENV = "SPARK_MODEL_RETRY_MAX_RETRIES";
const HTTP_PROXY_ENV = "SPARK_HTTP_PROXY";
const NO_PROXY_ENV = "SPARK_NO_PROXY";

interface E2EWorkerNetworkEnvSnapshot {
  httpProxy: string | undefined;
  noProxy: string | undefined;
}

export function applyE2EWorkerModelRetryEnv(
  env: Record<string, string | undefined>,
  specs: string[],
  configuredMaxRetries: string | undefined,
): void {
  if (MODEL_RETRY_DISABLED_SPEC_MARKERS.some((marker) => workerSpecsContain(specs, marker))) {
    // Bug root cause: BG26 and the model-switch recovery regression both verify only the 429 raw error's
    // terminal/UI/snapshot projections, yet inherited the product default 10 network retries, making the projection case
    // also carry unrelated backoff-wait semantics. Retry is disabled only for these workers; other workers restore the pre-launch config.
    env[MODEL_RETRY_MAX_RETRIES_ENV] = "0";
    return;
  }

  if (configuredMaxRetries === undefined) {
    delete env[MODEL_RETRY_MAX_RETRIES_ENV];
  } else {
    env[MODEL_RETRY_MAX_RETRIES_ENV] = configuredMaxRetries;
  }
}

export function applyE2EWorkerReplayProxyEnv(
  env: Record<string, string | undefined>,
  specs: string[],
  replayBaseUrl: string,
  configuredEnv: E2EWorkerNetworkEnvSnapshot,
): void {
  if (REPLAY_PROXY_ISOLATED_SPEC_MARKERS.some((marker) => workerSpecsContain(specs, marker))) {
    // Bug root cause: BG25's parent continuation and I55's title/main concurrent requests both reproduced a
    // stall where global fetch had published network.started but the physical request had not reached the local replay server's first byte.
    // Only these two workers use the standalone ProxyAgent channel; BG26 in that channel jams notification instead,
    // so it keeps the default direct connection, and the isolation strategy must not spread to other cases.
    env[HTTP_PROXY_ENV] = replayBaseUrl;
    env[NO_PROXY_ENV] = "";
    return;
  }

  restoreEnvValue(env, HTTP_PROXY_ENV, configuredEnv.httpProxy);
  restoreEnvValue(env, NO_PROXY_ENV, configuredEnv.noProxy);
}

export function resolveE2EWorkerModelStreamIdleTimeoutMs(
  specs: string[],
): number | undefined {
  if (workerSpecsContain(specs, SSE_STALL_DIAGNOSTIC_SPEC_MARKER)) {
    // Diagnostic reason: this case must keep the socket open with no more events sent, then have the real
    // model-stream idle watchdog trigger recovery; only the current worker is shortened, avoiding five cutoffs
    // each waiting the production default 600s, and the test threshold must not be written into product config either.
    return SSE_STALL_DIAGNOSTIC_IDLE_TIMEOUT_MS;
  }
  if (!REPLAY_PROXY_ISOLATED_SPEC_MARKERS.some((marker) => workerSpecsContain(specs, marker))) {
    return undefined;
  }

  // Bug root cause: BG25's and I55's capture wait cap is 60s, while the product default SSE first-byte idle timeout is
  // 600s; when one of the local replay's parent/child concurrent requests occasionally stalls before the physical send, the case fails first
  // before the runtime gets its abort/retry chance. Only the reproduced workers' barrier is shortened, letting the hung attempt
  // release bounded and retry; no other E2E changes, and it never enters production config.
  return REPLAY_MODEL_STREAM_IDLE_TIMEOUT_MS;
}

export function resolveE2EWebDriverRequestLimits(overrides: {
  retryCount?: string;
  timeoutMs?: string;
}): { retryCount: number; timeoutMs: number } {
  return {
    retryCount: resolveBoundedInteger(
      overrides.retryCount,
      DEFAULT_E2E_WEBDRIVER_REQUEST_RETRY_COUNT,
      0,
      MAX_E2E_WEBDRIVER_REQUEST_RETRY_COUNT,
    ),
    timeoutMs: resolveBoundedInteger(
      overrides.timeoutMs,
      DEFAULT_E2E_WEBDRIVER_REQUEST_TIMEOUT_MS,
      1,
      MAX_E2E_WEBDRIVER_REQUEST_TIMEOUT_MS,
    ),
  };
}

function resolveBoundedInteger(
  value: string | undefined,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  if (!value?.trim()) {
    return fallback;
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < minimum) {
    return fallback;
  }
  return Math.min(parsed, maximum);
}

function restoreEnvValue(
  env: Record<string, string | undefined>,
  key: string,
  value: string | undefined,
): void {
  if (value === undefined) {
    delete env[key];
  } else {
    env[key] = value;
  }
}

export function workerSpecsContain(specs: string[], marker: string): boolean {
  return specs.some((spec) => spec.includes(marker));
}

export function resolveE2EWorkerChromiumProfileDir(rootDir: string, cid: string): string {
  const safeCid = cid.replace(/[^a-zA-Z0-9._-]/gu, "-");
  return resolve(rootDir, safeCid || "worker");
}

export function replaceChromeUserDataDirArg(args: string[], profileDir: string): string[] {
  return [
    ...args.filter((arg) => !arg.startsWith("--user-data-dir=")),
    `--user-data-dir=${profileDir}`,
  ];
}
