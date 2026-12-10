import { DEFAULT_SPARK_ENDPOINT_ORIGIN } from "./zcodeEndpoint.js";

export const SPARK_SOURCE_HEADERS = {
  "User-Agent": "ZCode/unknown",
  "HTTP-Referer": DEFAULT_SPARK_ENDPOINT_ORIGIN,
  "X-Title": "Z Code@electron",
} as const;

export interface BuildSparkSourceHeadersFromContextOptions {
  appVersion?: string;
  arch?: string;
  clientLanguage?: string;
  clientTimezone?: string;
  deviceMid?: string;
  endpointOrigin?: string;
  osVersion?: string;
  platform?: string;
  releaseChannel?: string;
  sourceTitle?: string;
}

export function normalizeSparkSourceHeaderValue(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed || !/^[\x20-\x7e]+$/.test(trimmed)) {
    return undefined;
  }
  return trimmed;
}

export function buildSparkSourceHeadersFromContext(
  options: BuildSparkSourceHeadersFromContextOptions = {},
): Record<string, string> {
  const appVersion = normalizeSparkSourceHeaderValue(options.appVersion);
  const arch = normalizeSparkSourceHeaderValue(options.arch);
  const clientLanguage = normalizeSparkSourceHeaderValue(options.clientLanguage) ?? "unknown";
  const clientTimezone = normalizeSparkSourceHeaderValue(options.clientTimezone) ?? "unknown";
  const deviceMid = normalizeSparkSourceHeaderValue(options.deviceMid);
  const endpointOrigin =
    normalizeSparkSourceHeaderValue(options.endpointOrigin) ?? DEFAULT_SPARK_ENDPOINT_ORIGIN;
  const osVersion = normalizeSparkSourceHeaderValue(options.osVersion);
  const platform = normalizeSparkSourceHeaderValue(options.platform);
  const releaseChannel = normalizeSparkSourceHeaderValue(options.releaseChannel);
  const sourceTitle = normalizeSparkSourceHeaderValue(options.sourceTitle) ?? "electron";

  return {
    ...SPARK_SOURCE_HEADERS,
    "HTTP-Referer": endpointOrigin,
    "User-Agent": `ZCode/${appVersion ?? "unknown"}`,
    ...(appVersion ? { "X-ZCode-App-Version": appVersion } : {}),
    "X-Title": `Z Code@${sourceTitle}`,
    ...(platform && arch ? { "X-Platform": `${platform}-${arch}` } : {}),
    ...(releaseChannel ? { "X-Release-Channel": releaseChannel } : {}),
    "X-Client-Language": clientLanguage,
    "X-Client-Timezone": clientTimezone,
    ...(platform ? { "X-Os-Category": normalizeOsCategory(platform) } : {}),
    ...(osVersion ? { "X-Os-Version": osVersion } : {}),
    ...(deviceMid ? { "X-Device-Mid": deviceMid } : {}),
  };
}

function normalizeOsCategory(platform: string): string {
  switch (platform) {
    case "darwin":
      return "macos";
    case "win32":
      return "windows";
    default:
      return "linux";
  }
}
