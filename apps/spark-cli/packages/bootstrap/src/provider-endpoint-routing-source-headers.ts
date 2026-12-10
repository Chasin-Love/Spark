import { readFile } from "node:fs/promises";
import { arch as readOsArch, homedir, release as readOsRelease } from "node:os";
import { join } from "node:path";
import {
  buildSparkSourceHeadersFromContext,
  resolveRuntimeSparkEndpointOrigin,
  resolveRuntimeSparkEnv,
  SPARK_APP_VERSION_ENV,
} from "@spark/shared";
import {
  resolveClientLanguageForHeaders,
  type ModelProviderSourceTitle,
} from "./model-config.js";

const SPARK_DATA_BASE_DIR_ENV_KEY = "SPARK_DATA_BASE_DIR";
const cachedDeviceMidByStateFile = new Map<string, string>();

interface CreateProviderEndpointRoutingSourceHeadersOptions {
  appVersion?: string;
  env?: NodeJS.ProcessEnv;
  sourceTitle?: ModelProviderSourceTitle;
}

export async function createProviderEndpointRoutingSourceHeaders(
  options: CreateProviderEndpointRoutingSourceHeadersOptions = {},
): Promise<Record<string, string>> {
  const env = options.env ?? process.env;
  const deviceMid = await readExistingDeviceMid(resolveTelemetryStateFile(env));
  return buildSparkSourceHeadersFromContext({
    appVersion: env[SPARK_APP_VERSION_ENV] ?? options.appVersion,
    arch: readOsArch(),
    // The same value rule as model requests: the Desktop-delivered UI language first, then Intl fallback.
    clientLanguage: resolveClientLanguageForHeaders(env) ?? "unknown",
    clientTimezone: resolveClientTimezone(),
    deviceMid,
    endpointOrigin: resolveRuntimeSparkEndpointOrigin(env),
    osVersion: readOsRelease(),
    platform: process.platform,
    releaseChannel: resolveRuntimeSparkEnv(env),
    sourceTitle: options.sourceTitle ?? "cli",
  });
}

function resolveClientTimezone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

function resolveTelemetryStateFile(env: NodeJS.ProcessEnv): string {
  const dataBaseDir = env[SPARK_DATA_BASE_DIR_ENV_KEY]?.trim() || homedir();
  return join(dataBaseDir, ".spark", "v2", "telemetry-state.json");
}

async function readExistingDeviceMid(
  stateFile: string,
): Promise<string | undefined> {
  const cached = cachedDeviceMidByStateFile.get(stateFile);
  if (cached) {
    return cached;
  }

  try {
    const parsed = JSON.parse(await readFile(stateFile, "utf8")) as {
      deviceMid?: unknown;
    };
    if (typeof parsed.deviceMid !== "string") {
      return undefined;
    }

    const deviceMid = parsed.deviceMid.trim();
    if (!deviceMid || !/^[\x20-\x7e]+$/.test(deviceMid)) {
      return undefined;
    }

    cachedDeviceMidByStateFile.set(stateFile, deviceMid);
    return deviceMid;
  } catch {
    // deviceMid is managed by Desktop telemetry; the Agent only asynchronously reuses an existing value, never creating or modifying the device identity.
    return undefined;
  }
}
